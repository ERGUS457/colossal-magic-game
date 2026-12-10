import type { GameTelemetrySnapshot } from '../types/game';

declare global {
  interface Window {
    __GAME_STATE__?: GameTelemetrySnapshot | null;
  }
}

function cloneSnapshot(snapshot: GameTelemetrySnapshot): GameTelemetrySnapshot {
  return {
    phase: snapshot.phase,
    stageId: snapshot.stageId,
    giantId: snapshot.giantId,
    elapsedSeconds: snapshot.elapsedSeconds,
    comboCount: snapshot.comboCount,
    totalDamageDealt: snapshot.totalDamageDealt,
    spellsCastCount: snapshot.spellsCastCount,
    lockedOn: snapshot.lockedOn,
    lockedWeakPointId: snapshot.lockedWeakPointId,
    webglRenderer: snapshot.webglRenderer,
    errorCount: snapshot.errorCount,
    player: {
      hp: snapshot.player.hp,
      maxHp: snapshot.player.maxHp,
      mp: snapshot.player.mp,
      maxMp: snapshot.player.maxMp,
      stamina: snapshot.player.stamina,
      maxStamina: snapshot.player.maxStamina,
      position: [...snapshot.player.position] as [number, number, number],
      velocity: [...snapshot.player.velocity] as [number, number, number],
      yaw: snapshot.player.yaw,
      isFlying: snapshot.player.isFlying,
      isDashing: snapshot.player.isDashing,
      isBlocking: snapshot.player.isBlocking,
      isGrounded: snapshot.player.isGrounded,
      invulnRemaining: snapshot.player.invulnRemaining,
      cooldowns: { ...snapshot.player.cooldowns },
      activeBeamTime: snapshot.player.activeBeamTime,
    },
    giant: snapshot.giant
      ? {
          id: snapshot.giant.id,
          name: snapshot.giant.name,
          title: snapshot.giant.title,
          hp: snapshot.giant.hp,
          maxHp: snapshot.giant.maxHp,
          stagger: snapshot.giant.stagger,
          maxStagger: snapshot.giant.maxStagger,
          isStaggered: snapshot.giant.isStaggered,
          isEnraged: snapshot.giant.isEnraged,
          aiState: snapshot.giant.aiState,
          currentAttack: snapshot.giant.currentAttack,
          position: [...snapshot.giant.position] as [number, number, number],
          yaw: snapshot.giant.yaw,
          weakPoints: snapshot.giant.weakPoints.map((wp) => ({ ...wp })),
        }
      : null,
    vfx: { ...snapshot.vfx },
  };
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
  } else {
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreeze(prop);
    }
  }
  return Object.freeze(value);
}

export class TelemetryBridge {
  private latest: GameTelemetrySnapshot | null = null;
  private installed = false;

  constructor() {
    if (typeof window === 'undefined') return;
    Object.defineProperty(window, '__GAME_STATE__', {
      configurable: true,
      enumerable: true,
      get: () => this.latest,
    });
    this.installed = true;
  }

  publish(snapshot: GameTelemetrySnapshot): void {
    this.latest = deepFreeze(cloneSnapshot(snapshot));
  }

  dispose(): void {
    this.latest = null;
    if (this.installed && typeof window !== 'undefined') {
      delete window.__GAME_STATE__;
      this.installed = false;
    }
  }
}
