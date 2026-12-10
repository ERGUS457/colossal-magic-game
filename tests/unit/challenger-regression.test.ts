import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { isPointInGiantAttackHitbox } from '../../src/combat/CombatSystem';
import { EventBus } from '../../src/core/EventBus';
import { clampFrameDelta } from '../../src/engine/SceneManager';
import type { GameTelemetrySnapshot, GiantAttackHitbox } from '../../src/types/game';
import { HUDController } from '../../src/ui/HUDController';
import { TelemetryBridge } from '../../src/ui/TelemetryBridge';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

function makeSnapshot(overrides: Partial<GameTelemetrySnapshot> = {}): GameTelemetrySnapshot {
  return {
    phase: 'title',
    stageId: 'citadel',
    giantId: 'stone_titan',
    elapsedSeconds: 0,
    comboCount: 0,
    totalDamageDealt: 0,
    spellsCastCount: 0,
    lockedOn: true,
    lockedWeakPointId: 'chest_furnace',
    webglRenderer: 'SwiftShader',
    errorCount: 0,
    player: {
      hp: 200,
      maxHp: 200,
      mp: 160,
      maxMp: 160,
      stamina: 100,
      maxStamina: 100,
      position: [0, 0, 34],
      velocity: [0, 0, 0],
      yaw: 0,
      isFlying: false,
      isDashing: false,
      isBlocking: false,
      isGrounded: true,
      invulnRemaining: 0,
      cooldowns: {
        jet_lance: 0,
        plasma_ball: 0,
        disintegration_beam: 0,
        astral_starfall: 0,
      },
      activeBeamTime: 0,
    },
    giant: null,
    vfx: {
      activeEffects: 0,
      activeProjectiles: 0,
      activeParticles: 0,
      activeMagicCircles: 0,
      bloomEnabled: true,
    },
    ...overrides,
  };
}

function installMinimalDomMocks() {
  class MockClassList {
    private readonly classes = new Set<string>();
    private readonly owner: MockElement;
    constructor(owner: MockElement, initial = '') {
      this.owner = owner;
      for (const c of initial.split(/\s+/).filter(Boolean)) this.classes.add(c);
    }
    add(...tokens: string[]) {
      for (const t of tokens) this.classes.add(t);
      this.sync();
    }
    remove(...tokens: string[]) {
      for (const t of tokens) this.classes.delete(t);
      this.sync();
    }
    toggle(token: string, force?: boolean): boolean {
      const next = force === undefined ? !this.classes.has(token) : force;
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      this.sync();
      return next;
    }
    contains(token: string): boolean {
      return this.classes.has(token);
    }
    syncFromString(cls: string) {
      this.classes.clear();
      for (const c of cls.split(/\s+/).filter(Boolean)) this.classes.add(c);
    }
    private sync() {
      this.owner._className = Array.from(this.classes).join(' ');
    }
  }

  class MockElement {
    tagName: string;
    _className = '';
    classList: MockClassList;
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    children: MockElement[] = [];
    parentNode: MockElement | null = null;
    textContent = '';
    innerHTML = '';
    type = '';
    style = {
      setProperty: vi.fn(),
      transform: '',
      opacity: '',
    };
    private listeners = new Map<string, Array<() => void>>();

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
      this.classList = new MockClassList(this);
    }

    get className(): string {
      return this._className;
    }
    set className(val: string) {
      this._className = val;
      this.classList.syncFromString(val);
    }

    setAttribute(k: string, v: string) {
      this.attributes.set(k, v);
    }
    getAttribute(k: string): string | null {
      return this.attributes.get(k) ?? null;
    }
    append(...nodes: MockElement[]) {
      for (const n of nodes) {
        n.parentNode = this;
        this.children.push(n);
      }
    }
    appendChild(node: MockElement) {
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    addEventListener(type: string, fn: () => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    click() {
      for (const fn of this.listeners.get('click') ?? []) {
        fn();
      }
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    findByTestId(id: string): MockElement | null {
      if (this.dataset.testid === id) return this;
      for (const child of this.children) {
        const hit = child.findByTestId(id);
        if (hit) return hit;
      }
      return null;
    }
  }

  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;

  const mockDoc = {
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
  };
  const mockWin = { innerWidth: 1280, innerHeight: 800 };

  (globalThis as { document: unknown }).document = mockDoc;
  (globalThis as { window: unknown }).window = mockWin;

  return {
    MockElement,
    restore: () => {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document: unknown }).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window: unknown }).window = prevWin;
    },
  };
}

