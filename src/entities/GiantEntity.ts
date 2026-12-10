import * as THREE from 'three';
import type { EventBus } from '../core/EventBus';
import type {
  ActiveWeakPointWorld,
  GiantAIState,
  GiantAttackDef,
  GiantAttackHitbox,
  GiantConfig,
  GiantSnapshot,
  WeakPointBoneKey,
  WeakPointScreenProjection,
} from '../types/game';

interface BoneRig {
  root: THREE.Group;
  pelvis: THREE.Group;
  torso: THREE.Group;
  chest: THREE.Group;
  core: THREE.Group;
  nape: THREE.Group;
  neck: THREE.Group;
  head: THREE.Group;
  halo: THREE.Group;
  leftShoulder: THREE.Group;
  leftArm: THREE.Group;
  leftForearm: THREE.Group;
  rightShoulder: THREE.Group;
  rightArm: THREE.Group;
  rightForearm: THREE.Group;
  leftLeg: THREE.Group;
  leftShin: THREE.Group;
  rightLeg: THREE.Group;
  rightShin: THREE.Group;
}

interface TelegraphMeshSet {
  group: THREE.Group;
  fillMesh: THREE.Mesh | null;
  ringMesh: THREE.Mesh | null;
  extras: THREE.Mesh[];
}

interface ActiveAttackInstance {
  def: GiantAttackDef;
  targetPos: THREE.Vector3;
  aimDir: THREE.Vector3;
  subTargets: THREE.Vector3[];
  boulderStart: THREE.Vector3;
  hasEmittedImpactVfx: boolean;
  hitEmittedFlags: boolean[];
  vfxGroup: THREE.Group;
}

const STAGGER_DURATION = 4.0;
const DYING_DURATION = 2.0;

export class GiantEntity {
  private readonly scene: THREE.Scene;
  private readonly config: GiantConfig;
  private readonly events: EventBus;
  private readonly rig: BoneRig;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly coreMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly armorMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly haloRings: THREE.Mesh[] = [];
  private readonly telegraphGroup: THREE.Group;
  private readonly activeVfxRoot: THREE.Group;

  private hp: number;
  private stagger = 0;
  private aiState: GiantAIState = 'pursue';
  private stateTimer = 0;
  private attackCooldown = 1.4;
  private isEnraged = false;
  private yaw = 0; // Facing toward +Z / player spawn
  private animClock = 0;
  private hitFlashTimer = 0;
  private baseScale = 1;

  private currentAttack: ActiveAttackInstance | null = null;
  private currentTelegraph: TelegraphMeshSet | null = null;
  private lastAttackId: string | null = null;

  constructor(scene: THREE.Scene, config: GiantConfig, events: EventBus) {
    this.scene = scene;
    this.config = config;
    this.events = events;
    this.hp = config.maxHp;

    this.rig = this.createBoneHierarchy();
    this.rig.root.name = `giant_${config.id}`;
    this.rig.root.position.set(0, 0, -34);
    this.rig.root.rotation.y = this.yaw;

    this.telegraphGroup = new THREE.Group();
    this.telegraphGroup.name = 'giant_telegraphs';
    this.activeVfxRoot = new THREE.Group();
    this.activeVfxRoot.name = 'giant_attack_vfx';

    this.buildSilhouetteGeometry();

    this.scene.add(this.rig.root);
    this.scene.add(this.telegraphGroup);
    this.scene.add(this.activeVfxRoot);

    this.rig.root.updateMatrixWorld(true);
  }

  update(
    dt: number,
    playerPos: THREE.Vector3,
    arenaRadius: number,
    getGroundHeight?: (x: number, z: number) => number
  ): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    if (safeDt <= 0 || this.aiState === 'dead') {
      this.clampPositionToArena(arenaRadius, getGroundHeight);
      this.rig.root.updateMatrixWorld(true);
      return;
    }

