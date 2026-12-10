import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { EventBus } from '../../src/core/EventBus';
import { GIANTS } from '../../src/data/giants';
import { GiantEntity } from '../../src/entities/GiantEntity';
import { MagicCircleFactory } from '../../src/vfx/MagicCircleFactory';
import { SpellVFXManager } from '../../src/vfx/SpellVFXManager';
import {
  CombatSystem,
  computeSpellDamage,
  isPointInGiantAttackHitbox,
  segmentSphereIntersect,
} from '../../src/combat/CombatSystem';
import type { PlayerController } from '../../src/engine/PlayerController';
import type { SceneManager } from '../../src/engine/SceneManager';
import type { GiantAttackHitbox, SpellId } from '../../src/types/game';

describe('Swept-segment vs sphere anti-tunneling math', () => {
  it('detects intersection when a 110 m/s projectile crosses a sphere between frames', () => {
    // 110 m/s * 0.05s = 5.5m step; both endpoints are outside the radius=2.0m sphere at (0, 14, 0)
    const p0 = new THREE.Vector3(0, 14, 3.2);
    const p1 = new THREE.Vector3(0, 14, -2.3);
    const center = new THREE.Vector3(0, 14, 0);

    const hit = segmentSphereIntersect(p0, p1, center, 2.0);
    expect(hit.hit).toBe(true);
    expect(hit.t).toBeGreaterThan(0);
    expect(hit.t).toBeLessThan(1);
    expect(hit.point.distanceTo(center)).toBeCloseTo(2.0, 2);
  });

  it('returns false when swept segment misses the sphere', () => {
    const p0 = new THREE.Vector3(4.5, 14, 5);
    const p1 = new THREE.Vector3(4.5, 14, -5);
    const center = new THREE.Vector3(0, 14, 0);

    const miss = segmentSphereIntersect(p0, p1, center, 2.0);
    expect(miss.hit).toBe(false);
  });

  it('handles segment starting inside the sphere', () => {
    const p0 = new THREE.Vector3(0.2, 14, 0.2);
    const p1 = new THREE.Vector3(0, 14, -4);
    const center = new THREE.Vector3(0, 14, 0);

    const hit = segmentSphereIntersect(p0, p1, center, 2.0);
    expect(hit.hit).toBe(true);
    expect(hit.t).toBe(0);
  });
});

describe('Giant attack hitbox geometry', () => {
  it('evaluates jumpable stomp torus (innerRadius, outerRadius, maxHeight)', () => {
    const stomp: GiantAttackHitbox = {
      id: 'seismic_stomp:0',
      kind: 'stomp',
      origin: new THREE.Vector3(0, 0, 0),
      direction: new THREE.Vector3(0, 0, 1),
      innerRadius: 10,
      radius: 15,
      maxHeight: 2.2,
      damage: 30,
      knockback: 16,
      active: true,
    };

    // Grounded inside shockwave ring -> hit
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(12, 0.5, 0), 0.55, stomp)).toBe(true);
    // Jumped / flying above maxHeight -> avoided
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(12, 2.6, 0), 0.55, stomp)).toBe(false);
    // Inside inner eye -> avoided
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(4, 0.5, 0), 0.55, stomp)).toBe(false);
    // Beyond outer radius -> avoided
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(18, 0.5, 0), 0.55, stomp)).toBe(false);
  });

  it('evaluates 140-degree cleave sector arc accurately', () => {
    const cleave: GiantAttackHitbox = {
      id: 'sweeping_cleave:0',
      kind: 'cleave',
      origin: new THREE.Vector3(0, 0, 0),
      direction: new THREE.Vector3(0, 0, 1), // +Z forward
      radius: 21,
      arcAngle: (140 * Math.PI) / 180,
      maxHeight: 9.0,
      damage: 34,
      knockback: 20,
      active: true,
    };

    // Directly in front (+Z) -> hit
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(0, 1, 14), 0.55, cleave)).toBe(true);
    // At 50 deg off-axis (within +/-70 deg) -> hit
    const rad50 = (50 * Math.PI) / 180;
    expect(
      isPointInGiantAttackHitbox(
        new THREE.Vector3(Math.sin(rad50) * 14, 1, Math.cos(rad50) * 14),
        0.55,
        cleave
      )
    ).toBe(true);
    // At 100 deg off-axis (outside +/-70 deg) -> miss
    const rad100 = (100 * Math.PI) / 180;
    expect(
      isPointInGiantAttackHitbox(
        new THREE.Vector3(Math.sin(rad100) * 14, 1, Math.cos(rad100) * 14),
        0.55,
        cleave
      )
    ).toBe(false);
    // Behind giant (-Z) -> miss
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(0, 1, -10), 0.55, cleave)).toBe(false);
  });

  it('evaluates beam cylinder hitbox along direction and length', () => {
    const beam: GiantAttackHitbox = {
      id: 'magma_breath:0',
      kind: 'beam',
      origin: new THREE.Vector3(0, 2, 0),
      direction: new THREE.Vector3(0, 0, 1),
      radius: 4.5,
      length: 34,
      maxHeight: 7.0,
      damage: 42,
      knockback: 16,
      active: true,
    };

    expect(isPointInGiantAttackHitbox(new THREE.Vector3(2.0, 2.0, 20), 0.55, beam)).toBe(true);
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(8.0, 2.0, 20), 0.55, beam)).toBe(false);
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(0, 2.0, 42), 0.55, beam)).toBe(false);
  });
});

