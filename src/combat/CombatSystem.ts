import * as THREE from 'three';
import type { EventBus } from '../core/EventBus';
import { SPELLS } from '../data/spells';
import type { PlayerController } from '../engine/PlayerController';
import type { SceneManager } from '../engine/SceneManager';
import type { GiantEntity } from '../entities/GiantEntity';
import type {
  ActiveWeakPointWorld,
  GiantAttackHitbox,
  SpellId,
} from '../types/game';
import type { SpellVFXManager } from '../vfx/SpellVFXManager';

export interface SegmentSphereHitResult {
  hit: boolean;
  t: number;
  point: THREE.Vector3;
}

export function segmentSphereIntersect(
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  center: THREE.Vector3,
  radius: number
): SegmentSphereHitResult {
  const seg = new THREE.Vector3().subVectors(p1, p0);
  const segLenSq = seg.lengthSq();

  if (segLenSq < 1e-8) {
    const distSq = p0.distanceToSquared(center);
    return {
      hit: distSq <= radius * radius,
      t: 0,
      point: p0.clone(),
    };
  }

  const m = new THREE.Vector3().subVectors(p0, center);
  const b = m.dot(seg);
  const c = m.lengthSq() - radius * radius;

  // Segment starts inside sphere
  if (c <= 0) {
    return {
      hit: true,
      t: 0,
      point: p0.clone(),
    };
  }

  // Closest point on segment [0, 1]
  const tClosest = Math.max(0, Math.min(1, -b / segLenSq));
  const closest = p0.clone().addScaledVector(seg, tClosest);
  const distSq = closest.distanceToSquared(center);
  if (distSq > radius * radius) {
    return {
      hit: false,
      t: 1,
      point: closest,
    };
  }

  // Compute earliest entry t along [0, 1] using quadratic formula
  const a = segLenSq;
  const disc = b * b - a * c;
  const entryT = disc >= 0 ? Math.max(0, Math.min(1, (-b - Math.sqrt(disc)) / a)) : tClosest;
  return {
    hit: true,
    t: entryT,
    point: p0.clone().addScaledVector(seg, entryT),
  };
}

export function computeSpellDamage(
  baseDamage: number,
  weakPointMultiplier: number,
  isStaggered: boolean
): number {
  const staggerBonus = isStaggered ? 1.5 : 1.0;
  return Math.round(baseDamage * weakPointMultiplier * staggerBonus);
}

export function isPointInGiantAttackHitbox(
  point: THREE.Vector3,
  targetRadius: number,
  hitbox: GiantAttackHitbox
): boolean {
  if (!hitbox.active) return false;

  const dy = point.y - hitbox.origin.y;
  if (hitbox.maxHeight !== undefined && dy > hitbox.maxHeight) {
    return false;
  }
  if (dy < -3.0) {
    return false;
  }

  if (hitbox.kind === 'beam') {
    const dir = hitbox.direction.clone();
    if (dir.lengthSq() < 1e-6) {
      dir.set(0, 0, 1);
    } else {
      dir.normalize();
    }
    const len = hitbox.length ?? hitbox.radius;
    const end = hitbox.origin.clone().addScaledVector(dir, len);
    const seg = end.clone().sub(hitbox.origin);
    const segLenSq = Math.max(1e-6, seg.lengthSq());
    const t = Math.max(0, Math.min(1, point.clone().sub(hitbox.origin).dot(seg) / segLenSq));
    const closest = hitbox.origin.clone().addScaledVector(seg, t);
    const dist = closest.distanceTo(point);
    return dist <= hitbox.radius + targetRadius;
  }

  const dx = point.x - hitbox.origin.x;
  const dz = point.z - hitbox.origin.z;
  const horizDist = Math.hypot(dx, dz);

  if (horizDist > hitbox.radius + targetRadius) {
    return false;
  }

  if (hitbox.innerRadius !== undefined && hitbox.innerRadius > 0) {
    if (horizDist < Math.max(0, hitbox.innerRadius - targetRadius)) {
      return false;
    }
  }

  if (
    hitbox.kind === 'cleave' &&
    hitbox.arcAngle !== undefined &&
    hitbox.arcAngle < Math.PI * 2 - 0.001
  ) {
    if (horizDist > 0.001) {
      const fx = hitbox.direction.x;
      const fz = hitbox.direction.z;
      const fLen = Math.hypot(fx, fz);
      if (fLen > 1e-5) {
        const dot = (dx / horizDist) * (fx / fLen) + (dz / horizDist) * (fz / fLen);
        const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
        if (angle > hitbox.arcAngle * 0.5) {
          return false;
        }
      }
    }
  }

  return true;
}