describe('Probe 4: SceneManager clampFrameDelta extreme boundaries', () => {
  it('clamps Infinity, -Infinity, negative, oversized, NaN, and 0 safely into [0, 0.05]', () => {
    expect(clampFrameDelta(Infinity)).toBe(0);
    expect(clampFrameDelta(-Infinity)).toBe(0);
    expect(clampFrameDelta(-1)).toBe(0);
    expect(clampFrameDelta(5.0)).toBe(0.05);
    expect(clampFrameDelta(Number.NaN)).toBe(0);
    expect(clampFrameDelta(0)).toBe(0);
  });
});

describe('Probe 4: Giant attack hitbox boundary precision', () => {
  it('enforces stomp jump clearance at y > 2.2m and rejects below-floor y < -3.0m', () => {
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

    expect(isPointInGiantAttackHitbox(new THREE.Vector3(12, 2.2, 0), 0.65, stomp)).toBe(true);
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(12, 2.21, 0), 0.65, stomp)).toBe(false);
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(12, -3.1, 0), 0.65, stomp)).toBe(false);
  });

  it('enforces 140-degree cleave arc boundary (69 deg hit vs 71 deg miss vs behind miss) and 360-deg spin', () => {
    const cleave140: GiantAttackHitbox = {
      id: 'sweeping_cleave:0',
      kind: 'cleave',
      origin: new THREE.Vector3(0, 0, 0),
      direction: new THREE.Vector3(0, 0, 1),
      radius: 21,
      arcAngle: (140 * Math.PI) / 180,
      maxHeight: 9.0,
      damage: 34,
      knockback: 20,
      active: true,
    };

    const rad69 = (69 * Math.PI) / 180;
    const rad71 = (71 * Math.PI) / 180;
    expect(
      isPointInGiantAttackHitbox(
        new THREE.Vector3(Math.sin(rad69) * 14, 1, Math.cos(rad69) * 14),
        0.65,
        cleave140
      )
    ).toBe(true);
    expect(
      isPointInGiantAttackHitbox(
        new THREE.Vector3(Math.sin(rad71) * 14, 1, Math.cos(rad71) * 14),
        0.65,
        cleave140
      )
    ).toBe(false);
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(0, 1, -14), 0.65, cleave140)).toBe(false);

    const spin360: GiantAttackHitbox = {
      ...cleave140,
      id: 'blade_tempest:0',
      arcAngle: Math.PI * 2,
    };
    expect(isPointInGiantAttackHitbox(new THREE.Vector3(0, 1, -14), 0.65, spin360)).toBe(true);
  });
});

describe('HUDController title-screen selection persistence across RAF updates', () => {
  it('preserves user-selected stage & giant on title screen across subsequent update() frames', () => {
    const env = installMinimalDomMocks();
    try {
      const root = new env.MockElement('div');
      const bus = new EventBus();
      const hud = new HUDController(root as unknown as HTMLElement, bus);
      const startSpy = vi.fn();
      bus.on('ui:startBattle', startSpy);

      // Simulate returning to title after playing caldera + inferno_colossus
      hud.update(makeSnapshot({ phase: 'playing', stageId: 'caldera', giantId: 'inferno_colossus' }));
      hud.update(makeSnapshot({ phase: 'title', stageId: 'caldera', giantId: 'inferno_colossus' }));

      // User clicks Glacier stage and Stone Titan giant
      const glacierBtn = root.findByTestId('stage-card-glacier');
      const titanBtn = root.findByTestId('giant-card-stone_titan');
      const enterBtn = root.findByTestId('enter-battle-btn');
      expect(glacierBtn).not.toBeNull();
      expect(titanBtn).not.toBeNull();
      expect(enterBtn).not.toBeNull();

      glacierBtn!.click();
      titanBtn!.click();

      // Simulate several RAF frames while still on title screen with old snapshot stage/giant
      for (let i = 0; i < 5; i++) {
        hud.update(makeSnapshot({ phase: 'title', stageId: 'caldera', giantId: 'inferno_colossus' }));
      }

      enterBtn!.click();
      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).toHaveBeenCalledWith({
        stageId: 'glacier',
        giantId: 'stone_titan',
      });

      hud.dispose();
    } finally {
      env.restore();
    }
  });
});

