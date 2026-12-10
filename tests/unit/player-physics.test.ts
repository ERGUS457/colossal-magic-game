import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { EventBus } from '../../src/core/EventBus';
import { InputManager } from '../../src/core/InputManager';
import { PlayerController } from '../../src/engine/PlayerController';
import { clampFrameDelta } from '../../src/engine/SceneManager';
import { StageBuilder, computeStageGroundHeight } from '../../src/engine/StageBuilder';

function createMockDomElement() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  return {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: unknown) {
      for (const fn of Array.from(listeners.get(type) ?? [])) {
        fn(ev);
      }
    },
  };
}

function setupPlayer() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.25, 500);
  const events = new EventBus();
  const mockEl = createMockDomElement();
  const input = new InputManager(mockEl as unknown as HTMLElement, events);
  const player = new PlayerController(scene, camera, input, events);
  player.reset(new THREE.Vector3(0, 0, 18));
  return { scene, camera, events, mockEl, input, player };
}

describe('SceneManager timer clamp', () => {
  it('clamps raw frame delta strictly into [0, 0.05]', () => {
    expect(clampFrameDelta(-0.2)).toBe(0);
    expect(clampFrameDelta(0.016)).toBeCloseTo(0.016, 6);
    expect(clampFrameDelta(0.25)).toBe(0.05);
    expect(clampFrameDelta(Number.NaN)).toBe(0);
  });
});

describe('StageBuilder deterministic ground height & lifecycle', () => {
  it('returns deterministic heights matching stage topology across all 3 stages', () => {
    const scene = new THREE.Scene();
    const builder = new StageBuilder(scene);

    builder.loadStage('citadel');
    expect(builder.getArenaRadius()).toBe(85);
    expect(builder.getGroundHeight(0, 0)).toBe(0);
    expect(builder.getGroundHeight(30, 30)).toBe(0);
    expect(builder.getGroundHeight(75, 0)).toBeCloseTo(1.5, 4);
    expect(builder.getGroundHeight(60, 0)).toBe(computeStageGroundHeight('citadel', 60, 0));

    builder.loadStage('caldera');
    expect(builder.getGroundHeight(0, 0)).toBe(0);
    expect(builder.getGroundHeight(10, 10)).toBe(0);
    expect(builder.getGroundHeight(85, 0)).toBeCloseTo(3.0, 4);
    expect(builder.getGroundHeight(50, 0)).toBeGreaterThan(0);

    builder.loadStage('glacier');
    expect(builder.getGroundHeight(0, 0)).toBe(0);
    expect(builder.getGroundHeight(35, 35)).toBe(0);
    expect(builder.getGroundHeight(78, 0)).toBeCloseTo(2.0, 4);

    builder.disposeCurrentStage();
    expect(scene.children).toHaveLength(0);
  });
});