export class CombatSystem {
  private readonly player: PlayerController;
  private readonly vfx: SpellVFXManager;
  private readonly sceneMgr: SceneManager;
  private readonly events: EventBus;

  private giant: GiantEntity | null = null;
  private lockedOn = false;
  private lockedWeakPointId: string | null = null;

  private comboCount = 0;
  private comboTimer = 0;
  private totalDamageDealt = 0;
  private spellsCastCount = 0;
  private nextDamageId = 1;

  private readonly hitAttackIds = new Set<string>();
  private readonly unsubDash: () => void;

  constructor(
    player: PlayerController,
    vfx: SpellVFXManager,
    sceneMgr: SceneManager,
    events: EventBus
  ) {
    this.player = player;
    this.vfx = vfx;
    this.sceneMgr = sceneMgr;
    this.events = events;

    this.unsubDash = this.events.on('player:dash', ({ position, yaw }) => {
      this.vfx.spawnDashAfterimage(
        new THREE.Vector3(position[0], position[1], position[2]),
        yaw
      );
    });
  }

  setGiant(giant: GiantEntity | null): void {
    this.giant = giant;
    this.hitAttackIds.clear();

    if (giant) {
      const wps = giant.getWeakPointsWorld();
      this.lockedOn = true;
      this.lockedWeakPointId = wps[0]?.id ?? null;
      this.events.emit('combat:lockOnChanged', {
        locked: true,
        targetLabel: wps[0]?.label ?? null,
      });
    } else {
      this.lockedOn = false;
      this.lockedWeakPointId = null;
      this.events.emit('combat:lockOnChanged', {
        locked: false,
        targetLabel: null,
      });
    }
  }

  tryCastSpell(spellId: SpellId): boolean {
    if (!this.player.canCast(spellId)) {
      return false;
    }
    if (!this.player.consumeMpAndCooldown(spellId)) {
      return false;
    }

    const lockTarget = this.getLockTargetPosition();
    const origin = this.player.getSpellOrigin();
    const dir = this.player.getAimDirection(lockTarget);
    const spell = SPELLS[spellId];

    this.vfx.spawnSpell(spellId, origin, dir, lockTarget);
    this.spellsCastCount += 1;

    this.events.emit('spell:cast', {
      spellId,
      name: spell.name,
      incantation: spell.incantation,
      position: [origin.x, origin.y, origin.z],
    });

    return true;
  }

  toggleLockOn(cycleWeakPoint = false): void {
    if (!this.giant) {
      this.lockedOn = false;
      this.lockedWeakPointId = null;
      this.events.emit('combat:lockOnChanged', { locked: false, targetLabel: null });
      return;
    }

    const wps = this.giant.getWeakPointsWorld();
    if (cycleWeakPoint && this.lockedOn && wps.length > 1) {
      const currentIdx = wps.findIndex((w) => w.id === this.lockedWeakPointId);
      const nextWp = wps[(currentIdx + 1) % wps.length];
      this.lockedWeakPointId = nextWp.id;
      this.events.emit('combat:lockOnChanged', {
        locked: true,
        targetLabel: nextWp.label,
      });
      return;
    }

    this.lockedOn = !this.lockedOn;
    if (this.lockedOn) {
      const current = wps.find((w) => w.id === this.lockedWeakPointId) ?? wps[0] ?? null;
      this.lockedWeakPointId = current?.id ?? null;
      this.events.emit('combat:lockOnChanged', {
        locked: true,
        targetLabel: current?.label ?? null,
      });
    } else {
      this.events.emit('combat:lockOnChanged', {
        locked: false,
        targetLabel: null,
      });
    }
  }

