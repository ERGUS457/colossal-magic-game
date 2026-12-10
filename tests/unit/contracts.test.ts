import { describe, it, expect, vi } from 'vitest';
import { EventBus } from '../../src/core/EventBus';
import { InputManager } from '../../src/core/InputManager';
import { AudioEngine } from '../../src/core/AudioEngine';
import { STAGES, STAGE_LIST } from '../../src/data/stages';
import { GIANTS, GIANT_LIST } from '../../src/data/giants';
import { SPELLS, SPELL_LIST } from '../../src/data/spells';
import type { GameEventMap } from '../../src/types/game';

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
    listenerCount(type: string): number {
      return listeners.get(type)?.size ?? 0;
    },
    requestPointerLock: () => Promise.reject(new Error('NotAllowedError')),
  };
}

describe('EventBus contract', () => {
  it('delivers typed events, supports unsubscribe, and clears listeners', () => {
    const bus = new EventBus();
    const received: string[] = [];

    const unsub1 = bus.on('spell:cast', (payload) => {
      received.push(`${payload.spellId}:${payload.name}`);
      unsub1();
    });
    const unsub2 = bus.on('spell:cast', (payload) => {
      received.push(`second:${payload.spellId}`);
    });

    bus.emit('spell:cast', {
      spellId: 'jet_lance',
      name: 'Supersonic Jet Lance',
      incantation: 'Pierce!',
      position: [0, 1, 0],
    });
    bus.emit('spell:cast', {
      spellId: 'plasma_ball',
      name: 'Hyper Thermal Plasma Ball',
      incantation: 'Ignite!',
      position: [0, 1, 0],
    });

    expect(received).toEqual([
      'jet_lance:Supersonic Jet Lance',
      'second:jet_lance',
      'second:plasma_ball',
    ]);

    unsub2();
    bus.clear();
    bus.emit('ui:toggleFlight', undefined);
    expect(received).toHaveLength(3);
  });
});

describe('Stage, Giant, and Spell data contracts', () => {
  it('defines >= 3 valid stages matching default giants', () => {
    expect(STAGE_LIST.length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(STAGES)).toEqual(expect.arrayContaining(['citadel', 'caldera', 'glacier']));

    for (const stage of STAGE_LIST) {
      expect(stage.arenaRadius).toBe(85);
      expect(GIANTS[stage.defaultGiantId]).toBeDefined();
      expect(stage.fogDensity).toBeGreaterThan(0);
      expect(stage.sunIntensity).toBeGreaterThan(0);
    }
  });

  it('defines >= 3 colossal giants with weak points and >= 1.0s telegraphed attacks', () => {
    expect(GIANT_LIST.length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(GIANTS)).toEqual(
      expect.arrayContaining(['stone_titan', 'inferno_colossus', 'astral_archon'])
    );

    for (const giant of GIANT_LIST) {
      expect(giant.heightMeters).toBeGreaterThanOrEqual(24);
      expect(giant.heightMeters).toBeLessThanOrEqual(28);
      expect(giant.maxHp).toBeGreaterThan(0);
      expect(giant.maxStagger).toBeGreaterThan(0);
      expect(giant.weakPoints.length).toBeGreaterThanOrEqual(2);
      for (const wp of giant.weakPoints) {
        expect(wp.radius).toBeGreaterThan(0);
        expect(wp.damageMultiplier).toBeGreaterThan(1);
        expect(wp.staggerMultiplier).toBeGreaterThan(1);
      }

      expect(giant.attacks.length).toBeGreaterThanOrEqual(3);
      for (const atk of giant.attacks) {
        expect(atk.windupDuration).toBeGreaterThanOrEqual(1.0);
        expect(atk.activeDuration).toBeGreaterThan(0);
        expect(atk.recoverDuration).toBeGreaterThan(0);
        expect(atk.damage).toBeGreaterThan(0);
        expect(atk.radius).toBeGreaterThan(0);
        expect(atk.maxRange).toBeGreaterThan(atk.minRange);
      }
    }
  });

  it('defines 4 Kenja no Mago spells with total burst MP = 116 <= 160', () => {
    expect(SPELL_LIST).toHaveLength(4);
    expect(Object.keys(SPELLS)).toEqual([
      'jet_lance',
      'plasma_ball',
      'disintegration_beam',
      'astral_starfall',
    ]);

    const totalBurstMp = SPELL_LIST.reduce((acc, s) => acc + s.manaCost, 0);
    expect(totalBurstMp).toBe(116);
    expect(totalBurstMp).toBeLessThanOrEqual(160);

    expect(SPELLS.jet_lance.manaCost).toBe(8);
    expect(SPELLS.plasma_ball.manaCost).toBe(28);
    expect(SPELLS.disintegration_beam.manaCost).toBe(38);
    expect(SPELLS.astral_starfall.manaCost).toBe(42);

    for (const spell of SPELL_LIST) {
      expect(spell.incantation.length).toBeGreaterThan(10);
      expect(spell.cooldown).toBeGreaterThan(0);
      expect(spell.baseDamage).toBeGreaterThan(0);
      expect(spell.staggerDamage).toBeGreaterThan(0);
    }
  });
});

