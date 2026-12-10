import './tokens.css';
import './styles.css';

import { EventBus } from '../core/EventBus';
import { GIANT_LIST } from '../data/giants';
import { SPELL_LIST, SPELLS } from '../data/spells';
import { STAGE_LIST, STAGES } from '../data/stages';
import type {
  DamageEvent,
  GamePhase,
  GameTelemetrySnapshot,
  GiantId,
  SpellId,
  StageId,
} from '../types/game';

interface DamagePoolItem {
  el: HTMLDivElement;
  active: boolean;
  startMs: number;
  baseX: number;
  baseY: number;
}

const DAMAGE_POOL_SIZE = 18;
const DAMAGE_LIFETIME_MS = 850;
const INCANTATION_LIFETIME_MS = 2200;

function createSvgElement(pathMarkup: string, viewBox = '0 0 24 24', cls = ''): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  svg.innerHTML = pathMarkup;
  return svg;
}

function getStageSigilSvg(stageId: StageId): SVGSVGElement {
  switch (stageId) {
    case 'citadel':
      return createSvgElement(
        '<path d="M4 20h16M6 20V9l3-3v3h6V6l3 3v11M10 20v-5h4v5" />',
        '0 0 24 24',
        'selector-sigil'
      );
    case 'caldera':
      return createSvgElement(
        '<path d="M3 20l5-10 4 4 4-8 5 14H3z" /><circle cx="12" cy="5" r="1.5" />',
        '0 0 24 24',
        'selector-sigil'
      );
    case 'glacier':
      return createSvgElement(
        '<path d="M12 2l5 8-5 12-5-12 5-8zM5 10h14" />',
        '0 0 24 24',
        'selector-sigil'
      );
  }
}

function getGiantSigilSvg(giantId: GiantId): SVGSVGElement {
  switch (giantId) {
    case 'stone_titan':
      return createSvgElement(
        '<polygon points="12 3 20 8 18 19 6 19 4 8" /><circle cx="12" cy="12" r="2.5" />',
        '0 0 24 24',
        'selector-sigil'
      );
    case 'inferno_colossus':
      return createSvgElement(
        '<path d="M5 4l3 5-2 11h12l-2-11 3-5-4 3-3-3-3 3-4-3z" /><circle cx="12" cy="14" r="2" />',
        '0 0 24 24',
        'selector-sigil'
      );
    case 'astral_archon':
      return createSvgElement(
        '<circle cx="12" cy="12" r="8" /><polygon points="12 2 15 12 12 22 9 12" />',
        '0 0 24 24',
        'selector-sigil'
      );
  }
}