  isLockedOn(): boolean {
    return this.lockedOn;
  }

  getLockedWeakPointId(): string | null {
    return this.lockedWeakPointId;
  }

  getLockTargetPosition(): THREE.Vector3 | null {
    if (!this.lockedOn || !this.giant) {
      return null;
    }
    const snap = this.giant.getSnapshot(this.sceneMgr.camera);
    if (snap.aiState === 'dead' || snap.aiState === 'dying') {
      return null;
    }
    return this.giant.getLockOnPosition(this.lockedWeakPointId);
  }

  update(dt: number): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    if (this.comboTimer > 0) {
      this.comboTimer = Math.max(0, this.comboTimer - safeDt);
      if (this.comboTimer === 0) {
        this.comboCount = 0;
      }
    }

    const lockTarget = this.getLockTargetPosition();
    const origin = this.player.getSpellOrigin();
    const aimDir = this.player.getAimDirection(lockTarget);

    this.vfx.update(safeDt, origin, aimDir, this.giant);

    if (!this.giant) {
      return;
    }

    const weakPoints = this.giant.getWeakPointsWorld();
    const bodySpheres = this.giant.getBodyHitSpheres();
    const giantSnap = this.giant.getSnapshot(this.sceneMgr.camera);

    if (giantSnap.aiState !== 'attack') {
      this.hitAttackIds.clear();
    }

