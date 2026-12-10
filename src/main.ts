import * as THREE from 'three';
import { CombatSystem } from './combat/CombatSystem';
import { AudioEngine } from './core/AudioEngine';
import { EventBus } from './core/EventBus';
import { InputManager } from './core/InputManager';
import { GIANTS } from './data/giants';
import { PlayerController } from './engine/PlayerController';
import { SceneManager } from './engine/SceneManager';
import { StageBuilder } from './engine/StageBuilder';
import { GiantEntity } from './entities/GiantEntity';
import type {
  GamePhase,
  GameTelemetrySnapshot,
  GiantId,
  StageId,
} from './types/game';
import { HUDController } from './ui/HUDController';
import { TelemetryBridge } from './ui/TelemetryBridge';
import { SpellVFXManager } from './vfx/SpellVFXManager';

function bootstrap(): () => void {
  const appRoot = document.getElementById('app');
  if (!appRoot) {
    throw new Error('Root element #app not found');
  }

  // Dedicated full-viewport container for WebGL canvas beneath the fixed HUD layer
  const canvasContainer = document.createElement('div');
  canvasContainer.id = 'scene-container';
  canvasContainer.style.position = 'fixed';
  canvasContainer.style.inset = '0';
  canvasContainer.style.width = '100%';
  canvasContainer.style.height = '100%';
  canvasContainer.style.zIndex = '0';
  appRoot.appendChild(canvasContainer);

  const events = new EventBus();
  const sceneMgr = new SceneManager(canvasContainer);
  const stageBuilder = new StageBuilder(sceneMgr.scene);
  const input = new InputManager(sceneMgr.renderer.domElement, events);
  const audio = new AudioEngine(events);
  const player = new PlayerController(sceneMgr.scene, sceneMgr.camera, input, events);
  const vfx = new SpellVFXManager(sceneMgr.scene, events);
  const combat = new CombatSystem(player, vfx, sceneMgr, events);
  const hud = new HUDController(appRoot, events);
  const telemetry = new TelemetryBridge();

  let phase: GamePhase = 'title';
  let currentStageId: StageId = 'citadel';
  let currentGiantId: GiantId = 'stone_titan';
  let giant: GiantEntity | null = null;
  let battleElapsed = 0;
  let titleElapsed = 0;
  let errorCount = 0;
  let disposed = false;
  let rafId = 0;
  let lastTimestamp = performance.now();

  const exitPointerLockSafely = (): void => {
    try {
      if (typeof document !== 'undefined' && document.pointerLockElement) {
        document.exitPointerLock?.();
      }
    } catch {
      // Ignore pointer lock exit errors in restricted/headless contexts
    }
  };

  const setPhase = (nextPhase: GamePhase): void => {
    if (phase === nextPhase) return;
    if (phase === 'playing' && nextPhase !== 'playing') {
      exitPointerLockSafely();
    }
    phase = nextPhase;
    player.setCombatActive(phase === 'playing');
    events.emit('game:phaseChanged', {
      phase,
      stageId: currentStageId,
      giantId: currentGiantId,
    });
  };

  const spawnStageAndGiant = (stageId: StageId, giantId: GiantId): void => {
    if (giant) {
      combat.setGiant(null);
      giant.dispose();
      giant = null;
    }

    vfx.clearAll();
    combat.resetStats();

    currentStageId = stageId;
    currentGiantId = giantId;

    stageBuilder.loadStage(stageId);
    giant = new GiantEntity(sceneMgr.scene, GIANTS[giantId], events);

    const spawnGroundY = stageBuilder.getGroundHeight(0, 34);
    player.reset(new THREE.Vector3(0, spawnGroundY, 34));
    combat.setGiant(giant);
  };

  const clearBufferedInputs = (): void => {
    input.consumeMouseLook();
    input.consumePress('Digit1');
    input.consumePress('Digit2');
    input.consumePress('Digit3');
    input.consumePress('Digit4');
    input.consumePress('KeyE');
    input.consumePress('KeyR');
    input.consumePress('KeyT');
    input.consumePress('Tab');
    input.consumePress('KeyQ');
    input.consumePress('Mouse0');
    input.consumePress('Mouse1');
    input.consumePress('Mouse2');
    input.consumePress('Space');
    input.consumePress('KeyF');
    input.consumePress('ShiftLeft');
    input.consumePress('ShiftRight');
  };

  const startBattle = (stageId: StageId, giantId: GiantId): void => {
    audio.unlock();
    spawnStageAndGiant(stageId, giantId);
    battleElapsed = 0;
    clearBufferedInputs();
    input.consumePress('Escape');
    input.consumePress('KeyP');
    player.setCombatActive(true);
    phase = 'playing';
    events.emit('game:phaseChanged', {
      phase: 'playing',
      stageId: currentStageId,
      giantId: currentGiantId,
    });
  };

  // Load initial Stage 1 + preview giant behind title overlay
  spawnStageAndGiant('citadel', 'stone_titan');
  player.setCombatActive(false);

  // Sole subscriber to ui:* events
  const unsubscribers: Array<() => void> = [
    events.on('ui:startBattle', ({ stageId, giantId }) => {
      startBattle(stageId, giantId);
    }),
    events.on('ui:castSpell', ({ spellId }) => {
      audio.unlock();
      if (phase === 'playing') {
        combat.tryCastSpell(spellId);
      }
    }),
    events.on('ui:toggleFlight', () => {
      audio.unlock();
      if (phase === 'playing') {
        player.toggleFlight();
      }
    }),
    events.on('ui:toggleLockOn', () => {
      audio.unlock();
      if (phase === 'playing') {
        combat.toggleLockOn(false);
      }
    }),
    events.on('ui:toggleBloom', ({ enabled }) => {
      sceneMgr.setBloomEnabled(enabled);
    }),
    events.on('ui:toggleMute', ({ muted }) => {
      audio.setMuted(muted);
    }),
    events.on('ui:setPhase', ({ phase: nextPhase }) => {
      if (nextPhase === 'title') {
        spawnStageAndGiant(currentStageId, currentGiantId);
        battleElapsed = 0;
        clearBufferedInputs();
        setPhase('title');
      } else {
        setPhase(nextPhase);
      }
    }),
  ];

  // Global error tracking for telemetry
  const onError = (): void => {
    errorCount += 1;
  };
  const onUnhandledRejection = (): void => {
    errorCount += 1;
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  // Unlock Web Audio on first user interaction
  const onFirstInteraction = (): void => {
    audio.unlock();
  };
  window.addEventListener('pointerdown', onFirstInteraction, { passive: true });
  window.addEventListener('keydown', onFirstInteraction, { passive: true });

  // Request pointer lock only when clicking the 3D canvas during active combat
  const canvas = sceneMgr.renderer.domElement;
  const onCanvasClick = (e: MouseEvent): void => {
    audio.unlock();
    if (phase === 'playing' && e.target === canvas) {
      input.requestPointerLock();
    }
  };
  canvas.addEventListener('click', onCanvasClick);

  const onResize = (): void => {
    sceneMgr.resize();
  };
  window.addEventListener('resize', onResize);

  const getGroundHeight = (x: number, z: number): number => stageBuilder.getGroundHeight(x, z);

  const buildSnapshot = (): GameTelemetrySnapshot => ({
    phase,
    stageId: currentStageId,
    giantId: currentGiantId,
    elapsedSeconds: battleElapsed,
    comboCount: combat.getComboCount(),
    totalDamageDealt: combat.getTotalDamageDealt(),
    spellsCastCount: combat.getSpellsCastCount(),
    lockedOn: combat.isLockedOn(),
    lockedWeakPointId: combat.getLockedWeakPointId(),
    player: player.getSnapshot(),
    giant: giant ? giant.getSnapshot(sceneMgr.camera) : null,
    vfx: vfx.getStats(sceneMgr.isBloomEnabled()),
    webglRenderer: sceneMgr.getRendererInfo(),
    errorCount,
  });

  const pollCombatInputs = (): void => {
    if (input.consumePress('Escape') || input.consumePress('KeyP')) {
      setPhase('paused');
      return;
    }

    if (input.consumePress('Digit1') || input.isPrimaryFireHeld()) {
      combat.tryCastSpell('jet_lance');
    }
    if (input.consumePress('Digit2') || input.consumePress('KeyE')) {
      combat.tryCastSpell('plasma_ball');
    }
    if (input.consumePress('Digit3') || input.consumePress('KeyR')) {
      combat.tryCastSpell('disintegration_beam');
    }
    if (input.consumePress('Digit4') || input.consumePress('KeyT')) {
      combat.tryCastSpell('astral_starfall');
    }

    const shiftHeld = input.isDown('ShiftLeft') || input.isDown('ShiftRight');
    if (input.consumePress('Tab') || input.consumePress('KeyQ')) {
      combat.toggleLockOn(shiftHeld);
    }
    if (input.consumePress('Mouse1')) {
      combat.toggleLockOn(true);
    }
  };

  const frame = (now: number): void => {
    if (disposed) return;

    const rawDt = Math.max(0, (now - lastTimestamp) / 1000);
    lastTimestamp = now;

    const { simDt, renderDt } = sceneMgr.stepTimers(rawDt);

    if (phase === 'title') {
      titleElapsed += renderDt;
      stageBuilder.update(renderDt, titleElapsed);
      clearBufferedInputs();
      input.consumePress('Escape');
      input.consumePress('KeyP');

      // Gentle cinematic camera orbit framing the live 3D arena and giant
      const orbitAngle = titleElapsed * 0.14;
      const orbitRadius = 56;
      const camX = Math.sin(orbitAngle) * orbitRadius;
      const camZ = Math.cos(orbitAngle) * orbitRadius;
      const camY = Math.max(15, stageBuilder.getGroundHeight(camX, camZ) + 15);
      sceneMgr.camera.position.set(camX, camY, camZ);
      sceneMgr.camera.lookAt(0, 11, -18);

      sceneMgr.render(renderDt);
    } else if (phase === 'playing') {
      battleElapsed += simDt;
      pollCombatInputs();

      // Re-check phase in case pause was triggered during pollCombatInputs
      if (phase === 'playing') {
        const arenaRadius = stageBuilder.getArenaRadius();
        stageBuilder.update(simDt, battleElapsed);

        const lockTarget = combat.getLockTargetPosition();
        player.update(simDt, getGroundHeight, arenaRadius, lockTarget);

        if (giant) {
          giant.update(simDt, player.getPosition(), arenaRadius, getGroundHeight);
        }

        combat.update(simDt);

        if (giant) {
          const giantSnap = giant.getSnapshot(sceneMgr.camera);
          if (giantSnap.hp <= 0) {
            setPhase('victory');
            events.emit('audio:play', { sfx: 'victory' });
          }
        }

        if (phase === 'playing') {
          const playerSnap = player.getSnapshot();
          if (playerSnap.hp <= 0) {
            setPhase('defeat');
            events.emit('audio:play', { sfx: 'defeat' });
          }
        }
      }

      sceneMgr.render(renderDt);
    } else {
      // 'paused' | 'victory' | 'defeat'
      if (phase === 'paused' && (input.consumePress('Escape') || input.consumePress('KeyP'))) {
        setPhase('playing');
      } else {
        input.consumePress('Escape');
        input.consumePress('KeyP');
      }
      clearBufferedInputs();
      sceneMgr.render(renderDt);
    }

    const snapshot = buildSnapshot();
    hud.update(snapshot);
    telemetry.publish(snapshot);

    if (!disposed) {
      rafId = window.requestAnimationFrame(frame);
    }
  };

  // Publish initial state immediately and start loop
  const initialSnapshot = buildSnapshot();
  hud.update(initialSnapshot);
  telemetry.publish(initialSnapshot);
  rafId = window.requestAnimationFrame(frame);

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;

    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }

    exitPointerLockSafely();

    for (const unsub of unsubscribers) {
      unsub();
    }
    unsubscribers.length = 0;

    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
    window.removeEventListener('pointerdown', onFirstInteraction);
    window.removeEventListener('keydown', onFirstInteraction);
    window.removeEventListener('resize', onResize);
    canvas.removeEventListener('click', onCanvasClick);

    hud.dispose();
    telemetry.dispose();
    combat.dispose();
    vfx.dispose();
    if (giant) {
      giant.dispose();
      giant = null;
    }
    player.dispose();
    stageBuilder.disposeCurrentStage();
    input.dispose();
    audio.dispose();
    sceneMgr.dispose();
    events.clear();

    if (canvasContainer.parentElement === appRoot) {
      appRoot.removeChild(canvasContainer);
    }
  };

  window.addEventListener('beforeunload', cleanup);
  return cleanup;
}

const disposeApp = bootstrap();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposeApp();
  });
}