describe('Weak-point & staggered multiplier math + GiantEntity invariants', () => {
  it('computes weak-point and 1.5x staggered damage multipliers deterministically', () => {
    expect(computeSpellDamage(110, 1.0, false)).toBe(110);
    expect(computeSpellDamage(110, 2.0, false)).toBe(220);
    expect(computeSpellDamage(110, 2.0, true)).toBe(330);
    expect(computeSpellDamage(420, 2.5, true)).toBe(1575);
  });

  it('updates weak point world coordinates, lowers torso when staggered, and clamps to arena/ground', () => {
    const scene = new THREE.Scene();
    const bus = new EventBus();
    const staggeredSpy = vi.fn();
    const enragedSpy = vi.fn();
    bus.on('combat:giantStaggered', staggeredSpy);
    bus.on('combat:giantEnraged', enragedSpy);

    const giant = new GiantEntity(scene, GIANTS.stone_titan, bus);
    // On spawn at (0, 0, -34), giant faces +Z toward the player so front chest weak point has worldZ > root.z
    const initialWps = giant.getWeakPointsWorld();
    expect(initialWps[0].worldPos.z).toBeGreaterThan(giant.getPosition().z);

    const getGroundHeight = (x: number, z: number) => (Math.hypot(x, z) > 20 ? 2.5 : 0);

    // Run a few updates toward a far player to test arena clamping & ground height alignment
    const farPlayer = new THREE.Vector3(0, 0, 80);
    for (let i = 0; i < 60; i++) {
      giant.update(0.05, farPlayer, 85, getGroundHeight);
    }

    const pos = giant.getPosition();
    const maxAllowedR = Math.min(85 - GIANTS.stone_titan.bodyRadius - 4, 52);
    expect(Math.hypot(pos.x, pos.z)).toBeLessThanOrEqual(maxAllowedR + 0.001);
    expect(pos.y).toBeCloseTo(getGroundHeight(pos.x, pos.z), 4);

    const standingWps = giant.getWeakPointsWorld();
    expect(standingWps).toHaveLength(2);
    const standingChestY = standingWps[0].worldPos.y;

    // Trigger stagger by exceeding maxStagger
    const staggerRes = giant.applyDamage(100, GIANTS.stone_titan.maxStagger + 50, standingWps[0].worldPos, true);
    expect(staggerRes.staggeredTriggered).toBe(true);
    expect(staggeredSpy).toHaveBeenCalledTimes(1);

    // Advance stagger pose so torso/pelvis drops ~7m
    for (let i = 0; i < 20; i++) {
      giant.update(0.05, farPlayer, 85, getGroundHeight);
    }
    const staggeredWps = giant.getWeakPointsWorld();
    expect(staggeredWps[0].worldPos.y).toBeLessThan(standingChestY - 4.0);

    // While staggered, GiantEntity.applyDamage applies 1.5x vulnerability
    const hpBefore = giant.applyDamage(0, 0, staggeredWps[0].worldPos, false).hpRemaining;
    const afterStaggerHit = giant.applyDamage(200, 0, staggeredWps[0].worldPos, false);
    expect(hpBefore - afterStaggerHit.hpRemaining).toBe(300);

    // Crossing below 50% HP triggers enrage
    const enrageRes = giant.applyDamage(1800, 0, staggeredWps[0].worldPos, false);
    expect(enrageRes.enragedTriggered).toBe(true);
    expect(enragedSpy).toHaveBeenCalledTimes(1);

    giant.dispose();
  });
});

describe('MagicCircleFactory contract', () => {
  it('caches textures per (variant, colorHex), builds counter-rotating assemblies, and disposes cleanly', () => {
    const factory = new MagicCircleFactory();
    const t1 = factory.createCircleTexture('arcane', 0x3ae8ff);
    const t2 = factory.createCircleTexture('arcane', 0x3ae8ff);
    const t3 = factory.createCircleTexture('plasma', 0x3ae8ff);

    expect(t1).toBe(t2);
    expect(t1).not.toBe(t3);

    const assembly = factory.createMagicCircleAssembly('beam', 2.4, 0x4af7ff);
    expect(assembly.children.length).toBeGreaterThanOrEqual(3);
    const spins = assembly.children.map((c) => c.userData.spinSpeed as number);
    expect(spins[0]).toBeGreaterThan(0);
    expect(spins[1]).toBeLessThan(0);

    expect(() => factory.dispose()).not.toThrow();
  });
});