describe('TelemetryBridge immutability and disposal contract', () => {
  it('cleans up window.__GAME_STATE__ on dispose() and prevents external mutation of cached telemetry', () => {
    const prevWin = (globalThis as unknown as { window?: Record<string, unknown> }).window;
    const fakeWin: Record<string, unknown> = {};
    (globalThis as unknown as { window: Record<string, unknown> }).window = fakeWin;

    try {
      const bridge = new TelemetryBridge();
      const inputSnap = makeSnapshot({ phase: 'playing', totalDamageDealt: 500 });
      bridge.publish(inputSnap);

      // Mutating caller's input snapshot must not mutate bridge telemetry
      inputSnap.phase = 'defeat';
      inputSnap.player.hp = 1;
      const read1 = fakeWin.__GAME_STATE__ as GameTelemetrySnapshot;
      expect(read1.phase).toBe('playing');
      expect(read1.player.hp).toBe(200);

      // Mutating the value read from window.__GAME_STATE__ must not corrupt subsequent reads
      try {
        read1.phase = 'victory';
        read1.player.hp = 9999;
      } catch {
        // Frozen objects throwing in strict mode is also valid immutability
      }
      const read2 = fakeWin.__GAME_STATE__ as GameTelemetrySnapshot;
      expect(read2.phase).toBe('playing');
      expect(read2.player.hp).toBe(200);

      bridge.dispose();
      expect('__GAME_STATE__' in fakeWin).toBe(false);
    } finally {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window: unknown }).window = prevWin;
    }
  });
});

describe('UI CSS cascade & asset regression checks', () => {
  it('ensures .hud-hidden is not overridden by .title-overlay, .modal-backdrop, or .hud-btn in src/ui/styles.css', () => {
    const css = fs.readFileSync(path.join(ROOT_DIR, 'src/ui/styles.css'), 'utf8');
    // Strip CSS comments
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const hudHiddenIdx = stripped.lastIndexOf('.hud-hidden');
    const titleOverlayIdx = stripped.indexOf('.title-overlay {');
    const modalBackdropIdx = stripped.indexOf('.modal-backdrop {');
    const hudBtnIdx = stripped.indexOf('.hud-btn {');

    expect(hudHiddenIdx).toBeGreaterThanOrEqual(0);
    expect(titleOverlayIdx).toBeGreaterThanOrEqual(0);
    expect(modalBackdropIdx).toBeGreaterThanOrEqual(0);
    expect(hudBtnIdx).toBeGreaterThanOrEqual(0);

    // Unless .hud-hidden uses higher specificity or appears after display:flex / display:inline-flex rules,
    // equal-specificity rules later in source order override display: none.
    const hudHiddenBlock = stripped.slice(hudHiddenIdx, stripped.indexOf('}', hudHiddenIdx) + 1);
    const hasImportant = /display\s*:\s*none\s*!important/.test(hudHiddenBlock);
    const comesAfterAll =
      hudHiddenIdx > titleOverlayIdx && hudHiddenIdx > modalBackdropIdx && hudHiddenIdx > hudBtnIdx;

    expect(hasImportant || comesAfterAll).toBe(true);
  });

  it('ensures index.html defines a local icon link so headless Chromium does not emit 404 console errors for /favicon.ico', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    expect(html).toMatch(/<link[^>]+rel=["'](?:shortcut )?icon["']/i);
  });
});