describe('PlayerController physics, resources, dash, flight & parry', () => {
  it('enforces resource pools, spell consumption, and MP/Stamina regeneration', () => {
    const { player, input } = setupPlayer();
    const snap0 = player.getSnapshot();
    expect(snap0.maxHp).toBe(200);
    expect(snap0.maxMp).toBe(160);
    expect(snap0.maxStamina).toBe(100);

    expect(player.canCast('plasma_ball')).toBe(true);
    expect(player.consumeMpAndCooldown('plasma_ball')).toBe(true);
    expect(player.canCast('plasma_ball')).toBe(false); // on 4.0s cooldown

    const afterCast = player.getSnapshot();
    expect(afterCast.mp).toBe(132); // 160 - 28
    expect(afterCast.cooldowns.plasma_ball).toBeCloseTo(4.0, 4);

    // 1.0s regen restores +16 MP
    player.update(1.0, () => 0, 85, null);
    const afterRegen = player.getSnapshot();
    expect(afterRegen.mp).toBeCloseTo(148, 3);
    expect(afterRegen.cooldowns.plasma_ball).toBeCloseTo(3.0, 3);

    input.dispose();
    player.dispose();
  });

  it('triggers Flash Step dash with 12 stamina cost, 28 m/s burst, invuln, and player:dash events', () => {
    const { player, mockEl, events, input } = setupPlayer();
    const dashPayloads: Array<{ position: [number, number, number]; yaw: number }> = [];
    const sfxPayloads: string[] = [];
    events.on('player:dash', (p) => dashPayloads.push(p));
    events.on('audio:play', (p) => sfxPayloads.push(p.sfx));

    mockEl.dispatch('keydown', { code: 'KeyW' });
    mockEl.dispatch('keydown', { code: 'ShiftLeft' });

    player.update(0.05, () => 0, 85, null);
    const snap = player.getSnapshot();

    expect(snap.isDashing).toBe(true);
    expect(snap.stamina).toBeCloseTo(88, 2); // 100 - 12
    expect(snap.invulnRemaining).toBeGreaterThan(0.2);
    expect(Math.hypot(snap.velocity[0], snap.velocity[2])).toBeCloseTo(28, 2);
    expect(dashPayloads.length).toBeGreaterThanOrEqual(1);
    expect(sfxPayloads).toContain('dash');

    // Invulnerable during dash
    const dmgDuringDash = player.applyDamage(50, new THREE.Vector3(0, 0, 1), 10);
    expect(dmgDuringDash).toEqual({ taken: 0, blocked: false, parried: false });

    // Advance past dash duration
    for (let i = 0; i < 6; i++) {
      player.update(0.04, () => 0, 85, null);
    }
    expect(player.getSnapshot().isDashing).toBe(false);
    expect(dashPayloads.length).toBeGreaterThanOrEqual(3);

    input.dispose();
    player.dispose();
  });

  it('supports Jump, Magic Flight ascend/descend, 8/sec stamina drain, and auto-disable at 0 stamina', () => {
    const { player, mockEl, input } = setupPlayer();

    // Jump from ground
    mockEl.dispatch('keydown', { code: 'Space' });
    player.update(0.02, () => 0, 85, null);
    expect(player.getSnapshot().isGrounded).toBe(false);
    expect(player.getSnapshot().velocity[1]).toBeCloseTo(10.5 - 26 * 0.02, 2);
    mockEl.dispatch('keyup', { code: 'Space' });

    // Double-tap Space mid-air enables Magic Flight
    mockEl.dispatch('keydown', { code: 'Space' });
    player.update(0.05, () => 0, 85, null);
    expect(player.getSnapshot().isFlying).toBe(true);
    expect(player.getSnapshot().stamina).toBeCloseTo(100 - 8 * 0.05, 2);

    // Hold Space to ascend
    const yBeforeAscend = player.getPosition().y;
    for (let i = 0; i < 5; i++) {
      player.update(0.05, () => 0, 85, null);
    }
    expect(player.getPosition().y).toBeGreaterThan(yBeforeAscend);
    mockEl.dispatch('keyup', { code: 'Space' });

    // Drain stamina until 0 -> flight auto-disables cleanly
    for (let i = 0; i < 260; i++) {
      player.update(0.05, () => 0, 85, null);
      if (!player.getSnapshot().isFlying) break;
    }
    const endSnap = player.getSnapshot();
    expect(endSnap.isFlying).toBe(false);
    expect(endSnap.stamina).toBe(0);

    input.dispose();
    player.dispose();
  });

  it('grants Perfect Parry (+20 MP, 0 damage) within 0.28s and 80% block mitigation afterward', () => {
    const { player, mockEl, input } = setupPlayer();

    // Spend some MP so +20 MP parry gain is measurable
    player.consumeMpAndCooldown('jet_lance'); // -8 MP -> 152 MP
    expect(player.getSnapshot().mp).toBe(152);

    // Activate Reflective Mana Barrier
    mockEl.dispatch('keydown', { code: 'KeyV' });
    player.update(0.05, () => 0, 85, null);
    expect(player.getSnapshot().isBlocking).toBe(true);

    // Hit within 0.28s window -> Perfect Parry
    const parryRes = player.applyDamage(100, new THREE.Vector3(0, 0, 1), 12);
    expect(parryRes).toEqual({ taken: 0, blocked: true, parried: true });
    expect(player.getSnapshot().mp).toBeCloseTo(160, 2); // capped at 160 (152 + 0.8 regen + 20)

    // Advance past invuln & past 0.28s parry window while still holding block
    for (let i = 0; i < 10; i++) {
      player.update(0.04, () => 0, 85, null);
    }

    const blockRes = player.applyDamage(100, new THREE.Vector3(0, 0, 1), 12);
    expect(blockRes).toEqual({ taken: 20, blocked: true, parried: false });
    expect(player.getSnapshot().hp).toBe(180);

    // Unblocked hit
    mockEl.dispatch('keyup', { code: 'KeyV' });
    player.update(0.02, () => 0, 85, null);
    const rawRes = player.applyDamage(50, new THREE.Vector3(0, 0, 1), 10);
    expect(rawRes).toEqual({ taken: 50, blocked: false, parried: false });
    expect(player.getSnapshot().hp).toBe(130);

    input.dispose();
    player.dispose();
  });

  it('clamps player inside arenaRadius - 2 and never subscribes to ui:* events', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.25, 500);
    const events = new EventBus();
    const onSpy = vi.spyOn(events, 'on');
    const mockEl = createMockDomElement();
    const input = new InputManager(mockEl as unknown as HTMLElement, events);
    const player = new PlayerController(scene, camera, input, events);

    expect(onSpy).not.toHaveBeenCalled();

    player.reset(new THREE.Vector3(0, 0, -82));
    mockEl.dispatch('keydown', { code: 'KeyW' });
    for (let i = 0; i < 20; i++) {
      player.update(0.05, () => 0, 85, null);
    }

    const pos = player.getPosition();
    expect(Math.hypot(pos.x, pos.z)).toBeLessThanOrEqual(83.001);

    input.dispose();
    player.dispose();
  });
});