describe('InputManager safety contract', () => {
  it('tracks keys/mouse, prevents default on control keys, avoids ui:* emissions, and guards pointer lock', async () => {
    const bus = new EventBus();
    const uiSpy = vi.fn();
    bus.on('ui:castSpell', uiSpy);
    bus.on('ui:toggleFlight', uiSpy);
    bus.on('ui:toggleLockOn', uiSpy);
    bus.on('ui:setPhase', uiSpy);

    const mockEl = createMockDomElement();
    const input = new InputManager(mockEl as unknown as HTMLElement, bus);

    const preventTab = vi.fn();
    const preventSpace = vi.fn();
    const preventContext = vi.fn();

    mockEl.dispatch('keydown', { code: 'Tab', preventDefault: preventTab });
    mockEl.dispatch('keydown', { code: 'Space', preventDefault: preventSpace });
    mockEl.dispatch('contextmenu', { preventDefault: preventContext });

    expect(preventTab).toHaveBeenCalledTimes(1);
    expect(preventSpace).toHaveBeenCalledTimes(1);
    expect(preventContext).toHaveBeenCalledTimes(1);
    expect(input.isDown('Tab')).toBe(true);
    expect(input.consumePress('Tab')).toBe(true);
    expect(input.consumePress('Tab')).toBe(false);

    mockEl.dispatch('keyup', { code: 'Tab' });
    expect(input.isDown('Tab')).toBe(false);

    mockEl.dispatch('mousedown', { button: 0, clientX: 100, clientY: 100, preventDefault: vi.fn() });
    expect(input.isPrimaryFireHeld()).toBe(true);
    mockEl.dispatch('mousemove', { clientX: 124, clientY: 112, movementX: 0, movementY: 0 });
    expect(input.consumeMouseLook()).toEqual({ dx: 24, dy: 12 });
    expect(input.consumeMouseLook()).toEqual({ dx: 0, dy: 0 });
    mockEl.dispatch('mouseup', { button: 0 });
    expect(input.isPrimaryFireHeld()).toBe(false);

    mockEl.dispatch('mousedown', { button: 2, clientX: 0, clientY: 0, preventDefault: vi.fn() });
    expect(input.isSecondaryBlockHeld()).toBe(true);
    mockEl.dispatch('mouseup', { button: 2 });
    expect(input.isSecondaryBlockHeld()).toBe(false);

    expect(() => input.requestPointerLock()).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    expect(uiSpy).not.toHaveBeenCalled();

    input.dispose();
    expect(mockEl.listenerCount('mousedown')).toBe(0);
    expect(mockEl.listenerCount('contextmenu')).toBe(0);
  });
});

describe('AudioEngine safety contract', () => {
  it('handles missing AudioContext gracefully across all SFX kinds and mute toggles', () => {
    const bus = new EventBus();
    const audio = new AudioEngine(bus);

    expect(audio.isMuted()).toBe(false);
    audio.setMuted(true);
    expect(audio.isMuted()).toBe(true);
    audio.setMuted(false);
    expect(() => audio.unlock()).not.toThrow();

    const sfxList: Array<GameEventMap['audio:play']['sfx']> = [
      'lance',
      'plasma_charge',
      'plasma_boom',
      'beam',
      'starfall',
      'dash',
      'barrier',
      'parry',
      'giant_slam',
      'giant_roar',
      'hit',
      'crit',
      'victory',
      'defeat',
    ];

    for (const sfx of sfxList) {
      expect(() => bus.emit('audio:play', { sfx })).not.toThrow();
    }

    expect(() => audio.dispose()).not.toThrow();
  });
});