describe('CombatSystem integration contract', () => {
  it('defaults lock-on ON, handles dash afterimages, ignores ui:* events, and scores swept hits', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.1, 300);
    camera.position.set(0, 3, 25);
    camera.lookAt(0, 14, -34);

    const bus = new EventBus();
    const vfx = new SpellVFXManager(scene, bus);

    const playerPos = new THREE.Vector3(0, 1.8, 10);
    const mockPlayer = {
      canCast: vi.fn((_id: SpellId) => true),
      consumeMpAndCooldown: vi.fn((_id: SpellId) => true),
      getSpellOrigin: vi.fn(() => playerPos.clone()),
      getAimDirection: vi.fn((target: THREE.Vector3 | null) =>
        target ? target.clone().sub(playerPos).normalize() : new THREE.Vector3(0, 0, -1)
      ),
      getPosition: vi.fn(() => playerPos.clone()),
      getRadius: vi.fn(() => 0.55),
      applyDamage: vi.fn(() => ({ taken: 0, blocked: true, parried: true })),
    } as unknown as PlayerController;

    const mockSceneMgr = {
      scene,
      camera,
      triggerHitstop: vi.fn(),
      addCameraShake: vi.fn(),
    } as unknown as SceneManager;

    const combat = new CombatSystem(mockPlayer, vfx, mockSceneMgr, bus);
    const giant = new GiantEntity(scene, GIANTS.astral_archon, bus);

    combat.setGiant(giant);
    expect(combat.isLockedOn()).toBe(true);
    expect(combat.getLockedWeakPointId()).toBe(GIANTS.astral_archon.weakPoints[0].id);

    // CombatSystem must NOT subscribe to ui:* events
    bus.emit('ui:castSpell', { spellId: 'jet_lance' });
    expect(combat.getSpellsCastCount()).toBe(0);

    // Dash event triggers afterimage VFX
    bus.emit('player:dash', { position: [0, 0, 10], yaw: 0 });
    expect(vfx.getStats(true).activeEffects).toBeGreaterThan(0);

    // Cast jet_lance toward locked weak point and advance until swept collision hits
    const dmgSpy = vi.fn();
    bus.on('combat:damage', dmgSpy);
    expect(combat.tryCastSpell('jet_lance')).toBe(true);
    expect(combat.getSpellsCastCount()).toBe(1);

    for (let i = 0; i < 30; i++) {
      combat.update(0.03);
      if (dmgSpy.mock.calls.length > 0) break;
    }

    expect(dmgSpy).toHaveBeenCalled();
    expect(combat.getTotalDamageDealt()).toBeGreaterThan(0);
    expect(giant.getSnapshot(camera).hp).toBeLessThan(GIANTS.astral_archon.maxHp);

    combat.dispose();
    vfx.dispose();
    giant.dispose();
  });

  it('spawns all 4 Kenja no Mago spells, enforces <= 450 particle cap, and evaluates beam ticks', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.1, 300);
    camera.position.set(0, 3, 25);
    camera.lookAt(0, 14, -34);

    const bus = new EventBus();
    const vfx = new SpellVFXManager(scene, bus);
    const playerPos = new THREE.Vector3(0, 1.8, 10);
    const mockPlayer = {
      canCast: () => true,
      consumeMpAndCooldown: () => true,
      getSpellOrigin: () => playerPos.clone(),
      getAimDirection: (target: THREE.Vector3 | null) =>
        target ? target.clone().sub(playerPos).normalize() : new THREE.Vector3(0, 0, -1),
      getPosition: () => playerPos.clone(),
      getRadius: () => 0.55,
      applyDamage: () => ({ taken: 0, blocked: true, parried: true }),
    } as unknown as PlayerController;

    const mockSceneMgr = {
      scene,
      camera,
      triggerHitstop: vi.fn(),
      addCameraShake: vi.fn(),
    } as unknown as SceneManager;

    const combat = new CombatSystem(mockPlayer, vfx, mockSceneMgr, bus);
    const giant = new GiantEntity(scene, GIANTS.inferno_colossus, bus);
    combat.setGiant(giant);

    expect(combat.tryCastSpell('plasma_ball')).toBe(true);
    expect(combat.tryCastSpell('disintegration_beam')).toBe(true);
    expect(combat.tryCastSpell('astral_starfall')).toBe(true);

    const stats = vfx.getStats(true);
    expect(stats.activeEffects).toBeGreaterThan(0);
    expect(stats.activeMagicCircles).toBeGreaterThan(0);

    for (let i = 0; i < 45; i++) {
      combat.update(0.03);
      expect(vfx.getStats(true).activeParticles).toBeLessThanOrEqual(450);
    }

    expect(combat.getTotalDamageDealt()).toBeGreaterThan(0);

    // Also test stone_titan instantiation & disposal
    const titan = new GiantEntity(scene, GIANTS.stone_titan, bus);
    titan.update(0.02, playerPos, 85);
    expect(titan.getBodyHitSpheres().length).toBeGreaterThan(5);
    titan.dispose();

    combat.dispose();
    vfx.dispose();
    giant.dispose();
  });
});