    if (giantSnap.aiState !== 'dead' && giantSnap.aiState !== 'dying') {
      this.evaluateProjectiles(weakPoints, bodySpheres, giantSnap.isStaggered);
      this.evaluateBeams(weakPoints, bodySpheres, giantSnap.isStaggered);
      this.evaluateGiantAttacks(giantSnap.yaw);
    }
  }

  getComboCount(): number {
    return this.comboCount;
  }

  getTotalDamageDealt(): number {
    return this.totalDamageDealt;
  }

  getSpellsCastCount(): number {
    return this.spellsCastCount;
  }

  resetStats(): void {
    this.comboCount = 0;
    this.comboTimer = 0;
    this.totalDamageDealt = 0;
    this.spellsCastCount = 0;
    this.hitAttackIds.clear();
  }

  dispose(): void {
    this.unsubDash();
    this.hitAttackIds.clear();
  }

  private evaluateProjectiles(
    weakPoints: ActiveWeakPointWorld[],
    bodySpheres: Array<{ center: THREE.Vector3; radius: number }>,
    isStaggered: boolean
  ): void {
    if (!this.giant) return;

    const probes = this.vfx.getActiveProjectiles();
    for (const probe of probes) {
      if (!probe.alive) continue;

      let bestT = Infinity;
      let hitPoint: THREE.Vector3 | null = null;
      let hitWeakPoint: ActiveWeakPointWorld | null = null;
      let hitKey = '';

      // 1. Check weak points first via swept segment vs sphere
      for (const wp of weakPoints) {
        if (!wp.isExposed || probe.hitIds.has(wp.id)) continue;
        const res = segmentSphereIntersect(
          probe.prevPosition,
          probe.position,
          wp.worldPos,
          wp.radius + probe.radius
        );
        if (res.hit && res.t < bestT) {
          bestT = res.t;
          hitPoint = res.point;
          hitWeakPoint = wp;
          hitKey = wp.id;
        }
      }

      // 2. Check body hit spheres
      for (let i = 0; i < bodySpheres.length; i++) {
        const sp = bodySpheres[i];
        const key = `body_${i}`;
        if (probe.hitIds.has(key)) continue;
        const res = segmentSphereIntersect(
          probe.prevPosition,
          probe.position,
          sp.center,
          sp.radius + probe.radius
        );
        if (res.hit && res.t < bestT) {
          bestT = res.t;
          hitPoint = res.point;
          hitWeakPoint = null;
          hitKey = key;
        }
      }

      if (!hitPoint) continue;

      this.vfx.markProjectileHit(probe.id, hitKey, hitPoint);

      // Plasma ball AoE can clip a weak point if impact is close
      if (!hitWeakPoint && probe.spellId === 'plasma_ball') {
        for (const wp of weakPoints) {
          if (wp.isExposed && hitPoint.distanceTo(wp.worldPos) <= probe.aoeRadius * 0.55) {
            hitWeakPoint = wp;
            break;
          }
        }
      }

      const isCrit = hitWeakPoint !== null;
      const wpDmgMult = hitWeakPoint ? hitWeakPoint.damageMultiplier : 1.0;
      const wpStaggerMult = hitWeakPoint ? hitWeakPoint.staggerMultiplier : 1.0;

      const preStaggerDamage = Math.round(probe.damage * wpDmgMult);
      const displayDamage = computeSpellDamage(probe.damage, wpDmgMult, isStaggered);
      const staggerDmg = Math.round(probe.staggerDamage * wpStaggerMult);

      const res = this.giant.applyDamage(preStaggerDamage, staggerDmg, hitPoint, isCrit);
      this.recordDamageHit(
        probe.spellId,
        displayDamage,
        isCrit,
        hitWeakPoint?.label,
        hitPoint
      );

      if (isCrit) {
        this.vfx.spawnImpactBurst(hitPoint, 'crit');
      }

      if (probe.spellId === 'plasma_ball') {
        this.sceneMgr.triggerHitstop(0.055);
        this.sceneMgr.addCameraShake(0.65);
      } else if (probe.spellId === 'astral_starfall') {
        this.sceneMgr.triggerHitstop(0.025);
        this.sceneMgr.addCameraShake(0.32);
      } else if (isCrit) {
        this.sceneMgr.triggerHitstop(0.03);
        this.sceneMgr.addCameraShake(0.24);
      }

      if (res.staggeredTriggered) {
        this.sceneMgr.triggerHitstop(0.08);
        this.sceneMgr.addCameraShake(0.55);
      }
    }
  }

  private evaluateBeams(
    weakPoints: ActiveWeakPointWorld[],
    bodySpheres: Array<{ center: THREE.Vector3; radius: number }>,
    isStaggered: boolean
  ): void {
    if (!this.giant) return;

    const beams = this.vfx.getActiveBeams();
    for (const beam of beams) {
      if (!beam.tickReady) continue;

      const rayEnd = beam.origin.clone().addScaledVector(beam.direction, beam.range);
      const beamExpand = beam.radius * 0.65;

      let bestT = Infinity;
      let hitPoint: THREE.Vector3 | null = null;
      let hitWeakPoint: ActiveWeakPointWorld | null = null;

      for (const wp of weakPoints) {
        if (!wp.isExposed) continue;
        const res = segmentSphereIntersect(
          beam.origin,
          rayEnd,
          wp.worldPos,
          wp.radius + beamExpand
        );
        if (res.hit && res.t < bestT) {
          bestT = res.t;
          hitPoint = res.point;
          hitWeakPoint = wp;
        }
      }

      for (const sp of bodySpheres) {
        const res = segmentSphereIntersect(
          beam.origin,
          rayEnd,
          sp.center,
          sp.radius + beamExpand
        );
        if (res.hit && res.t < bestT) {
          bestT = res.t;
          hitPoint = res.point;
          hitWeakPoint = null;
        }
      }

      this.vfx.consumeBeamTick(beam.id);

      if (!hitPoint) continue;

      const isCrit = hitWeakPoint !== null;
      const wpDmgMult = hitWeakPoint ? hitWeakPoint.damageMultiplier : 1.0;
      const wpStaggerMult = hitWeakPoint ? hitWeakPoint.staggerMultiplier : 1.0;

      const preStaggerDamage = Math.round(beam.tickDamage * wpDmgMult);
      const displayDamage = computeSpellDamage(beam.tickDamage, wpDmgMult, isStaggered);
      const staggerDmg = Math.round(beam.tickStagger * wpStaggerMult);

      const res = this.giant.applyDamage(preStaggerDamage, staggerDmg, hitPoint, isCrit);
      this.recordDamageHit(
        beam.spellId,
        displayDamage,
        isCrit,
        hitWeakPoint?.label,
        hitPoint
      );
      this.vfx.spawnImpactBurst(hitPoint, isCrit ? 'crit' : 'beam');
      this.sceneMgr.addCameraShake(0.14);

      if (res.staggeredTriggered) {
        this.sceneMgr.triggerHitstop(0.08);
        this.sceneMgr.addCameraShake(0.55);
      }
    }
  }

  private evaluateGiantAttacks(giantYaw: number): void {
    if (!this.giant) return;
    const hitboxes = this.giant.getActiveAttackHitboxes();
    if (hitboxes.length === 0) return;

    const playerPos = this.player.getPosition();
    const playerRadius = this.player.getRadius();

    for (const hb of hitboxes) {
      if (!hb.active || this.hitAttackIds.has(hb.id)) continue;
      if (!isPointInGiantAttackHitbox(playerPos, playerRadius, hb)) continue;

      this.hitAttackIds.add(hb.id);

      const knockDir = new THREE.Vector3(
        playerPos.x - hb.origin.x,
        0.2,
        playerPos.z - hb.origin.z
      );
      if (knockDir.lengthSq() < 0.001) {
        knockDir.set(Math.sin(giantYaw), 0.2, Math.cos(giantYaw));
      }
      knockDir.normalize();

      const res = this.player.applyDamage(hb.damage, knockDir, hb.knockback);
      const afterPos = this.player.getPosition();

      this.events.emit('combat:playerHit', {
        damage: res.taken,
        blocked: res.blocked,
        parried: res.parried,
        position: [afterPos.x, afterPos.y, afterPos.z],
      });

      if (res.parried) {
        this.vfx.spawnImpactBurst(afterPos, 'parry');
        this.events.emit('audio:play', { sfx: 'parry' });
        this.sceneMgr.triggerHitstop(0.065);
        this.sceneMgr.addCameraShake(0.45);
      } else if (res.blocked) {
        this.events.emit('audio:play', { sfx: 'barrier' });
        this.sceneMgr.addCameraShake(0.22);
      } else if (res.taken > 0) {
        this.sceneMgr.addCameraShake(0.42);
      }
    }
  }

  private recordDamageHit(
    spellId: SpellId,
    amount: number,
    isCrit: boolean,
    weakPointLabel: string | undefined,
    worldPos: THREE.Vector3
  ): void {
    this.comboCount += 1;
    this.comboTimer = 3.5;
    this.totalDamageDealt += amount;

    const cam = this.sceneMgr.camera;
    cam.updateMatrixWorld();
    const projected = worldPos.clone().project(cam);
    const screenX = (projected.x + 1) * 0.5;
    const screenY = (1 - projected.y) * 0.5;

    this.events.emit('combat:damage', {
      id: this.nextDamageId++,
      amount,
      isCrit,
      weakPointLabel,
      worldPos: [worldPos.x, worldPos.y, worldPos.z],
      screenX,
      screenY,
      spellId,
    });

    this.events.emit('audio:play', { sfx: isCrit ? 'crit' : 'hit' });
  }
}