    const speedMult = this.isEnraged ? 1.25 : 1.0;
    this.animClock += safeDt * speedMult;
    this.stateTimer += safeDt;

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - safeDt);
    }

    // Orbit astral halo rings continuously
    for (let i = 0; i < this.haloRings.length; i++) {
      const dir = i % 2 === 0 ? 1 : -1;
      this.haloRings[i].rotation.z += safeDt * (1.1 + i * 0.45) * dir * speedMult;
    }

    // Pulse core emissive intensity
    const pulse = 0.85 + Math.sin(this.animClock * 4.2) * 0.25;
    const flashBoost = this.hitFlashTimer > 0 ? 1.35 : 0;
    for (const mat of this.coreMaterials) {
      mat.emissiveIntensity = (this.isEnraged ? 2.6 : 1.8) * pulse + flashBoost;
    }

    const toPlayerX = playerPos.x - this.rig.root.position.x;
    const toPlayerZ = playerPos.z - this.rig.root.position.z;
    const distToPlayer = Math.hypot(toPlayerX, toPlayerZ);
    const desiredYaw = Math.atan2(toPlayerX, toPlayerZ);

    switch (this.aiState) {
      case 'idle': {
        this.aiState = 'pursue';
        this.stateTimer = 0;
        break;
      }
      case 'pursue': {
        this.attackCooldown = Math.max(0, this.attackCooldown - safeDt * speedMult);
        this.turnToward(desiredYaw, safeDt * speedMult);

        const desiredStandOff = 12;
        if (distToPlayer > desiredStandOff) {
          const moveStep = this.config.moveSpeed * speedMult * safeDt;
          const nx = distToPlayer > 0.001 ? toPlayerX / distToPlayer : 0;
          const nz = distToPlayer > 0.001 ? toPlayerZ / distToPlayer : 1;
          this.rig.root.position.x += nx * moveStep;
          this.rig.root.position.z += nz * moveStep;
        }

        if (this.attackCooldown <= 0) {
          const chosen = this.selectAttack(distToPlayer);
          if (chosen) {
            this.beginWindup(chosen, playerPos);
          } else {
            this.attackCooldown = 0.4;
          }
        }
        break;
      }
      case 'windup': {
        if (!this.currentAttack) {
          this.aiState = 'pursue';
          break;
        }
        const effectiveWindup =
          this.currentAttack.def.windupDuration / (this.isEnraged ? 1.15 : 1.0);
        // Track player lightly during first 45% of windup for slams/boulders/spears
        const windupProgress = Math.min(1, this.stateTimer / effectiveWindup);
        if (windupProgress < 0.45) {
          this.turnToward(desiredYaw, safeDt * 1.4);
          if (
            this.currentAttack.def.kind === 'slam' ||
            this.currentAttack.def.kind === 'boulder'
          ) {
            this.currentAttack.targetPos.lerp(playerPos, Math.min(1, safeDt * 5));
            this.currentAttack.targetPos.y = getGroundHeight
              ? getGroundHeight(this.currentAttack.targetPos.x, this.currentAttack.targetPos.z)
              : 0;
          }
          const dir = new THREE.Vector3(
            Math.sin(this.yaw),
            0,
            Math.cos(this.yaw)
          ).normalize();
          this.currentAttack.aimDir.copy(dir);
        }

        this.updateTelegraphVisual(windupProgress);

        if (this.stateTimer >= effectiveWindup) {
          this.beginActiveAttack();
        }
        break;
      }
      case 'attack': {
        if (!this.currentAttack) {
          this.aiState = 'recover';
          this.stateTimer = 0;
          break;
        }
        const activeProgress = Math.min(
          1,
          this.stateTimer / Math.max(0.05, this.currentAttack.def.activeDuration)
        );
        this.updateActiveAttackVisual(safeDt, activeProgress, getGroundHeight);

        if (this.stateTimer >= this.currentAttack.def.activeDuration) {
          this.finishActiveAttack();
        }
        break;
      }
      case 'recover': {
        this.turnToward(desiredYaw, safeDt * 0.45);
        const recDur = this.currentAttack
          ? this.currentAttack.def.recoverDuration / speedMult
          : 1.0;
        if (this.stateTimer >= recDur) {
          this.currentAttack = null;
          this.aiState = 'pursue';
          this.stateTimer = 0;
          this.attackCooldown = this.isEnraged ? 0.85 : 1.25;
        }
        break;
      }
      case 'staggered': {
        if (this.stateTimer >= STAGGER_DURATION) {
          this.stagger = 0;
          this.aiState = 'pursue';
          this.stateTimer = 0;
          this.attackCooldown = 1.1;
        }
        break;
      }
      case 'dying': {
        const t = Math.min(1, this.stateTimer / DYING_DURATION);
        this.rig.root.rotation.x = t * 0.72;
        if (this.stateTimer >= DYING_DURATION) {
          this.aiState = 'dead';
          this.clearAttackVisuals();
        }
        break;
      }
    }

    this.clampPositionToArena(arenaRadius, getGroundHeight);
    this.rig.root.rotation.y = this.yaw;
    this.applyPoseAnimation(safeDt, distToPlayer);
    this.rig.root.updateMatrixWorld(true);
  }

  getWeakPointsWorld(): ActiveWeakPointWorld[] {
    this.rig.root.updateMatrixWorld(true);
    const list: ActiveWeakPointWorld[] = [];
    const offset = new THREE.Vector3();

    for (const wp of this.config.weakPoints) {
      const bone = this.getBone(wp.boneKey);
      offset.set(wp.localOffset[0], wp.localOffset[1], wp.localOffset[2]);
      bone.localToWorld(offset);

      list.push({
        id: wp.id,
        label: wp.label,
        worldPos: offset.clone(),
        radius: wp.radius,
        damageMultiplier: wp.damageMultiplier,
        staggerMultiplier: wp.staggerMultiplier,
        isExposed: this.aiState !== 'dead' && this.aiState !== 'dying',
      });
    }

    return list;
  }

  getBodyHitSpheres(): Array<{ center: THREE.Vector3; radius: number }> {
    this.rig.root.updateMatrixWorld(true);
    const spheres: Array<{ center: THREE.Vector3; radius: number }> = [];
    const s = this.baseScale;

    const addBoneSphere = (
      bone: THREE.Object3D,
      lx: number,
      ly: number,
      lz: number,
      radius: number
    ) => {
      const center = new THREE.Vector3(lx, ly, lz);
      bone.localToWorld(center);
      spheres.push({ center, radius });
    };

    addBoneSphere(this.rig.pelvis, 0, 0, 0, 3.6 * s);
    addBoneSphere(this.rig.torso, 0, 2.2 * s, 0, 4.4 * s);
    addBoneSphere(this.rig.head, 0, 0.8 * s, 0, 2.5 * s);
    addBoneSphere(this.rig.leftArm, 0, -2.2 * s, 0, 2.2 * s);
    addBoneSphere(this.rig.leftForearm, 0, -2.5 * s, 0, 2.1 * s);
    addBoneSphere(this.rig.rightArm, 0, -2.2 * s, 0, 2.2 * s);
    addBoneSphere(this.rig.rightForearm, 0, -2.5 * s, 0, 2.1 * s);
    addBoneSphere(this.rig.leftLeg, 0, -2.6 * s, 0, 2.3 * s);
    addBoneSphere(this.rig.leftShin, 0, -2.8 * s, 0, 2.2 * s);
    addBoneSphere(this.rig.rightLeg, 0, -2.6 * s, 0, 2.3 * s);
    addBoneSphere(this.rig.rightShin, 0, -2.8 * s, 0, 2.2 * s);

    return spheres;
  }

  getActiveAttackHitboxes(): GiantAttackHitbox[] {
    if (this.aiState !== 'attack' || !this.currentAttack) {
      return [];
    }

    const atk = this.currentAttack;
    const def = atk.def;
    const progress = Math.min(1, this.stateTimer / Math.max(0.05, def.activeDuration));
    const hitboxes: GiantAttackHitbox[] = [];

    switch (def.kind) {
      case 'slam': {
        hitboxes.push({
          id: `${def.id}:0`,
          kind: 'slam',
          origin: atk.targetPos.clone(),
          direction: atk.aimDir.clone(),
          radius: def.radius,
          maxHeight: 5.0,
          damage: def.damage,
          knockback: def.knockback,
          active: progress <= 0.85,
        });
        break;
      }
      case 'cleave': {
        const isSpin360 = def.id === 'blade_tempest';
        hitboxes.push({
          id: `${def.id}:0`,
          kind: 'cleave',
          origin: this.rig.root.position.clone(),
          direction: atk.aimDir.clone(),
          radius: def.radius,
          arcAngle: isSpin360 ? Math.PI * 2 : (140 * Math.PI) / 180,
          maxHeight: 9.0,
          damage: def.damage,
          knockback: def.knockback,
          active: progress >= 0.08 && progress <= 0.92,
        });
        break;
      }
      case 'stomp': {
        const currentR = 3.0 + progress * (def.radius - 3.0);
        hitboxes.push({
          id: `${def.id}:0`,
          kind: 'stomp',
          origin: this.rig.root.position.clone(),
          direction: atk.aimDir.clone(),
          innerRadius: Math.max(0, currentR - 2.6),
          radius: currentR + 2.2,
          maxHeight: 2.2,
          damage: def.damage,
          knockback: def.knockback,
          active: true,
        });
        break;
      }
      case 'beam': {
        const sweepAngle = (progress - 0.5) * (Math.PI * 0.65);
        const dir = atk.aimDir
          .clone()
          .applyAxisAngle(new THREE.Vector3(0, 1, 0), sweepAngle)
          .normalize();
        const origin = this.rig.root.position.clone();
        origin.y += 2.0;
        hitboxes.push({
          id: `${def.id}:0`,
          kind: 'beam',
          origin,
          direction: dir,
          radius: def.radius,
          length: def.maxRange,
          maxHeight: 7.0,
          damage: def.damage,
          knockback: def.knockback,
          active: true,
        });
        break;
      }
      case 'boulder': {
        hitboxes.push({
          id: `${def.id}:0`,
          kind: 'boulder',
          origin: atk.targetPos.clone(),
          direction: atk.aimDir.clone(),
          radius: def.radius,
          maxHeight: 6.5,
          damage: def.damage,
          knockback: def.knockback,
          active: progress >= 0.55 && progress <= 0.95,
        });
        break;
      }
      case 'spear': {
        const count = atk.subTargets.length;
        for (let i = 0; i < count; i++) {
          const strikeTime = 0.15 + (i / Math.max(1, count)) * 0.68;
          const active = progress >= strikeTime && progress <= strikeTime + 0.18;
          if (active) {
            hitboxes.push({
              id: `${def.id}:${i}`,
              kind: 'spear',
              origin: atk.subTargets[i].clone(),
              direction: new THREE.Vector3(0, -1, 0),
              radius: def.radius,
              maxHeight: 10.0,
              damage: def.damage,
              knockback: def.knockback,
              active: true,
            });
          }
        }
        break;
      }
      case 'eruption': {
        for (let i = 0; i < atk.subTargets.length; i++) {
          hitboxes.push({
            id: `${def.id}:${i}`,
            kind: 'eruption',
            origin: atk.subTargets[i].clone(),
            direction: new THREE.Vector3(0, 1, 0),
            radius: def.radius,
            maxHeight: 22.0,
            damage: def.damage,
            knockback: def.knockback,
            active: progress >= 0.05 && progress <= 0.9,
          });
        }
        break;
      }
    }

    return hitboxes;
  }

  applyDamage(
    amount: number,
    staggerAmount: number,
    _hitPos: THREE.Vector3,
    isWeakPoint: boolean
  ): {
    hpRemaining: number;
    staggeredTriggered: boolean;
    enragedTriggered: boolean;
    dead: boolean;
  } {
    if (this.aiState === 'dead' || this.aiState === 'dying') {
      return {
        hpRemaining: 0,
        staggeredTriggered: false,
        enragedTriggered: false,
        dead: true,
      };
    }

    const staggerMult = this.aiState === 'staggered' ? 1.5 : 1.0;
    const effectiveDamage = Math.max(0, Math.round(amount * staggerMult));
    this.hp = Math.max(0, this.hp - effectiveDamage);
    this.hitFlashTimer = isWeakPoint ? 0.14 : 0.08;

    let staggeredTriggered = false;
    let enragedTriggered = false;
    let dead = false;

    if (this.hp <= 0) {
      dead = true;
      this.aiState = 'dying';
      this.stateTimer = 0;
      this.clearAttackVisuals();
      this.events.emit('audio:play', { sfx: 'giant_roar' });
    } else {
      if (!this.isEnraged && this.hp / this.config.maxHp <= this.config.enrageHpRatio) {
        this.isEnraged = true;
        enragedTriggered = true;
        this.applyEnrageVisuals();
        this.events.emit('combat:giantEnraged', { giantId: this.config.id });
        this.events.emit('audio:play', { sfx: 'giant_roar' });
      }

      if (this.aiState !== 'staggered') {
        this.stagger = Math.min(this.config.maxStagger, this.stagger + staggerAmount);
        if (this.stagger >= this.config.maxStagger) {
          this.stagger = this.config.maxStagger;
          this.aiState = 'staggered';
          this.stateTimer = 0;
          staggeredTriggered = true;
          this.clearAttackVisuals();
          this.events.emit('combat:giantStaggered', {
            giantId: this.config.id,
            duration: STAGGER_DURATION,
          });
          this.events.emit('audio:play', { sfx: 'giant_roar' });
        }
      }
    }

    return {
      hpRemaining: this.hp,
      staggeredTriggered,
      enragedTriggered,
      dead,
    };
  }

  getLockOnPosition(preferredWeakPointId?: string | null): THREE.Vector3 {
    const wps = this.getWeakPointsWorld();
    if (wps.length === 0) {
      return this.rig.root.position.clone().add(new THREE.Vector3(0, 14, 0));
    }
    if (preferredWeakPointId) {
      const match = wps.find((w) => w.id === preferredWeakPointId);
      if (match) return match.worldPos.clone();
    }
    return wps[0].worldPos.clone();
  }

  getPosition(): THREE.Vector3 {
    return this.rig.root.position.clone();
  }

  getSnapshot(camera: THREE.PerspectiveCamera): GiantSnapshot {
    camera.updateMatrixWorld();
    const wps = this.getWeakPointsWorld();
    const projected: WeakPointScreenProjection[] = wps.map((wp) => {
      const p = wp.worldPos.clone().project(camera);
      const visible = p.z >= -1 && p.z <= 1;
      return {
        id: wp.id,
        label: wp.label,
        screenX: (p.x + 1) * 0.5,
        screenY: (1 - p.y) * 0.5,
        visible,
        distance: camera.position.distanceTo(wp.worldPos),
      };
    });

    return {
      id: this.config.id,
      name: this.config.name,
      title: this.config.title,
      hp: this.hp,
      maxHp: this.config.maxHp,
      stagger: this.stagger,
      maxStagger: this.config.maxStagger,
      isStaggered: this.aiState === 'staggered',
      isEnraged: this.isEnraged,
      aiState: this.aiState,
      currentAttack: this.currentAttack ? this.currentAttack.def.name : null,
      position: [
        this.rig.root.position.x,
        this.rig.root.position.y,
        this.rig.root.position.z,
      ],
      yaw: this.yaw,
      weakPoints: projected,
    };
  }

  dispose(): void {
    this.clearAttackVisuals();
    this.scene.remove(this.rig.root);
    this.scene.remove(this.telegraphGroup);
    this.scene.remove(this.activeVfxRoot);

    for (const geo of this.geometries) {
      geo.dispose();
    }
    this.geometries.length = 0;

    for (const mat of this.materials) {
      mat.dispose();
    }
    this.materials.length = 0;
    this.coreMaterials.length = 0;
    this.armorMaterials.length = 0;
    this.haloRings.length = 0;
  }

  private createBoneHierarchy(): BoneRig {
    const s = this.config.heightMeters / 24;
    this.baseScale = s;

    const root = new THREE.Group();
    const pelvis = new THREE.Group();
    pelvis.position.set(0, 10.2 * s, 0);
    root.add(pelvis);

    const torso = new THREE.Group();
    torso.position.set(0, 1.8 * s, 0);
    pelvis.add(torso);

    const chest = new THREE.Group();
    chest.position.set(0, 3.2 * s, 0);
    torso.add(chest);

    const core = new THREE.Group();
    core.position.set(0, 3.2 * s, 0);
    torso.add(core);

    const neck = new THREE.Group();
    neck.position.set(0, 6.2 * s, 0);
    torso.add(neck);

    const nape = new THREE.Group();
    nape.position.set(0, 0.3 * s, 0);
    neck.add(nape);

    const head = new THREE.Group();
    head.position.set(0, 1.3 * s, 0.2 * s);
    neck.add(head);

    const halo = new THREE.Group();
    halo.position.set(0, 3.2 * s, -0.5 * s);
    head.add(halo);

    const leftShoulder = new THREE.Group();
    leftShoulder.position.set(-5.0 * s, 5.2 * s, 0);
    torso.add(leftShoulder);

    const leftArm = new THREE.Group();
    leftArm.position.set(0, -0.6 * s, 0);
    leftShoulder.add(leftArm);

    const leftForearm = new THREE.Group();
    leftForearm.position.set(0, -4.6 * s, 0);
    leftArm.add(leftForearm);

    const rightShoulder = new THREE.Group();
    rightShoulder.position.set(5.0 * s, 5.2 * s, 0);
    torso.add(rightShoulder);

    const rightArm = new THREE.Group();
    rightArm.position.set(0, -0.6 * s, 0);
    rightShoulder.add(rightArm);

    const rightForearm = new THREE.Group();
    rightForearm.position.set(0, -4.6 * s, 0);
    rightArm.add(rightForearm);

    const leftLeg = new THREE.Group();
    leftLeg.position.set(-2.3 * s, -0.6 * s, 0);
    pelvis.add(leftLeg);

    const leftShin = new THREE.Group();
    leftShin.position.set(0, -4.8 * s, 0);
    leftLeg.add(leftShin);

    const rightLeg = new THREE.Group();
    rightLeg.position.set(2.3 * s, -0.6 * s, 0);
    pelvis.add(rightLeg);

    const rightShin = new THREE.Group();
    rightShin.position.set(0, -4.8 * s, 0);
    rightLeg.add(rightShin);

    return {
      root,
      pelvis,
      torso,
      chest,
      core,
      nape,
      neck,
      head,
      halo,
      leftShoulder,
      leftArm,
      leftForearm,
      rightShoulder,
      rightArm,
      rightForearm,
      leftLeg,
      leftShin,
      rightLeg,
      rightShin,
    };
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private makeArmorMat(color: number, roughness = 0.72, metalness = 0.38): THREE.MeshStandardMaterial {
    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness,
      })
    );
    this.armorMaterials.push(mat);
    return mat;
  }

  private makeCoreMat(color: number, emissiveIntensity = 1.8): THREE.MeshStandardMaterial {
    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity,
        roughness: 0.2,
        metalness: 0.1,
        toneMapped: false,
      })
    );
    this.coreMaterials.push(mat);
    return mat;
  }

  private addBox(
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    rx = 0,
    ry = 0,
    rz = 0
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(w, h, d)), mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private buildSilhouetteGeometry(): void {
    const s = this.baseScale;
    const primary = this.makeArmorMat(this.config.primaryColorHex, 0.72, 0.4);
    const secondary = this.makeArmorMat(this.config.secondaryColorHex, 0.45, 0.68);
    const coreMat = this.makeCoreMat(this.config.coreGlowHex, 1.9);
    const goldAccent = this.makeCoreMat(0xffc95c, 1.3);

    // Common pelvis & lower core block
    this.addBox(this.rig.pelvis, 6.2 * s, 2.8 * s, 4.0 * s, 0, 0, 0, secondary);
    this.addBox(this.rig.torso, 7.6 * s, 6.2 * s, 4.6 * s, 0, 3.0 * s, 0, primary);

    // Legs & shins (customized for astral_archon floating silhouette)
    if (this.config.id === 'astral_archon') {
      // Hovering seraphic lower robes / suspended crystalline greaves
      this.addBox(this.rig.leftLeg, 1.9 * s, 4.4 * s, 2.2 * s, 0, -2.0 * s, 0, primary, 0, 0, 0.1);
      this.addBox(this.rig.rightLeg, 1.9 * s, 4.4 * s, 2.2 * s, 0, -2.0 * s, 0, primary, 0, 0, -0.1);
      const spearTipGeo = this.trackGeo(new THREE.ConeGeometry(1.1 * s, 4.8 * s, 6));
      const lShinMesh = new THREE.Mesh(spearTipGeo, secondary);
      lShinMesh.rotation.x = Math.PI;
      lShinMesh.position.set(0, -1.8 * s, 0);
      this.rig.leftShin.add(lShinMesh);
      const rShinMesh = new THREE.Mesh(spearTipGeo, secondary);
      rShinMesh.rotation.x = Math.PI;
      rShinMesh.position.set(0, -1.8 * s, 0);
      this.rig.rightShin.add(rShinMesh);

      // Hovering golden thruster ring beneath pelvis
      const hoverRing = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(3.8 * s, 0.25 * s, 8, 32)),
        goldAccent
      );
      hoverRing.rotation.x = Math.PI / 2;
      hoverRing.position.set(0, -2.2 * s, 0);
      this.rig.pelvis.add(hoverRing);
      this.haloRings.push(hoverRing);
    } else {
      this.addBox(this.rig.leftLeg, 2.5 * s, 4.8 * s, 2.6 * s, 0, -2.4 * s, 0, primary);
      this.addBox(this.rig.leftShin, 2.3 * s, 4.8 * s, 2.8 * s, 0, -2.4 * s, 0.2 * s, secondary);
      this.addBox(this.rig.leftShin, 2.8 * s, 1.3 * s, 3.8 * s, 0, -4.4 * s, 0.6 * s, secondary);

      this.addBox(this.rig.rightLeg, 2.5 * s, 4.8 * s, 2.6 * s, 0, -2.4 * s, 0, primary);
      this.addBox(this.rig.rightShin, 2.3 * s, 4.8 * s, 2.8 * s, 0, -2.4 * s, 0.2 * s, secondary);
      this.addBox(this.rig.rightShin, 2.8 * s, 1.3 * s, 3.8 * s, 0, -4.4 * s, 0.6 * s, secondary);
    }

    if (this.config.id === 'stone_titan') {
      // Heavy basalt chest slabs & iron ribs
      this.addBox(this.rig.torso, 8.4 * s, 3.2 * s, 5.1 * s, 0, 4.0 * s, 0.2 * s, primary);
      this.addBox(this.rig.torso, 4.4 * s, 2.4 * s, 1.1 * s, -2.2 * s, 3.4 * s, 2.2 * s, secondary, 0, 0.2, 0);
      this.addBox(this.rig.torso, 4.4 * s, 2.4 * s, 1.1 * s, 2.2 * s, 3.4 * s, 2.2 * s, secondary, 0, -0.2, 0);

      // Riveted iron pauldrons
      for (const side of [-1, 1]) {
        const shoulder = side < 0 ? this.rig.leftShoulder : this.rig.rightShoulder;
        const arm = side < 0 ? this.rig.leftArm : this.rig.rightArm;
        const forearm = side < 0 ? this.rig.leftForearm : this.rig.rightForearm;
        this.addBox(shoulder, 3.9 * s, 3.1 * s, 4.0 * s, side * 0.6 * s, 0.4 * s, 0, secondary, 0, 0, side * -0.18);
        const rivetGeo = this.trackGeo(new THREE.CylinderGeometry(0.22 * s, 0.22 * s, 0.4 * s, 8));
        for (let r = -1; r <= 1; r++) {
          const rivet = new THREE.Mesh(rivetGeo, goldAccent);
          rivet.position.set(side * 1.4 * s, 1.9 * s, r * 1.1 * s);
          shoulder.add(rivet);
        }
        this.addBox(arm, 2.3 * s, 4.6 * s, 2.4 * s, 0, -2.2 * s, 0, primary);
        this.addBox(forearm, 2.8 * s, 4.8 * s, 2.9 * s, 0, -2.3 * s, 0.2 * s, secondary);
        this.addBox(forearm, 3.0 * s, 2.1 * s, 3.1 * s, 0, -4.6 * s, 0.3 * s, primary);
      }

      // Armored head & visor
      this.addBox(this.rig.head, 3.0 * s, 3.2 * s, 3.2 * s, 0, 0.9 * s, 0, secondary);
      this.addBox(this.rig.head, 2.2 * s, 0.5 * s, 0.4 * s, 0, 1.1 * s, 1.55 * s, coreMat);

      // Chest furnace core weak point
      const furnaceCore = new THREE.Mesh(
        this.trackGeo(new THREE.OctahedronGeometry(1.65, 1)),
        coreMat
      );
      furnaceCore.position.set(0, 0, 2.5);
      this.rig.chest.add(furnaceCore);

      const furnaceRing = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(2.05, 0.24, 8, 24)),
        goldAccent
      );
      furnaceRing.position.set(0, 0, 2.45);
      this.rig.chest.add(furnaceRing);

      // Exposed Nape Crystal weak point
      const napeCrystal = new THREE.Mesh(
        this.trackGeo(new THREE.OctahedronGeometry(1.45, 0)),
        coreMat
      );
      napeCrystal.scale.set(1.0, 1.4, 0.9);
      napeCrystal.position.set(0, 0.3, -1.9);
      this.rig.nape.add(napeCrystal);
    } else if (this.config.id === 'inferno_colossus') {
      // Jagged obsidian-crimson demonoid plating + spine ridges
      this.addBox(this.rig.torso, 8.6 * s, 4.2 * s, 5.0 * s, 0, 3.9 * s, 0.1 * s, primary);
      for (let i = 0; i < 4; i++) {
        this.addBox(
          this.rig.torso,
          1.4 * s,
          1.8 * s,
          2.2 * s,
          0,
          1.2 * s + i * 1.4 * s,
          -2.4 * s,
          coreMat,
          -0.45,
          0,
          0
        );
      }

      // Flaming shoulder crests & jagged arms
      const crestGeo = this.trackGeo(new THREE.ConeGeometry(1.4 * s, 4.4 * s, 5));
      for (const side of [-1, 1]) {
        const shoulder = side < 0 ? this.rig.leftShoulder : this.rig.rightShoulder;
        const arm = side < 0 ? this.rig.leftArm : this.rig.rightArm;
        const forearm = side < 0 ? this.rig.leftForearm : this.rig.rightForearm;
        this.addBox(shoulder, 3.6 * s, 2.8 * s, 3.6 * s, side * 0.6 * s, 0.4 * s, 0, secondary);
        const crest = new THREE.Mesh(crestGeo, coreMat);
        crest.position.set(side * 1.1 * s, 2.6 * s, 0);
        crest.rotation.z = side * -0.45;
        shoulder.add(crest);

        this.addBox(arm, 2.2 * s, 4.6 * s, 2.2 * s, 0, -2.2 * s, 0, primary);
        this.addBox(forearm, 2.7 * s, 5.0 * s, 2.7 * s, 0, -2.4 * s, 0.2 * s, secondary);
        // Clawed fists
        for (let c = -1; c <= 1; c++) {
          this.addBox(forearm, 0.45 * s, 1.8 * s, 0.55 * s, c * 0.7 * s, -5.0 * s, 0.8 * s, coreMat, 0.25, 0, 0);
        }
      }

      // Demonoid horned head + Horned Crown Core
      this.addBox(this.rig.head, 2.9 * s, 3.0 * s, 3.0 * s, 0, 0.8 * s, 0, primary);
      this.addBox(this.rig.head, 2.0 * s, 0.45 * s, 0.4 * s, 0, 0.95 * s, 1.5 * s, coreMat);
      const hornGeo = this.trackGeo(new THREE.ConeGeometry(0.65 * s, 3.8 * s, 6));
      for (const side of [-1, 1]) {
        const horn = new THREE.Mesh(hornGeo, secondary);
        horn.position.set(side * 1.5 * s, 2.4 * s, 0.3 * s);
        horn.rotation.z = side * -0.55;
        horn.rotation.x = 0.28;
        this.rig.head.add(horn);
      }

      // Molten Furnace chest weak point
      const moltenCore = new THREE.Mesh(
        this.trackGeo(new THREE.DodecahedronGeometry(1.7, 0)),
        coreMat
      );
      moltenCore.position.set(0, 0.2, 2.6);
      this.rig.chest.add(moltenCore);

      // Horned Crown Core weak point
      const crownCore = new THREE.Mesh(
        this.trackGeo(new THREE.OctahedronGeometry(1.35, 0)),
        coreMat
      );
      crownCore.position.set(0, 1.5, 0.7);
      this.rig.head.add(crownCore);
    } else {
      // astral_archon: Seraphic obsidian-and-gold construct + twin crystal blade arms + dual halos
      this.addBox(this.rig.torso, 6.8 * s, 5.6 * s, 3.8 * s, 0, 3.2 * s, 0, primary);
      this.addBox(this.rig.torso, 7.6 * s, 1.4 * s, 4.1 * s, 0, 5.2 * s, 0, secondary);

      // Wing-like back geometric pylons
      for (const side of [-1, 1]) {
        this.addBox(
          this.rig.torso,
          1.2 * s,
          6.8 * s,
          0.7 * s,
          side * 4.4 * s,
          5.6 * s,
          -2.4 * s,
          secondary,
          -0.18,
          0,
          side * -0.35
        );
        this.addBox(
          this.rig.torso,
          0.5 * s,
          5.6 * s,
          0.35 * s,
          side * 5.1 * s,
          6.2 * s,
          -2.6 * s,
          coreMat,
          -0.18,
          0,
          side * -0.38
        );
      }

      // Crystalline blade arms
      const bladeGeo = this.trackGeo(new THREE.ConeGeometry(1.1 * s, 6.6 * s, 4));
      for (const side of [-1, 1]) {
        const shoulder = side < 0 ? this.rig.leftShoulder : this.rig.rightShoulder;
        const arm = side < 0 ? this.rig.leftArm : this.rig.rightArm;
        const forearm = side < 0 ? this.rig.leftForearm : this.rig.rightForearm;
        this.addBox(shoulder, 2.8 * s, 2.2 * s, 2.8 * s, side * 0.4 * s, 0.5 * s, 0, secondary);
        this.addBox(arm, 1.8 * s, 4.4 * s, 1.9 * s, 0, -2.1 * s, 0, primary);
        this.addBox(forearm, 1.9 * s, 3.2 * s, 2.0 * s, 0, -1.6 * s, 0, secondary);
        const blade = new THREE.Mesh(bladeGeo, coreMat);
        blade.rotation.x = Math.PI;
        blade.position.set(0, -5.2 * s, 0.4 * s);
        forearm.add(blade);
      }

      // Seraphic helm
      this.addBox(this.rig.head, 2.4 * s, 3.2 * s, 2.5 * s, 0, 0.9 * s, 0, primary);
      this.addBox(this.rig.head, 2.7 * s, 0.8 * s, 2.7 * s, 0, 2.2 * s, 0, secondary);
      this.addBox(this.rig.head, 1.5 * s, 0.7 * s, 0.35 * s, 0, 1.0 * s, 1.3 * s, coreMat);

      // Astral Heart weak point
      const heart = new THREE.Mesh(
        this.trackGeo(new THREE.OctahedronGeometry(1.55, 1)),
        coreMat
      );
      heart.position.set(0, 0, 2.3);
      this.rig.core.add(heart);

      // Dual counter-rotating geometric halo rings + Halo Eye weak point
      const outerHalo = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(4.4 * s, 0.24 * s, 8, 6)),
        goldAccent
      );
      outerHalo.position.set(0, 0.5, 0);
      this.rig.halo.add(outerHalo);
      this.haloRings.push(outerHalo);

      const innerHalo = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(3.0 * s, 0.2 * s, 8, 8)),
        coreMat
      );
      innerHalo.position.set(0, 0.5, 0.2);
      this.rig.halo.add(innerHalo);
      this.haloRings.push(innerHalo);

      const haloEye = new THREE.Mesh(
        this.trackGeo(new THREE.OctahedronGeometry(1.45, 0)),
        coreMat
      );
      haloEye.position.set(0, 0.5, 0);
      this.rig.halo.add(haloEye);
    }
  }

  private applyEnrageVisuals(): void {
    for (const mat of this.coreMaterials) {
      if (this.config.id === 'inferno_colossus') {
        mat.color.setHex(0xffb84d);
        mat.emissive.setHex(0xff7722);
      } else if (this.config.id === 'stone_titan') {
        mat.emissive.setHex(0x88f4ff);
      } else {
        mat.emissive.setHex(0xfff08a);
      }
      mat.emissiveIntensity = 2.8;
    }
    for (const mat of this.armorMaterials) {
      if (this.config.id === 'inferno_colossus') {
        mat.emissive.setHex(0x521208);
        mat.emissiveIntensity = 0.65;
      }
    }
  }

  private getBone(key: WeakPointBoneKey): THREE.Group {
    switch (key) {
      case 'chest':
        return this.rig.chest;
      case 'core':
        return this.rig.core;
      case 'nape':
        return this.rig.nape;
      case 'head':
        return this.rig.head;
      case 'halo':
        return this.rig.halo;
    }
  }

  private turnToward(targetYaw: number, dt: number): void {
    let diff = targetYaw - this.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const maxStep = this.config.turnSpeed * dt;
    if (Math.abs(diff) <= maxStep) {
      this.yaw = targetYaw;
    } else {
      this.yaw += Math.sign(diff) * maxStep;
    }
  }

  private selectAttack(distToPlayer: number): GiantAttackDef | null {
    const candidates = this.config.attacks.filter((atk) => {
      if (atk.enragedOnly && !this.isEnraged) return false;
      return distToPlayer >= atk.minRange && distToPlayer <= atk.maxRange + 4;
    });

    const pool = candidates.length > 0 ? candidates : this.config.attacks.filter((a) => !a.enragedOnly || this.isEnraged);
    if (pool.length === 0) return null;

    const nonRepeat = pool.filter((a) => a.id !== this.lastAttackId);
    const finalPool = nonRepeat.length > 0 ? nonRepeat : pool;
    const idx = Math.floor(Math.random() * finalPool.length);
    return finalPool[idx];
  }

  private beginWindup(def: GiantAttackDef, playerPos: THREE.Vector3): void {
    this.clearAttackVisuals();
    this.aiState = 'windup';
    this.stateTimer = 0;
    this.lastAttackId = def.id;

    const aimDir = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)).normalize();
    const targetPos = playerPos.clone();
    targetPos.y = 0.08;

    const subTargets: THREE.Vector3[] = [];
    if (def.kind === 'spear') {
      for (let i = 0; i < 5; i++) {
        const angle = (i / 5) * Math.PI * 2;
        const offsetR = i === 0 ? 0 : 7.5;
        subTargets.push(
          new THREE.Vector3(
            playerPos.x + Math.cos(angle) * offsetR,
            0.08,
            playerPos.z + Math.sin(angle) * offsetR
          )
        );
      }
    } else if (def.kind === 'eruption') {
      for (let i = 0; i < 3; i++) {
        const angle = (i / 3) * Math.PI * 2 + 0.4;
        const offsetR = i === 0 ? 0 : 10.5;
        subTargets.push(
          new THREE.Vector3(
            playerPos.x + Math.cos(angle) * offsetR,
            0.08,
            playerPos.z + Math.sin(angle) * offsetR
          )
        );
      }
    }

    const vfxGroup = new THREE.Group();
    this.activeVfxRoot.add(vfxGroup);

    const boulderStart = new THREE.Vector3();
    this.rig.rightForearm.getWorldPosition(boulderStart);

    this.currentAttack = {
      def,
      targetPos,
      aimDir,
      subTargets,
      boulderStart,
      hasEmittedImpactVfx: false,
      hitEmittedFlags: new Array(Math.max(1, subTargets.length)).fill(false),
      vfxGroup,
    };

    this.currentTelegraph = this.createTelegraphVisual(this.currentAttack);
  }

  private createTelegraphVisual(atk: ActiveAttackInstance): TelegraphMeshSet {
    const group = new THREE.Group();
    const crimson = 0xff2a3c;
    const gold = 0xffb84d;

    const ringMat = new THREE.MeshBasicMaterial({
      color: crimson,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const fillMat = new THREE.MeshBasicMaterial({
      color: gold,
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    let fillMesh: THREE.Mesh | null = null;
    let ringMesh: THREE.Mesh | null = null;
    const extras: THREE.Mesh[] = [];

    if (atk.def.kind === 'slam' || atk.def.kind === 'boulder') {
      const r = atk.def.radius;
      ringMesh = new THREE.Mesh(new THREE.RingGeometry(r * 0.9, r, 48), ringMat);
      ringMesh.rotation.x = -Math.PI / 2;
      fillMesh = new THREE.Mesh(new THREE.CircleGeometry(r, 48), fillMat);
      fillMesh.rotation.x = -Math.PI / 2;
      fillMesh.scale.setScalar(0.05);
      group.add(ringMesh, fillMesh);
      group.position.copy(atk.targetPos);
      group.position.y += 0.12;
    } else if (atk.def.kind === 'cleave') {
      const isSpin = atk.def.id === 'blade_tempest';
      const arc = isSpin ? Math.PI * 2 : (140 * Math.PI) / 180;
      const r = atk.def.radius;
      const sectorGeo = new THREE.RingGeometry(4.0, r, 40, 1, -arc / 2, arc);
      fillMesh = new THREE.Mesh(sectorGeo, fillMat);
      fillMesh.rotation.x = -Math.PI / 2;
      fillMesh.rotation.z = Math.PI / 2;
      ringMesh = new THREE.Mesh(
        new THREE.RingGeometry(r * 0.92, r, 40, 1, -arc / 2, arc),
        ringMat
      );
      ringMesh.rotation.x = -Math.PI / 2;
      ringMesh.rotation.z = Math.PI / 2;
      group.add(fillMesh, ringMesh);
      group.position.copy(this.rig.root.position);
      group.position.y += 0.14;
      group.rotation.y = this.yaw;
    } else if (atk.def.kind === 'stomp') {
      const r = atk.def.radius;
      ringMesh = new THREE.Mesh(new THREE.RingGeometry(r * 0.94, r, 64), ringMat);
      ringMesh.rotation.x = -Math.PI / 2;
      fillMesh = new THREE.Mesh(new THREE.RingGeometry(3.0, r * 0.55, 64), fillMat);
      fillMesh.rotation.x = -Math.PI / 2;
      group.add(ringMesh, fillMesh);
      group.position.copy(this.rig.root.position);
      group.position.y += 0.14;
    } else if (atk.def.kind === 'beam') {
      const len = atk.def.maxRange;
      const w = atk.def.radius * 2.2;
      const plane = new THREE.PlaneGeometry(w, len);
      fillMesh = new THREE.Mesh(plane, fillMat);
      fillMesh.rotation.x = -Math.PI / 2;
      fillMesh.position.z = len * 0.5;
      ringMesh = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.15, len), ringMat);
      ringMesh.rotation.x = -Math.PI / 2;
      ringMesh.position.z = len * 0.5;
      ringMesh.position.y = -0.02;
      group.add(fillMesh, ringMesh);
      group.position.copy(this.rig.root.position);
      group.position.y += 0.14;
      group.rotation.y = this.yaw;
    } else {
      // spear or eruption multi-target circles
      const r = atk.def.radius;
      for (const pt of atk.subTargets) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(r * 0.86, r, 32), ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(pt.x, pt.y + 0.14, pt.z);
        const fill = new THREE.Mesh(new THREE.CircleGeometry(r, 32), fillMat);
        fill.rotation.x = -Math.PI / 2;
        fill.position.set(pt.x, pt.y + 0.12, pt.z);
        fill.scale.setScalar(0.1);
        group.add(ring, fill);
        extras.push(fill);
      }
    }

    this.telegraphGroup.add(group);
    return { group, fillMesh, ringMesh, extras };
  }

  private updateTelegraphVisual(progress: number): void {
    if (!this.currentTelegraph || !this.currentAttack) return;
    const t = Math.min(1, Math.max(0, progress));
    const kind = this.currentAttack.def.kind;

    if (kind === 'slam' || kind === 'boulder') {
      this.currentTelegraph.group.position.set(
        this.currentAttack.targetPos.x,
        this.currentAttack.targetPos.y + 0.12,
        this.currentAttack.targetPos.z
      );
      if (this.currentTelegraph.fillMesh) {
        this.currentTelegraph.fillMesh.scale.setScalar(0.15 + t * 0.85);
      }
    } else if (kind === 'cleave' || kind === 'beam') {
      this.currentTelegraph.group.position.set(
        this.rig.root.position.x,
        this.rig.root.position.y + 0.14,
        this.rig.root.position.z
      );
      this.currentTelegraph.group.rotation.y = this.yaw;
      if (this.currentTelegraph.fillMesh) {
        this.currentTelegraph.fillMesh.scale.setScalar(0.35 + t * 0.65);
      }
    } else if (kind === 'stomp') {
      this.currentTelegraph.group.position.set(
        this.rig.root.position.x,
        this.rig.root.position.y + 0.14,
        this.rig.root.position.z
      );
      if (this.currentTelegraph.fillMesh) {
        const s = 0.25 + t * 1.45;
        this.currentTelegraph.fillMesh.scale.setScalar(s);
      }
    } else {
      for (const extra of this.currentTelegraph.extras) {
        extra.scale.setScalar(0.15 + t * 0.85);
      }
    }
  }

  private beginActiveAttack(): void {
    if (!this.currentAttack) return;
    this.disposeTelegraph();
    this.aiState = 'attack';
    this.stateTimer = 0;
    this.events.emit('audio:play', { sfx: 'giant_slam' });

    const atk = this.currentAttack;
    const kind = atk.def.kind;

    if (kind === 'slam') {
      // Leap forward slightly if abyssal_leap
      if (atk.def.id === 'abyssal_leap') {
        this.rig.root.position.lerp(atk.targetPos, 0.55);
      }
      const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(atk.def.radius * 0.55, atk.def.radius * 0.9, 14, 24, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xff5e3a,
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      pillar.position.set(atk.targetPos.x, atk.targetPos.y + 7, atk.targetPos.z);
      atk.vfxGroup.add(pillar);
    } else if (kind === 'stomp') {
      const torus = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.45, 12, 48),
        new THREE.MeshBasicMaterial({
          color: 0xff8a3a,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      torus.rotation.x = Math.PI / 2;
      torus.position.set(this.rig.root.position.x, this.rig.root.position.y + 1.0, this.rig.root.position.z);
      atk.vfxGroup.add(torus);
    } else if (kind === 'beam') {
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(atk.def.radius * 0.65, atk.def.radius * 0.85, atk.def.maxRange, 16),
        new THREE.MeshBasicMaterial({
          color: 0xff6b21,
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      beam.rotation.x = Math.PI / 2;
      atk.vfxGroup.add(beam);
    } else if (kind === 'boulder') {
      this.rig.rightForearm.getWorldPosition(atk.boulderStart);
      const boulder = new THREE.Mesh(
        new THREE.DodecahedronGeometry(2.6, 1),
        new THREE.MeshStandardMaterial({
          color: 0x3a1812,
          emissive: 0xff4818,
          emissiveIntensity: 2.2,
          roughness: 0.6,
        })
      );
      boulder.position.copy(atk.boulderStart);
      atk.vfxGroup.add(boulder);
    } else if (kind === 'spear') {
      for (let i = 0; i < atk.subTargets.length; i++) {
        const spear = new THREE.Mesh(
          new THREE.ConeGeometry(0.9, 9.5, 6),
          new THREE.MeshBasicMaterial({
            color: i % 2 === 0 ? 0x52f2ff : 0xffd56e,
            transparent: true,
            opacity: 0.92,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        spear.rotation.x = Math.PI;
        spear.position.set(atk.subTargets[i].x, 34, atk.subTargets[i].z);
        atk.vfxGroup.add(spear);
      }
    } else if (kind === 'eruption') {
      for (const pt of atk.subTargets) {
        const col = new THREE.Mesh(
          new THREE.CylinderGeometry(atk.def.radius * 0.72, atk.def.radius * 0.9, 26, 20, 1, true),
          new THREE.MeshBasicMaterial({
            color: 0x4df5ff,
            transparent: true,
            opacity: 0.78,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        col.position.set(pt.x, pt.y + 13, pt.z);
        atk.vfxGroup.add(col);
      }
    } else if (kind === 'cleave') {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(atk.def.radius * 0.55, atk.def.radius, 36),
        new THREE.MeshBasicMaterial({
          color: this.config.coreGlowHex,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(this.rig.root.position.x, this.rig.root.position.y + 1.6, this.rig.root.position.z);
      atk.vfxGroup.add(ring);
    }
  }

  private updateActiveAttackVisual(
    _dt: number,
    progress: number,
    getGroundHeight?: (x: number, z: number) => number
  ): void {
    if (!this.currentAttack) return;
    const atk = this.currentAttack;
    const children = atk.vfxGroup.children;

    if (atk.def.kind === 'stomp' && children[0]) {
      const torus = children[0] as THREE.Mesh;
      const r = 3.0 + progress * (atk.def.radius - 3.0);
      torus.scale.set(r, r, 1);
      (torus.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.9 * (1 - progress * 0.6));
    } else if (atk.def.kind === 'beam' && children[0]) {
      const beam = children[0] as THREE.Mesh;
      const sweepAngle = (progress - 0.5) * (Math.PI * 0.65);
      const dir = atk.aimDir
        .clone()
        .applyAxisAngle(new THREE.Vector3(0, 1, 0), sweepAngle)
        .normalize();
      const headPos = new THREE.Vector3();
      this.rig.head.getWorldPosition(headPos);
      beam.position.copy(headPos).addScaledVector(dir, atk.def.maxRange * 0.5);
      beam.position.y = Math.max(2.6, headPos.y * 0.35);
      beam.lookAt(beam.position.clone().add(dir));
      beam.rotateX(Math.PI / 2);
    } else if (atk.def.kind === 'boulder' && children[0]) {
      const boulder = children[0] as THREE.Mesh;
      const flightT = Math.min(1, progress / 0.58);
      if (flightT < 1) {
        boulder.position.lerpVectors(atk.boulderStart, atk.targetPos, flightT);
        boulder.position.y += Math.sin(flightT * Math.PI) * 14;
        boulder.rotation.x += 0.14;
        boulder.rotation.y += 0.18;
      } else {
        boulder.position.copy(atk.targetPos);
        const boomScale = 1 + (progress - 0.58) * 6.5;
        boulder.scale.setScalar(boomScale);
      }
    } else if (atk.def.kind === 'spear') {
      for (let i = 0; i < atk.subTargets.length; i++) {
        const mesh = children[i] as THREE.Mesh | undefined;
        if (!mesh) continue;
        const strikeStart = 0.05 + (i / atk.subTargets.length) * 0.68;
        const localT = Math.min(1, Math.max(0, (progress - strikeStart) / 0.18));
        const gy = getGroundHeight ? getGroundHeight(atk.subTargets[i].x, atk.subTargets[i].z) : 0;
        mesh.position.y = THREE.MathUtils.lerp(34, gy + 4.2, localT);
      }
    } else if (atk.def.kind === 'slam' && children[0]) {
      const pillar = children[0] as THREE.Mesh;
      pillar.scale.set(1 + progress * 0.4, 1.2 - progress * 0.4, 1 + progress * 0.4);
      (pillar.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.78 * (1 - progress));
    } else if (atk.def.kind === 'eruption') {
      for (const child of children) {
        const m = child as THREE.Mesh;
        m.scale.set(1 + progress * 0.25, 0.6 + Math.sin(progress * Math.PI) * 0.8, 1 + progress * 0.25);
        (m.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.85 * (1 - progress * 0.5));
      }
    }
  }

  private finishActiveAttack(): void {
    this.disposeActiveVfxOnly();
    this.aiState = 'recover';
    this.stateTimer = 0;
  }

  private disposeTelegraph(): void {
    if (!this.currentTelegraph) return;
    this.telegraphGroup.remove(this.currentTelegraph.group);
    this.disposeGroupResources(this.currentTelegraph.group);
    this.currentTelegraph = null;
  }

  private disposeActiveVfxOnly(): void {
    if (!this.currentAttack) return;
    this.activeVfxRoot.remove(this.currentAttack.vfxGroup);
    this.disposeGroupResources(this.currentAttack.vfxGroup);
  }

  private clearAttackVisuals(): void {
    this.disposeTelegraph();
    this.disposeActiveVfxOnly();
    this.currentAttack = null;
  }

  private disposeGroupResources(group: THREE.Group): void {
    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
        mesh.geometry.dispose();
        disposedGeos.add(mesh.geometry);
      }
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!disposedMats.has(m)) {
            m.dispose();
            disposedMats.add(m);
          }
        }
      }
    });
  }

  private clampPositionToArena(
    arenaRadius: number,
    getGroundHeight?: (x: number, z: number) => number
  ): void {
    const maxR = Math.max(8, Math.min(arenaRadius - this.config.bodyRadius - 4, 52));
    const r = Math.hypot(this.rig.root.position.x, this.rig.root.position.z);
    if (r > maxR && r > 0.0001) {
      const scale = maxR / r;
      this.rig.root.position.x *= scale;
      this.rig.root.position.z *= scale;
    }

    const groundY = getGroundHeight
      ? getGroundHeight(this.rig.root.position.x, this.rig.root.position.z)
      : 0;
    this.rig.root.position.y = groundY;
  }

  private applyPoseAnimation(dt: number, distToPlayer: number): void {
    const s = this.baseScale;
    const lerpRate = Math.min(1, dt * 8.5);
    const isMoving = this.aiState === 'pursue' && distToPlayer > 12;

    let pelvisY = 10.2 * s;
    let torsoPitch = 0.05;
    let torsoYaw = 0;
    let lArmX = -0.15;
    let rArmX = -0.15;
    let lArmZ = 0.16;
    let rArmZ = -0.16;
    let lLegX = 0;
    let rLegX = 0;
    let lShinX = 0;
    let rShinX = 0;

    if (this.aiState === 'staggered') {
      // Drop to one knee (~7m lower) exposing high weak points
      pelvisY = 3.2 * s;
      torsoPitch = 0.58;
      lArmX = 0.4;
      rArmX = 0.4;
      lArmZ = 0.42;
      rArmZ = -0.42;
      lLegX = -1.15;
      lShinX = 1.45;
      rLegX = 0.35;
      rShinX = 1.25;
    } else if (this.aiState === 'windup' && this.currentAttack) {
      const kind = this.currentAttack.def.kind;
      if (kind === 'slam' || kind === 'boulder') {
        rArmX = -2.4;
        rArmZ = -0.25;
        torsoPitch = -0.18;
      } else if (kind === 'cleave') {
        lArmX = -1.2;
        lArmZ = 1.35;
        torsoYaw = 0.65;
      } else if (kind === 'stomp') {
        rLegX = -0.95;
        rShinX = 1.05;
        pelvisY = 10.7 * s;
      } else {
        lArmX = -1.6;
        rArmX = -1.6;
        torsoPitch = -0.12;
      }
    } else if (this.aiState === 'attack' && this.currentAttack) {
      const kind = this.currentAttack.def.kind;
      if (kind === 'slam' || kind === 'boulder') {
        rArmX = 0.75;
        torsoPitch = 0.38;
      } else if (kind === 'cleave') {
        lArmX = -1.2;
        lArmZ = -0.9;
        torsoYaw = -0.85;
      } else if (kind === 'stomp') {
        rLegX = 0.12;
        rShinX = 0.1;
        pelvisY = 9.5 * s;
      }
    } else if (isMoving) {
      const stride = Math.sin(this.animClock * 3.1);
      pelvisY = (10.2 + Math.abs(stride) * 0.4) * s;
      lLegX = stride * 0.42;
      rLegX = -stride * 0.42;
      lShinX = Math.max(0, -stride * 0.45);
      rShinX = Math.max(0, stride * 0.45);
      lArmX = -stride * 0.32;
      rArmX = stride * 0.32;
      torsoPitch = 0.08;
    } else {
      // Idle breathing / floating for astral_archon
      const bob = Math.sin(this.animClock * 2.0) * (this.config.id === 'astral_archon' ? 0.55 : 0.22);
      pelvisY = (10.2 + bob) * s;
    }

    this.rig.pelvis.position.y = THREE.MathUtils.lerp(this.rig.pelvis.position.y, pelvisY, lerpRate);
    this.rig.torso.rotation.x = THREE.MathUtils.lerp(this.rig.torso.rotation.x, torsoPitch, lerpRate);
    this.rig.torso.rotation.y = THREE.MathUtils.lerp(this.rig.torso.rotation.y, torsoYaw, lerpRate);
    this.rig.leftArm.rotation.x = THREE.MathUtils.lerp(this.rig.leftArm.rotation.x, lArmX, lerpRate);
    this.rig.rightArm.rotation.x = THREE.MathUtils.lerp(this.rig.rightArm.rotation.x, rArmX, lerpRate);
    this.rig.leftArm.rotation.z = THREE.MathUtils.lerp(this.rig.leftArm.rotation.z, lArmZ, lerpRate);
    this.rig.rightArm.rotation.z = THREE.MathUtils.lerp(this.rig.rightArm.rotation.z, rArmZ, lerpRate);
    this.rig.leftLeg.rotation.x = THREE.MathUtils.lerp(this.rig.leftLeg.rotation.x, lLegX, lerpRate);
    this.rig.rightLeg.rotation.x = THREE.MathUtils.lerp(this.rig.rightLeg.rotation.x, rLegX, lerpRate);
    this.rig.leftShin.rotation.x = THREE.MathUtils.lerp(this.rig.leftShin.rotation.x, lShinX, lerpRate);
    this.rig.rightShin.rotation.x = THREE.MathUtils.lerp(this.rig.rightShin.rotation.x, rShinX, lerpRate);
  }
}
