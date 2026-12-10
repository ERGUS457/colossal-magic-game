import type * as THREE from 'three';

export type StageId = 'citadel' | 'caldera' | 'glacier';
export type GiantId = 'stone_titan' | 'inferno_colossus' | 'astral_archon';
export type SpellId =
  | 'jet_lance'
  | 'plasma_ball'
  | 'disintegration_beam'
  | 'astral_starfall';
export type GamePhase = 'title' | 'playing' | 'paused' | 'victory' | 'defeat';
export type WeakPointBoneKey = 'chest' | 'head' | 'nape' | 'core' | 'halo';
export type GiantAIState =
  | 'idle'
  | 'pursue'
  | 'windup'
  | 'attack'
  | 'recover'
  | 'staggered'
  | 'dying'
  | 'dead';

export interface StageConfig {
  id: StageId;
  name: string;
  subtitle: string;
  description: string;
  defaultGiantId: GiantId;
  arenaRadius: number;
  skyTopHex: number;
  skyHorizonHex: number;
  skyGlowHex: number;
  fogHex: number;
  fogDensity: number;
  ambientHex: number;
  ambientIntensity: number;
  sunHex: number;
  sunIntensity: number;
  sunPosition: [number, number, number];
  accentHex: number;
}

export interface WeakPointDef {
  id: string;
  label: string;
  boneKey: WeakPointBoneKey;
  localOffset: [number, number, number];
  radius: number;
  damageMultiplier: number;
  staggerMultiplier: number;
}

export interface GiantAttackDef {
  id: string;
  name: string;
  kind: 'slam' | 'cleave' | 'stomp' | 'beam' | 'boulder' | 'spear' | 'eruption';
  minRange: number;
  maxRange: number;
  windupDuration: number;
  activeDuration: number;
  recoverDuration: number;
  damage: number;
  knockback: number;
  radius: number;
  enragedOnly?: boolean;
}

export interface GiantConfig {
  id: GiantId;
  name: string;
  title: string;
  description: string;
  heightMeters: number;
  maxHp: number;
  maxStagger: number;
  moveSpeed: number;
  turnSpeed: number;
  bodyRadius: number;
  enrageHpRatio: number;
  primaryColorHex: number;
  secondaryColorHex: number;
  coreGlowHex: number;
  weakPoints: WeakPointDef[];
  attacks: GiantAttackDef[];
}

export interface SpellConfig {
  id: SpellId;
  hotkey: string;
  name: string;
  incantation: string;
  subtitle: string;
  manaCost: number;
  cooldown: number;
  castWindup: number;
  duration: number;
  baseDamage: number;
  staggerDamage: number;
  range: number;
  speed: number;
  aoeRadius: number;
  colorHex: number;
  coreColorHex: number;
}

export interface ActiveWeakPointWorld {
  id: string;
  label: string;
  worldPos: THREE.Vector3;
  radius: number;
  damageMultiplier: number;
  staggerMultiplier: number;
  isExposed: boolean;
}

export interface GiantAttackHitbox {
  id: string;
  kind: GiantAttackDef['kind'];
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  radius: number;
  innerRadius?: number;
  arcAngle?: number;
  maxHeight?: number;
  length?: number;
  damage: number;
  knockback: number;
  active: boolean;
}

export interface ActiveProjectileHitProbe {
  id: number;
  spellId: SpellId;
  position: THREE.Vector3;
  prevPosition: THREE.Vector3;
  radius: number;
  damage: number;
  staggerDamage: number;
  aoeRadius: number;
  alive: boolean;
  hitIds: Set<string>;
}

export interface ActiveBeamProbe {
  id: number;
  spellId: 'disintegration_beam';
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  range: number;
  radius: number;
  tickDamage: number;
  tickStagger: number;
  tickReady: boolean;
}

export interface PlayerSnapshot {
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  stamina: number;
  maxStamina: number;
  position: [number, number, number];
  velocity: [number, number, number];
  yaw: number;
  isFlying: boolean;
  isDashing: boolean;
  isBlocking: boolean;
  isGrounded: boolean;
  invulnRemaining: number;
  cooldowns: Record<SpellId, number>;
  activeBeamTime: number;
}

export interface WeakPointScreenProjection {
  id: string;
  label: string;
  screenX: number;
  screenY: number;
  visible: boolean;
  distance: number;
}

export interface GiantSnapshot {
  id: GiantId;
  name: string;
  title: string;
  hp: number;
  maxHp: number;
  stagger: number;
  maxStagger: number;
  isStaggered: boolean;
  isEnraged: boolean;
  aiState: GiantAIState;
  currentAttack: string | null;
  position: [number, number, number];
  yaw: number;
  weakPoints: WeakPointScreenProjection[];
}

export interface VFXStats {
  activeEffects: number;
  activeProjectiles: number;
  activeParticles: number;
  activeMagicCircles: number;
  bloomEnabled: boolean;
}

export interface DamageEvent {
  id: number;
  amount: number;
  isCrit: boolean;
  weakPointLabel?: string;
  worldPos: [number, number, number];
  screenX: number;
  screenY: number;
  spellId: SpellId;
}

export interface GameTelemetrySnapshot {
  phase: GamePhase;
  stageId: StageId;
  giantId: GiantId;
  elapsedSeconds: number;
  comboCount: number;
  totalDamageDealt: number;
  spellsCastCount: number;
  lockedOn: boolean;
  lockedWeakPointId: string | null;
  player: PlayerSnapshot;
  giant: GiantSnapshot | null;
  vfx: VFXStats;
  webglRenderer: string;
  errorCount: number;
}

export interface GameEventMap {
  'game:phaseChanged': { phase: GamePhase; stageId: StageId; giantId: GiantId };
  'spell:cast': { spellId: SpellId; name: string; incantation: string; position: [number, number, number] };
  'combat:damage': DamageEvent;
  'combat:giantStaggered': { giantId: GiantId; duration: number };
  'combat:giantEnraged': { giantId: GiantId };
  'combat:playerHit': { damage: number; blocked: boolean; parried: boolean; position: [number, number, number] };
  'player:dash': { position: [number, number, number]; yaw: number };
  'combat:lockOnChanged': { locked: boolean; targetLabel: string | null };
  'ui:startBattle': { stageId: StageId; giantId: GiantId };
  'ui:castSpell': { spellId: SpellId };
  'ui:toggleFlight': void;
  'ui:toggleLockOn': void;
  'ui:toggleBloom': { enabled: boolean };
  'ui:toggleMute': { muted: boolean };
  'ui:setPhase': { phase: GamePhase };
  'audio:play': {
    sfx:
      | 'lance'
      | 'plasma_charge'
      | 'plasma_boom'
      | 'beam'
      | 'starfall'
      | 'dash'
      | 'barrier'
      | 'parry'
      | 'giant_slam'
      | 'giant_roar'
      | 'hit'
      | 'crit'
      | 'victory'
      | 'defeat';
  };
}