function getSpellSigilSvg(spellId: SpellId): SVGSVGElement {
  switch (spellId) {
    case 'jet_lance':
      return createSvgElement(
        '<path d="M4 20L20 4M13 4h7v7M7 13l4 4" />',
        '0 0 24 24',
        'spell-sigil'
      );
    case 'plasma_ball':
      return createSvgElement(
        '<circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="9" stroke-dasharray="3 3" />',
        '0 0 24 24',
        'spell-sigil'
      );
    case 'disintegration_beam':
      return createSvgElement(
        '<circle cx="6" cy="12" r="3" /><path d="M9 12h12M16 8l5 4-5 4" />',
        '0 0 24 24',
        'spell-sigil'
      );
    case 'astral_starfall':
      return createSvgElement(
        '<path d="M12 2l2.2 6.5L21 9l-5 4.2L17.5 20 12 16.5 6.5 20 8 13.2 3 9l6.8-.5z" />',
        '0 0 24 24',
        'spell-sigil'
      );
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export class HUDController {
  private readonly rootEl: HTMLElement;
  private readonly events: EventBus;
  private readonly unsubscribers: Array<() => void> = [];

  private hudContainer: HTMLDivElement;
  private titleOverlay: HTMLDivElement;
  private combatHud: HTMLDivElement;
  private modalBackdrop: HTMLDivElement;

  private selectedStageId: StageId = 'citadel';
  private selectedGiantId: GiantId = 'stone_titan';
  private currentPhase: GamePhase = 'title';
  private bloomEnabled = true;
  private audioMuted = false;

  // Selector buttons
  private stageButtons = new Map<StageId, HTMLButtonElement>();
  private giantButtons = new Map<GiantId, HTMLButtonElement>();

  // Giant HUD elements
  private giantNameEl!: HTMLSpanElement;
  private giantTitleEl!: HTMLSpanElement;
  private giantEnragedBadge!: HTMLSpanElement;
  private giantStaggeredBadge!: HTMLSpanElement;
  private giantAttackBadge!: HTMLSpanElement;
  private giantHpFill!: HTMLDivElement;
  private giantHpVal!: HTMLSpanElement;
  private giantStaggerFill!: HTMLDivElement;
  private giantStaggerVal!: HTMLSpanElement;

  // Battle telemetry
  private timerValEl!: HTMLSpanElement;
  private damageValEl!: HTMLSpanElement;
  private comboCalloutEl!: HTMLDivElement;

  // Top-right toggles
  private pauseBtn!: HTMLButtonElement;
  private bloomBtn!: HTMLButtonElement;
  private audioBtn!: HTMLButtonElement;

  // Incantation callout
  private incantationBox!: HTMLDivElement;
  private incantationNameEl!: HTMLSpanElement;
  private incantationVerseEl!: HTMLSpanElement;
  private incantationHideAt = 0;

  // Player vitals
  private playerHpFill!: HTMLDivElement;
  private playerHpVal!: HTMLSpanElement;
  private playerMpFill!: HTMLDivElement;
  private playerMpVal!: HTMLSpanElement;
  private playerStaminaFill!: HTMLDivElement;
  private playerStaminaVal!: HTMLSpanElement;
  private flightPill!: HTMLSpanElement;
  private barrierPill!: HTMLSpanElement;

  // Hotbar & utility controls
  private spellSlots = new Map<
    SpellId,
    {
      btn: HTMLButtonElement;
      sweep: HTMLDivElement;
      cdLabel: HTMLSpanElement;
    }
  >();
  private flightBtn!: HTMLButtonElement;
  private lockOnBtn!: HTMLButtonElement;

  // Reticle & damage pool
  private reticleEl!: HTMLDivElement;
  private reticleLabelEl!: HTMLSpanElement;
  private damagePool: DamagePoolItem[] = [];

  // Modal elements
  private modalTitleEl!: HTMLHeadingElement;
  private modalSubtitleEl!: HTMLParagraphElement;
  private modalStat1Label!: HTMLSpanElement;
  private modalStat1Val!: HTMLSpanElement;
  private modalStat2Label!: HTMLSpanElement;
  private modalStat2Val!: HTMLSpanElement;
  private modalStat3Label!: HTMLSpanElement;
  private modalStat3Val!: HTMLSpanElement;
  private modalResumeBtn!: HTMLButtonElement;
  private modalNextStageBtn!: HTMLButtonElement;
  private modalRetryBtn!: HTMLButtonElement;
  private modalTitleBtn!: HTMLButtonElement;

  constructor(rootEl: HTMLElement, events: EventBus) {
    this.rootEl = rootEl;
    this.events = events;

    this.hudContainer = document.createElement('div');
    this.hudContainer.className = 'hud-root js';
    this.hudContainer.dataset.phase = 'title';

    this.titleOverlay = document.createElement('div');
    this.combatHud = document.createElement('div');
    this.modalBackdrop = document.createElement('div');

    this.buildTitleOverlay();
    this.buildCombatHud();
    this.buildModalOverlay();

    this.hudContainer.append(this.titleOverlay, this.combatHud, this.modalBackdrop);
    this.rootEl.appendChild(this.hudContainer);

    this.bindEvents();
    this.syncPhaseVisibility('title');
  }

  private buildTitleOverlay(): void {
    this.titleOverlay.className = 'title-overlay';
    this.titleOverlay.dataset.testid = 'title-overlay';

    const shell = document.createElement('section');
    shell.className = 'title-shell';
    shell.setAttribute('aria-label', 'Battle Setup');

    const header = document.createElement('header');
    header.className = 'title-header';

    const headingGroup = document.createElement('div');
    headingGroup.className = 'title-heading-group';

    const h1 = document.createElement('h1');
    h1.className = 'title-main';
    h1.textContent = 'Colossal Magic: Arcane Titan Slayer';

    const lede = document.createElement('p');
    lede.className = 'title-lede';
    lede.textContent =
      'Converge multi-ring arcane circles, soar on mana thrusters, and shatter towering titans.';

    headingGroup.append(h1, lede);

    const ctaGroup = document.createElement('div');
    ctaGroup.className = 'title-cta-group';

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'hud-btn hud-btn-primary';
    startBtn.dataset.testid = 'enter-battle-btn';
    startBtn.textContent = 'Enter Battle';
    startBtn.addEventListener('click', () => {
      this.events.emit('ui:startBattle', {
        stageId: this.selectedStageId,
        giantId: this.selectedGiantId,
      });
    });

    ctaGroup.appendChild(startBtn);
    header.append(headingGroup, ctaGroup);

    const columns = document.createElement('div');
    columns.className = 'selection-columns';

    // Stage selection column
    const stageSection = document.createElement('div');
    stageSection.className = 'selection-section';
    const stageHeading = document.createElement('p');
    stageHeading.className = 'section-label';
    stageHeading.textContent = 'Arena Stage';

    const stageList = document.createElement('div');
    stageList.className = 'selector-list';

    for (const stage of STAGE_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'selector-card';
      btn.dataset.testid = `stage-card-${stage.id}`;
      btn.dataset.stageId = stage.id;
      btn.setAttribute('aria-pressed', String(stage.id === this.selectedStageId));

      const sigil = getStageSigilSvg(stage.id);
      const copy = document.createElement('div');
      copy.className = 'selector-copy';

      const titleRow = document.createElement('div');
      titleRow.className = 'selector-title-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'selector-name';
      nameEl.textContent = stage.name;

      const metaEl = document.createElement('span');
      metaEl.className = 'selector-meta';
      metaEl.textContent = `${stage.arenaRadius}m arena`;

      titleRow.append(nameEl, metaEl);

      const descEl = document.createElement('p');
      descEl.className = 'selector-desc';
      descEl.textContent = stage.subtitle;

      copy.append(titleRow, descEl);
      btn.append(sigil, copy);

      btn.addEventListener('click', () => {
        this.selectedStageId = stage.id;
        this.selectedGiantId = stage.defaultGiantId;
        this.refreshSelectorStates();
      });

      this.stageButtons.set(stage.id, btn);
      stageList.appendChild(btn);
    }

    stageSection.append(stageHeading, stageList);

    // Giant selection column
    const giantSection = document.createElement('div');
    giantSection.className = 'selection-section';
    const giantHeading = document.createElement('p');
    giantHeading.className = 'section-label';
    giantHeading.textContent = 'Colossal Giant';

    const giantList = document.createElement('div');
    giantList.className = 'selector-list';

    for (const giant of GIANT_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'selector-card';
      btn.dataset.testid = `giant-card-${giant.id}`;
      btn.dataset.giantId = giant.id;
      btn.setAttribute('aria-pressed', String(giant.id === this.selectedGiantId));

      const sigil = getGiantSigilSvg(giant.id);
      const copy = document.createElement('div');
      copy.className = 'selector-copy';

      const titleRow = document.createElement('div');
      titleRow.className = 'selector-title-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'selector-name';
      nameEl.textContent = giant.name;

      const metaEl = document.createElement('span');
      metaEl.className = 'selector-meta';
      metaEl.textContent = `${giant.heightMeters}m / ${giant.maxHp} HP`;

      titleRow.append(nameEl, metaEl);

      const descEl = document.createElement('p');
      descEl.className = 'selector-desc';
      descEl.textContent = giant.title;

      copy.append(titleRow, descEl);
      btn.append(sigil, copy);

      btn.addEventListener('click', () => {
        this.selectedGiantId = giant.id;
        this.refreshSelectorStates();
      });

      this.giantButtons.set(giant.id, btn);
      giantList.appendChild(btn);
    }

    giantSection.append(giantHeading, giantList);
    columns.append(stageSection, giantSection);

    const footerStrip = document.createElement('div');
    footerStrip.className = 'title-footer-strip';
    footerStrip.innerHTML =
      '<span>Controls: WASD Move, Space Jump, F Flight, Shift Dash, V Barrier, 1-4 Spells, Tab Lock-On</span><span>Click arena to lock camera</span>';

    shell.append(header, columns, footerStrip);
    this.titleOverlay.appendChild(shell);
  }

  private buildCombatHud(): void {
    this.combatHud.className = 'combat-hud hud-hidden';
    this.combatHud.dataset.testid = 'combat-hud';

    // Lock-on Reticle Layer
    const reticleLayer = document.createElement('div');
    reticleLayer.className = 'reticle-layer';

    this.reticleEl = document.createElement('div');
    this.reticleEl.className = 'lockon-reticle';
    this.reticleEl.dataset.testid = 'lockon-reticle';
    this.reticleEl.dataset.visible = 'false';

    const reticleSvg = createSvgElement(
      '<circle cx="24" cy="24" r="18" stroke-dasharray="6 4" /><circle cx="24" cy="24" r="5" /><path d="M24 2v6M24 40v6M2 24h6M40 24h6" />',
      '0 0 48 48'
    );
    this.reticleLabelEl = document.createElement('span');
    this.reticleLabelEl.className = 'lockon-label';
    this.reticleLabelEl.textContent = 'Target';
    this.reticleEl.append(reticleSvg, this.reticleLabelEl);
    reticleLayer.appendChild(this.reticleEl);

    // Floating Damage Numbers Layer
    const damageLayer = document.createElement('div');
    damageLayer.className = 'damage-layer';
    damageLayer.dataset.testid = 'damage-layer';

    for (let i = 0; i < DAMAGE_POOL_SIZE; i++) {
      const el = document.createElement('div');
      el.className = 'damage-number';
      el.dataset.crit = 'false';
      damageLayer.appendChild(el);
      this.damagePool.push({
        el,
        active: false,
        startMs: 0,
        baseX: -200,
        baseY: -200,
      });
    }

    // Top-Left Battle Telemetry
    const statsPanel = document.createElement('div');
    statsPanel.className = 'battle-stats-panel';

    const timerRow = document.createElement('div');
    timerRow.className = 'battle-stat-line';
    const timerLbl = document.createElement('span');
    timerLbl.textContent = 'Time';
    this.timerValEl = document.createElement('span');
    this.timerValEl.className = 'battle-stat-num';
    this.timerValEl.textContent = '00:00';
    timerRow.append(timerLbl, this.timerValEl);

    const dmgRow = document.createElement('div');
    dmgRow.className = 'battle-stat-line';
    const dmgLbl = document.createElement('span');
    dmgLbl.textContent = 'Damage';
    this.damageValEl = document.createElement('span');
    this.damageValEl.className = 'battle-stat-num';
    this.damageValEl.textContent = '0';
    dmgRow.append(dmgLbl, this.damageValEl);

    this.comboCalloutEl = document.createElement('div');
    this.comboCalloutEl.className = 'combo-callout hud-hidden';
    this.comboCalloutEl.dataset.testid = 'combo-callout';

    statsPanel.append(timerRow, dmgRow, this.comboCalloutEl);

    // Top-Center Giant Telemetry
    const giantHud = document.createElement('section');
    giantHud.className = 'giant-hud';
    giantHud.dataset.testid = 'giant-hud';
    giantHud.setAttribute('aria-label', 'Giant Status');

    const giantHeader = document.createElement('div');
    giantHeader.className = 'giant-header-row';

    const giantIdentity = document.createElement('div');
    giantIdentity.className = 'giant-identity';
    this.giantNameEl = document.createElement('span');
    this.giantNameEl.className = 'giant-name';
    this.giantNameEl.dataset.testid = 'giant-name';
    this.giantTitleEl = document.createElement('span');
    this.giantTitleEl.className = 'giant-title';
    giantIdentity.append(this.giantNameEl, this.giantTitleEl);

    const giantBadges = document.createElement('div');
    giantBadges.className = 'giant-badges';

    this.giantAttackBadge = document.createElement('span');
    this.giantAttackBadge.className = 'status-badge status-badge-attack hud-hidden';

    this.giantEnragedBadge = document.createElement('span');
    this.giantEnragedBadge.className = 'status-badge status-badge-enraged hud-hidden';
    this.giantEnragedBadge.dataset.testid = 'giant-enraged-badge';
    this.giantEnragedBadge.textContent = 'Enraged';

    this.giantStaggeredBadge = document.createElement('span');
    this.giantStaggeredBadge.className = 'status-badge status-badge-staggered hud-hidden';
    this.giantStaggeredBadge.dataset.testid = 'giant-staggered-badge';
    this.giantStaggeredBadge.textContent = 'Staggered';

    giantBadges.append(this.giantAttackBadge, this.giantEnragedBadge, this.giantStaggeredBadge);
    giantHeader.append(giantIdentity, giantBadges);

    const giantHpRow = document.createElement('div');
    giantHpRow.className = 'bar-row';
    const giantHpTrack = document.createElement('div');
    giantHpTrack.className = 'bar-track';
    this.giantHpFill = document.createElement('div');
    this.giantHpFill.className = 'bar-fill bar-fill-giant-hp';
    this.giantHpFill.dataset.testid = 'giant-hp-fill';
    giantHpTrack.appendChild(this.giantHpFill);
    this.giantHpVal = document.createElement('span');
    this.giantHpVal.className = 'bar-value';
    this.giantHpVal.dataset.testid = 'giant-hp-value';
    giantHpRow.append(giantHpTrack, this.giantHpVal);

    const giantStaggerRow = document.createElement('div');
    giantStaggerRow.className = 'bar-row';
    const giantStaggerTrack = document.createElement('div');
    giantStaggerTrack.className = 'bar-track bar-track-sm';
    this.giantStaggerFill = document.createElement('div');
    this.giantStaggerFill.className = 'bar-fill bar-fill-stagger';
    this.giantStaggerFill.dataset.testid = 'giant-stagger-fill';
    giantStaggerTrack.appendChild(this.giantStaggerFill);
    this.giantStaggerVal = document.createElement('span');
    this.giantStaggerVal.className = 'bar-value';
    giantStaggerRow.append(giantStaggerTrack, this.giantStaggerVal);

    giantHud.append(giantHeader, giantHpRow, giantStaggerRow);

    // Top-Right Toggles
    const topControls = document.createElement('div');
    topControls.className = 'top-controls';

    this.bloomBtn = document.createElement('button');
    this.bloomBtn.type = 'button';
    this.bloomBtn.className = 'hud-pill-btn';
    this.bloomBtn.dataset.testid = 'toggle-bloom-btn';
    this.bloomBtn.setAttribute('aria-pressed', 'true');
    this.bloomBtn.append(
      createSvgElement('<circle cx="12" cy="12" r="4" /><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3" />', '0 0 24 24', 'hud-pill-icon'),
      this.createTextSpan('Bloom')
    );
    this.bloomBtn.addEventListener('click', () => {
      this.bloomEnabled = !this.bloomEnabled;
      this.bloomBtn.setAttribute('aria-pressed', String(this.bloomEnabled));
      this.events.emit('ui:toggleBloom', { enabled: this.bloomEnabled });
    });

    this.audioBtn = document.createElement('button');
    this.audioBtn.type = 'button';
    this.audioBtn.className = 'hud-pill-btn';
    this.audioBtn.dataset.testid = 'toggle-audio-btn';
    this.audioBtn.setAttribute('aria-pressed', 'true');
    this.audioBtn.append(
      createSvgElement('<path d="M11 5L6 9H3v6h3l5 4V5zM16 8.5a5 5 0 010 7" />', '0 0 24 24', 'hud-pill-icon'),
      this.createTextSpan('Audio')
    );
    this.audioBtn.addEventListener('click', () => {
      this.audioMuted = !this.audioMuted;
      this.audioBtn.setAttribute('aria-pressed', String(!this.audioMuted));
      this.events.emit('ui:toggleMute', { muted: this.audioMuted });
    });

    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'hud-pill-btn';
    this.pauseBtn.dataset.testid = 'toggle-pause-btn';
    this.pauseBtn.append(
      createSvgElement('<path d="M9 5v14M15 5v14" />', '0 0 24 24', 'hud-pill-icon'),
      this.createTextSpan('Pause')
    );
    this.pauseBtn.addEventListener('click', () => {
      const nextPhase: GamePhase = this.currentPhase === 'paused' ? 'playing' : 'paused';
      this.events.emit('ui:setPhase', { phase: nextPhase });
    });

    topControls.append(this.bloomBtn, this.audioBtn, this.pauseBtn);

    // Center-Top Spell Incantation Callout
    this.incantationBox = document.createElement('div');
    this.incantationBox.className = 'incantation-callout';
    this.incantationBox.dataset.testid = 'incantation-callout';
    this.incantationBox.dataset.active = 'false';

    this.incantationNameEl = document.createElement('span');
    this.incantationNameEl.className = 'incantation-spell-name';
    this.incantationVerseEl = document.createElement('span');
    this.incantationVerseEl.className = 'incantation-verse';
    this.incantationBox.append(this.incantationNameEl, this.incantationVerseEl);

    // Bottom-Left Player Vitals
    const playerHud = document.createElement('section');
    playerHud.className = 'player-hud';
    playerHud.dataset.testid = 'player-hud';
    playerHud.setAttribute('aria-label', 'Player Status');

    const playerStatusRow = document.createElement('div');
    playerStatusRow.className = 'player-status-row';
    const playerLabel = document.createElement('span');
    playerLabel.className = 'player-label';
    playerLabel.textContent = 'Arcane Battlemage';

    const playerPills = document.createElement('div');
    playerPills.className = 'player-pills';
    this.flightPill = document.createElement('span');
    this.flightPill.className = 'state-pill';
    this.flightPill.dataset.active = 'false';
    this.flightPill.textContent = 'Flight';

    this.barrierPill = document.createElement('span');
    this.barrierPill.className = 'state-pill';
    this.barrierPill.dataset.active = 'false';
    this.barrierPill.textContent = 'Barrier';

    playerPills.append(this.flightPill, this.barrierPill);
    playerStatusRow.append(playerLabel, playerPills);

    const hpBar = this.createVitalRow('HP', 'bar-fill-player-hp', 'player-hp-fill', 'player-hp-value');
    this.playerHpFill = hpBar.fill;
    this.playerHpVal = hpBar.value;

    const mpBar = this.createVitalRow('MP', 'bar-fill-mp', 'player-mp-fill', 'player-mp-value');
    this.playerMpFill = mpBar.fill;
    this.playerMpVal = mpBar.value;

    const stamBar = this.createVitalRow('STM', 'bar-fill-stamina', 'player-stamina-fill', 'player-stamina-value');
    this.playerStaminaFill = stamBar.fill;
    this.playerStaminaVal = stamBar.value;

    const hintStrip = document.createElement('div');
    hintStrip.className = 'control-hint-strip';
    const hints: Array<[string, string]> = [
      ['WASD', 'Move'],
      ['Space', 'Jump'],
      ['Shift', 'Dash'],
      ['V', 'Barrier'],
    ];
    for (const [key, label] of hints) {
      const item = document.createElement('span');
      item.className = 'hint-item';
      const kbd = document.createElement('kbd');
      kbd.className = 'hint-kbd';
      kbd.textContent = key;
      const txt = document.createElement('span');
      txt.textContent = label;
      item.append(kbd, txt);
      hintStrip.appendChild(item);
    }

    playerHud.append(playerStatusRow, hpBar.row, mpBar.row, stamBar.row, hintStrip);

    // Bottom-Center Spell Hotbar
    const hotbarDock = document.createElement('div');
    hotbarDock.className = 'hotbar-dock';
    hotbarDock.dataset.testid = 'spell-hotbar';

    for (const spell of SPELL_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'spell-slot';
      btn.dataset.testid = `spell-btn-${spell.id}`;
      btn.dataset.spellId = spell.id;
      btn.dataset.oom = 'false';
      btn.dataset.cooldown = 'false';

      const sweep = document.createElement('div');
      sweep.className = 'spell-cd-sweep';

      const topRow = document.createElement('div');
      topRow.className = 'spell-slot-top';
      const keyEl = document.createElement('span');
      keyEl.className = 'spell-key';
      keyEl.textContent = `[${spell.hotkey}]`;
      const mpEl = document.createElement('span');
      mpEl.className = 'spell-mp';
      mpEl.textContent = `${spell.manaCost} MP`;
      topRow.append(keyEl, mpEl);

      const iconRow = document.createElement('div');
      iconRow.className = 'spell-icon-row';
      const sigil = getSpellSigilSvg(spell.id);
      const nameEl = document.createElement('span');
      nameEl.className = 'spell-name';
      nameEl.textContent = spell.name;
      iconRow.append(sigil, nameEl);

      const cdLabel = document.createElement('span');
      cdLabel.className = 'spell-cd-label';
      cdLabel.textContent = 'Ready';

      btn.append(sweep, topRow, iconRow, cdLabel);
      btn.addEventListener('click', () => {
        this.events.emit('ui:castSpell', { spellId: spell.id });
      });

      this.spellSlots.set(spell.id, { btn, sweep, cdLabel });
      hotbarDock.appendChild(btn);
    }

    // Utility buttons alongside hotbar (Flight & Lock-On)
    const utilityStack = document.createElement('div');
    utilityStack.className = 'utility-stack';

    this.flightBtn = document.createElement('button');
    this.flightBtn.type = 'button';
    this.flightBtn.className = 'hud-pill-btn utility-btn';
    this.flightBtn.dataset.testid = 'toggle-flight-btn';
    this.flightBtn.setAttribute('aria-pressed', 'false');
    this.flightBtn.append(
      createSvgElement('<path d="M12 4l4 8H8l4-8zM5 17h14" />', '0 0 24 24', 'hud-pill-icon'),
      this.createTextSpan('Flight (F)')
    );
    this.flightBtn.addEventListener('click', () => {
      this.events.emit('ui:toggleFlight');
    });

    this.lockOnBtn = document.createElement('button');
    this.lockOnBtn.type = 'button';
    this.lockOnBtn.className = 'hud-pill-btn utility-btn';
    this.lockOnBtn.dataset.testid = 'toggle-lockon-btn';
    this.lockOnBtn.setAttribute('aria-pressed', 'true');
    this.lockOnBtn.append(
      createSvgElement('<circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" />', '0 0 24 24', 'hud-pill-icon'),
      this.createTextSpan('Lock-On (Tab)')
    );
    this.lockOnBtn.addEventListener('click', () => {
      this.events.emit('ui:toggleLockOn');
    });

    utilityStack.append(this.flightBtn, this.lockOnBtn);
    hotbarDock.appendChild(utilityStack);

    this.combatHud.append(
      reticleLayer,
      damageLayer,
      statsPanel,
      giantHud,
      topControls,
      this.incantationBox,
      playerHud,
      hotbarDock
    );
  }

  private buildModalOverlay(): void {
    this.modalBackdrop.className = 'modal-backdrop hud-hidden';
    this.modalBackdrop.dataset.testid = 'phase-modal';

    const panel = document.createElement('section');
    panel.className = 'modal-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');

    this.modalTitleEl = document.createElement('h2');
    this.modalTitleEl.className = 'modal-title';
    this.modalTitleEl.dataset.testid = 'modal-title';

    this.modalSubtitleEl = document.createElement('p');
    this.modalSubtitleEl.className = 'modal-subtitle';

    const statsGrid = document.createElement('div');
    statsGrid.className = 'modal-stats';

    const s1 = this.createModalStat();
    this.modalStat1Label = s1.label;
    this.modalStat1Val = s1.value;

    const s2 = this.createModalStat();
    this.modalStat2Label = s2.label;
    this.modalStat2Val = s2.value;

    const s3 = this.createModalStat();
    this.modalStat3Label = s3.label;
    this.modalStat3Val = s3.value;

    statsGrid.append(s1.item, s2.item, s3.item);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    this.modalResumeBtn = document.createElement('button');
    this.modalResumeBtn.type = 'button';
    this.modalResumeBtn.className = 'hud-btn hud-btn-primary';
    this.modalResumeBtn.dataset.testid = 'modal-resume-btn';
    this.modalResumeBtn.textContent = 'Resume';
    this.modalResumeBtn.addEventListener('click', () => {
      this.events.emit('ui:setPhase', { phase: 'playing' });
    });

    this.modalNextStageBtn = document.createElement('button');
    this.modalNextStageBtn.type = 'button';
    this.modalNextStageBtn.className = 'hud-btn hud-btn-primary';
    this.modalNextStageBtn.dataset.testid = 'modal-next-stage-btn';
    this.modalNextStageBtn.textContent = 'Next Stage';
    this.modalNextStageBtn.addEventListener('click', () => {
      const idx = STAGE_LIST.findIndex((s) => s.id === this.selectedStageId);
      const nextStage = STAGE_LIST[(idx + 1) % STAGE_LIST.length];
      this.selectedStageId = nextStage.id;
      this.selectedGiantId = nextStage.defaultGiantId;
      this.refreshSelectorStates();
      this.events.emit('ui:startBattle', {
        stageId: this.selectedStageId,
        giantId: this.selectedGiantId,
      });
    });

    this.modalRetryBtn = document.createElement('button');
    this.modalRetryBtn.type = 'button';
    this.modalRetryBtn.className = 'hud-btn';
    this.modalRetryBtn.dataset.testid = 'modal-retry-btn';
    this.modalRetryBtn.textContent = 'Retry';
    this.modalRetryBtn.addEventListener('click', () => {
      this.events.emit('ui:startBattle', {
        stageId: this.selectedStageId,
        giantId: this.selectedGiantId,
      });
    });

    this.modalTitleBtn = document.createElement('button');
    this.modalTitleBtn.type = 'button';
    this.modalTitleBtn.className = 'hud-btn';
    this.modalTitleBtn.dataset.testid = 'modal-title-btn';
    this.modalTitleBtn.textContent = 'Return to Title';
    this.modalTitleBtn.addEventListener('click', () => {
      this.events.emit('ui:setPhase', { phase: 'title' });
    });

    actions.append(
      this.modalResumeBtn,
      this.modalNextStageBtn,
      this.modalRetryBtn,
      this.modalTitleBtn
    );

    panel.append(this.modalTitleEl, this.modalSubtitleEl, statsGrid, actions);
    this.modalBackdrop.appendChild(panel);
  }

  private createVitalRow(
    tagText: string,
    fillClass: string,
    fillTestId: string,
    valTestId: string
  ): { row: HTMLDivElement; fill: HTMLDivElement; value: HTMLSpanElement } {
    const row = document.createElement('div');
    row.className = 'bar-row';
    const tag = document.createElement('span');
    tag.className = 'bar-tag';
    tag.textContent = tagText;

    const track = document.createElement('div');
    track.className = 'bar-track bar-track-sm';
    const fill = document.createElement('div');
    fill.className = `bar-fill ${fillClass}`;
    fill.dataset.testid = fillTestId;
    track.appendChild(fill);

    const value = document.createElement('span');
    value.className = 'bar-value';
    value.dataset.testid = valTestId;
    value.textContent = '0 / 0';

    row.append(tag, track, value);
    return { row, fill, value };
  }

  private createModalStat(): {
    item: HTMLDivElement;
    label: HTMLSpanElement;
    value: HTMLSpanElement;
  } {
    const item = document.createElement('div');
    item.className = 'modal-stat-item';
    const label = document.createElement('span');
    label.className = 'modal-stat-label';
    const value = document.createElement('span');
    value.className = 'modal-stat-val';
    item.append(label, value);
    return { item, label, value };
  }

  private createTextSpan(text: string): HTMLSpanElement {
    const span = document.createElement('span');
    span.textContent = text;
    return span;
  }

  private bindEvents(): void {
    this.unsubscribers.push(
      this.events.on('spell:cast', ({ name, incantation }) => {
        this.incantationNameEl.textContent = name;
        this.incantationVerseEl.textContent = incantation;
        this.incantationBox.dataset.active = 'true';
        this.incantationHideAt = performance.now() + INCANTATION_LIFETIME_MS;
      })
    );

    this.unsubscribers.push(
      this.events.on('combat:damage', (ev: DamageEvent) => {
        this.spawnDamageNumber(ev);
      })
    );
  }

  private spawnDamageNumber(ev: DamageEvent): void {
    const now = performance.now();
    let slot = this.damagePool.find((d) => !d.active);
    if (!slot) {
      slot = this.damagePool[0];
    }

    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const h = typeof window !== 'undefined' ? window.innerHeight : 800;
    const jitterX = ((ev.id % 5) - 2) * 14;
    const px = Math.round(clamp01(ev.screenX) * w) + jitterX;
    const py = Math.round(clamp01(ev.screenY) * h);

    slot.active = true;
    slot.startMs = now;
    slot.baseX = px;
    slot.baseY = py;
    slot.el.dataset.crit = String(ev.isCrit);
    slot.el.textContent = ev.isCrit
      ? `${Math.round(ev.amount)}!`
      : `${Math.round(ev.amount)}`;
    slot.el.style.transform = `translate3d(${px}px, ${py}px, 0)`;
    slot.el.style.opacity = '1';
  }

  private updateDamagePool(nowMs: number): void {
    for (const item of this.damagePool) {
      if (!item.active) continue;
      const elapsed = nowMs - item.startMs;
      if (elapsed >= DAMAGE_LIFETIME_MS) {
        item.active = false;
        item.el.style.opacity = '0';
        item.el.style.transform = 'translate3d(-200px, -200px, 0)';
        continue;
      }
      const t = elapsed / DAMAGE_LIFETIME_MS;
      const liftY = Math.round(t * 48);
      const opacity = t < 0.65 ? 1 : Math.max(0, 1 - (t - 0.65) / 0.35);
      item.el.style.transform = `translate3d(${item.baseX}px, ${item.baseY - liftY}px, 0)`;
      item.el.style.opacity = opacity.toFixed(3);
    }
  }

  private refreshSelectorStates(): void {
    for (const [id, btn] of this.stageButtons) {
      btn.setAttribute('aria-pressed', String(id === this.selectedStageId));
    }
    for (const [id, btn] of this.giantButtons) {
      btn.setAttribute('aria-pressed', String(id === this.selectedGiantId));
    }
  }

  private syncPhaseVisibility(phase: GamePhase): void {
    this.currentPhase = phase;
    this.hudContainer.dataset.phase = phase;

    const isTitle = phase === 'title';
    const isCombat = phase !== 'title';
    const isModal = phase === 'paused' || phase === 'victory' || phase === 'defeat';

    this.titleOverlay.classList.toggle('hud-hidden', !isTitle);
    this.combatHud.classList.toggle('hud-hidden', !isCombat);
    this.modalBackdrop.classList.toggle('hud-hidden', !isModal);
  }

  update(snapshot: GameTelemetrySnapshot): void {
    this.bloomEnabled = snapshot.vfx.bloomEnabled;

    const phaseChanged = snapshot.phase !== this.currentPhase;
    if (snapshot.phase !== 'title' || phaseChanged) {
      this.selectedStageId = snapshot.stageId;
      this.selectedGiantId = snapshot.giantId;
    }

    if (phaseChanged) {
      this.syncPhaseVisibility(snapshot.phase);
      if (snapshot.phase === 'title') {
        this.refreshSelectorStates();
      }
    }

    const nowMs = performance.now();
    this.updateDamagePool(nowMs);

    if (this.incantationHideAt > 0 && nowMs >= this.incantationHideAt) {
      this.incantationHideAt = 0;
      this.incantationBox.dataset.active = 'false';
    }

    if (snapshot.phase === 'title') {
      return;
    }

    // Battle Telemetry
    this.timerValEl.textContent = formatTime(snapshot.elapsedSeconds);
    this.damageValEl.textContent = Math.round(snapshot.totalDamageDealt).toLocaleString();
    if (snapshot.comboCount > 1) {
      this.comboCalloutEl.classList.remove('hud-hidden');
      this.comboCalloutEl.textContent = `${snapshot.comboCount} Hit Combo`;
    } else {
      this.comboCalloutEl.classList.add('hud-hidden');
    }

    // Top-right button sync
    this.bloomBtn.setAttribute('aria-pressed', String(snapshot.vfx.bloomEnabled));
    this.pauseBtn.setAttribute('aria-pressed', String(snapshot.phase === 'paused'));

    // Giant HUD
    if (snapshot.giant) {
      const g = snapshot.giant;
      this.giantNameEl.textContent = g.name;
      this.giantTitleEl.textContent = g.title;

      const hpRatio = clamp01(g.maxHp > 0 ? g.hp / g.maxHp : 0);
      this.giantHpFill.style.setProperty('--fill', hpRatio.toFixed(4));
      this.giantHpFill.dataset.enraged = String(g.isEnraged);
      this.giantHpVal.textContent = `${Math.max(0, Math.ceil(g.hp))} / ${g.maxHp}`;

      const staggerRatio = clamp01(g.maxStagger > 0 ? g.stagger / g.maxStagger : 0);
      this.giantStaggerFill.style.setProperty('--fill', staggerRatio.toFixed(4));
      this.giantStaggerVal.textContent = `${Math.ceil(g.stagger)} / ${g.maxStagger}`;

      this.giantEnragedBadge.classList.toggle('hud-hidden', !g.isEnraged);
      this.giantStaggeredBadge.classList.toggle('hud-hidden', !g.isStaggered);
      if (g.currentAttack) {
        this.giantAttackBadge.textContent = g.currentAttack;
        this.giantAttackBadge.classList.remove('hud-hidden');
      } else {
        this.giantAttackBadge.classList.add('hud-hidden');
      }

      // Lock-on reticle projection
      const targetWp =
        g.weakPoints.find((wp) => wp.id === snapshot.lockedWeakPointId) ??
        g.weakPoints.find((wp) => wp.visible) ??
        null;

      if (snapshot.lockedOn && targetWp && targetWp.visible) {
        const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const h = typeof window !== 'undefined' ? window.innerHeight : 800;
        const x = Math.round(clamp01(targetWp.screenX) * w);
        const y = Math.round(clamp01(targetWp.screenY) * h);
        this.reticleEl.dataset.visible = 'true';
        this.reticleEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        this.reticleLabelEl.textContent = targetWp.label;
      } else {
        this.reticleEl.dataset.visible = 'false';
      }
    } else {
      this.reticleEl.dataset.visible = 'false';
    }

    // Player vitals
    const p = snapshot.player;
    this.playerHpFill.style.setProperty(
      '--fill',
      clamp01(p.maxHp > 0 ? p.hp / p.maxHp : 0).toFixed(4)
    );
    this.playerHpVal.textContent = `${Math.max(0, Math.ceil(p.hp))} / ${p.maxHp}`;

    this.playerMpFill.style.setProperty(
      '--fill',
      clamp01(p.maxMp > 0 ? p.mp / p.maxMp : 0).toFixed(4)
    );
    this.playerMpVal.textContent = `${Math.floor(p.mp)} / ${p.maxMp}`;

    this.playerStaminaFill.style.setProperty(
      '--fill',
      clamp01(p.maxStamina > 0 ? p.stamina / p.maxStamina : 0).toFixed(4)
    );
    this.playerStaminaVal.textContent = `${Math.floor(p.stamina)} / ${p.maxStamina}`;

    this.flightPill.dataset.active = String(p.isFlying);
    this.barrierPill.dataset.active = String(p.isBlocking);
    this.flightBtn.setAttribute('aria-pressed', String(p.isFlying));
    this.lockOnBtn.setAttribute('aria-pressed', String(snapshot.lockedOn));

    // Spell Hotbar
    for (const [spellId, slot] of this.spellSlots) {
      const cfg = SPELLS[spellId];
      const rem = Math.max(0, p.cooldowns[spellId] ?? 0);
      const oom = p.mp < cfg.manaCost;
      const onCd = rem > 0.01;
      const cdRatio = cfg.cooldown > 0 ? clamp01(rem / cfg.cooldown) : 0;

      slot.btn.dataset.oom = String(oom);
      slot.btn.dataset.cooldown = String(onCd);
      slot.sweep.style.setProperty('--cd-ratio', cdRatio.toFixed(4));
      if (onCd) {
        slot.cdLabel.textContent = `${rem.toFixed(1)}s`;
      } else if (oom) {
        slot.cdLabel.textContent = 'Low MP';
      } else {
        slot.cdLabel.textContent = 'Ready';
      }
    }

    // Modal state
    if (snapshot.phase === 'paused') {
      this.modalTitleEl.textContent = 'Battle Paused';
      this.modalSubtitleEl.textContent = `${STAGES[snapshot.stageId].name}`;
      this.modalStat1Label.textContent = 'Elapsed';
      this.modalStat1Val.textContent = formatTime(snapshot.elapsedSeconds);
      this.modalStat2Label.textContent = 'Damage';
      this.modalStat2Val.textContent = Math.round(snapshot.totalDamageDealt).toLocaleString();
      this.modalStat3Label.textContent = 'Spells Cast';
      this.modalStat3Val.textContent = String(snapshot.spellsCastCount);

      this.modalResumeBtn.classList.remove('hud-hidden');
      this.modalNextStageBtn.classList.add('hud-hidden');
      this.modalRetryBtn.classList.remove('hud-hidden');
      this.modalTitleBtn.classList.remove('hud-hidden');
    } else if (snapshot.phase === 'victory') {
      this.modalTitleEl.textContent = 'Titan Vanquished';
      this.modalSubtitleEl.textContent = `${snapshot.giant?.name ?? 'Colossus'} shattered in ${STAGES[snapshot.stageId].name}`;
      this.modalStat1Label.textContent = 'Clear Time';
      this.modalStat1Val.textContent = formatTime(snapshot.elapsedSeconds);
      this.modalStat2Label.textContent = 'Total Damage';
      this.modalStat2Val.textContent = Math.round(snapshot.totalDamageDealt).toLocaleString();
      this.modalStat3Label.textContent = 'Spells Cast';
      this.modalStat3Val.textContent = String(snapshot.spellsCastCount);

      this.modalResumeBtn.classList.add('hud-hidden');
      this.modalNextStageBtn.classList.remove('hud-hidden');
      this.modalRetryBtn.classList.remove('hud-hidden');
      this.modalTitleBtn.classList.remove('hud-hidden');
    } else if (snapshot.phase === 'defeat') {
      this.modalTitleEl.textContent = 'Mage Fallen';
      this.modalSubtitleEl.textContent = `${snapshot.giant?.name ?? 'Colossus'} endures`;
      this.modalStat1Label.textContent = 'Survived';
      this.modalStat1Val.textContent = formatTime(snapshot.elapsedSeconds);
      this.modalStat2Label.textContent = 'Total Damage';
      this.modalStat2Val.textContent = Math.round(snapshot.totalDamageDealt).toLocaleString();
      this.modalStat3Label.textContent = 'Giant HP Left';
      this.modalStat3Val.textContent = snapshot.giant
        ? `${Math.max(0, Math.ceil(snapshot.giant.hp))}`
        : '0';

      this.modalResumeBtn.classList.add('hud-hidden');
      this.modalNextStageBtn.classList.add('hud-hidden');
      this.modalRetryBtn.classList.remove('hud-hidden');
      this.modalTitleBtn.classList.remove('hud-hidden');
    }
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.hudContainer.remove();
  }
}
