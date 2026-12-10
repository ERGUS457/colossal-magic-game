import * as THREE from 'three';
import type { EventBus } from '../core/EventBus';
import { SPELLS } from '../data/spells';
import type { GiantEntity } from '../entities/GiantEntity';
import type {
  ActiveBeamProbe,
  ActiveProjectileHitProbe,
  SpellId,
  VFXStats,
} from '../types/game';
import { MagicCircleFactory, type MagicCircleVariant } from './MagicCircleFactory';

const MAX_PARTICLES = 450;

interface MagicCircleEntry {
  group: THREE.Group;
  age: number;
  maxAge: number;
  baseScale: number;
}

interface ProjectileEntry {
  probe: ActiveProjectileHitProbe;
  mesh: THREE.Group;
  velocity: THREE.Vector3;
  age: number;
  maxAge: number;
  distanceTraveled: number;
  maxRange: number;
  light: THREE.PointLight | null;
  coronaMesh: THREE.Mesh | null;
  trailTimer: number;
  impactTriggered: boolean;
}

interface PlasmaChargeEntry {
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  age: number;
  duration: number;
  orbMesh: THREE.Mesh;
  circleA: THREE.Group;
  circleB: THREE.Group;
  light: THREE.PointLight;
}

interface BeamEntry {
  probe: ActiveBeamProbe;
  group: THREE.Group;
  coreMesh: THREE.Mesh;
  haloMesh: THREE.Mesh;
  helixA: THREE.Mesh;
  helixB: THREE.Mesh;
  circles: THREE.Group[];
  light: THREE.PointLight;
  age: number;
  duration: number;
  tickTimer: number;
  tickInterval: number;
  sparkTimer: number;
  currentHitLength: number;
}

interface StarfallSalvoEntry {
  centerPos: THREE.Vector3;
  circles: THREE.Group[];
  strikeOffsets: THREE.Vector3[];
  nextIndex: number;
  timer: number;
  interval: number;
  age: number;
  maxAge: number;
}

interface TransientEffect {
  group: THREE.Group;
  age: number;
  maxAge: number;
  onUpdate: (dt: number, progress: number) => void;
  light?: THREE.PointLight;
  baseLightIntensity?: number;
}

interface ParticleEntry {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  gravity: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
}

export class SpellVFXManager {
  private readonly scene: THREE.Scene;
  private readonly events: EventBus;
  private readonly circleFactory = new MagicCircleFactory();
  private readonly vfxRoot = new THREE.Group();

  private readonly magicCircles: MagicCircleEntry[] = [];
  private readonly projectiles: ProjectileEntry[] = [];
  private readonly plasmaCharges: PlasmaChargeEntry[] = [];
  private readonly beams: BeamEntry[] = [];
  private readonly starfalls: StarfallSalvoEntry[] = [];
  private readonly transientEffects: TransientEffect[] = [];
  private readonly particles: ParticleEntry[] = [];

  private nextProbeId = 1;

  // Shared reusable geometries
  private readonly sphereGeo = new THREE.SphereGeometry(1, 12, 10);
  private readonly particleGeo = new THREE.OctahedronGeometry(0.22, 0);
  private readonly lanceConeGeo = new THREE.ConeGeometry(0.26, 2.8, 10);
  private readonly lanceCoreGeo = new THREE.CylinderGeometry(0.08, 0.14, 3.2, 8);
  private readonly machRingGeo = new THREE.TorusGeometry(0.45, 0.045, 8, 24);
  private readonly shockTorusGeo = new THREE.TorusGeometry(1, 0.065, 10, 36);
  private readonly groundRingGeo = new THREE.RingGeometry(0.65, 1.0, 36);
  private readonly beamCylinderGeo = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);
  private readonly coronaGeo = new THREE.IcosahedronGeometry(1.3, 1);
  private readonly afterimageBodyGeo = new THREE.ConeGeometry(0.42, 1.45, 8);
  private readonly afterimageHeadGeo = new THREE.SphereGeometry(0.2, 8, 8);

  constructor(scene: THREE.Scene, events: EventBus) {
    this.scene = scene;
    this.events = events;
    this.vfxRoot.name = 'spell_vfx_root';
    this.scene.add(this.vfxRoot);
  }

  spawnSpell(
    spellId: SpellId,
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    targetPos: THREE.Vector3 | null
  ): void {
    const dir = direction.clone().normalize();
    if (dir.lengthSq() < 0.0001) {
      dir.set(0, 0, -1);
    }

    switch (spellId) {
      case 'jet_lance':
        this.spawnJetLance(origin, dir);
        break;
      case 'plasma_ball':
        this.spawnPlasmaCharge(origin, dir);
        break;
      case 'disintegration_beam':
        this.spawnDisintegrationBeam(origin, dir);
        break;
      case 'astral_starfall':
        this.spawnAstralStarfall(origin, dir, targetPos);
        break;
    }
  }

  spawnImpactBurst(
    position: THREE.Vector3,
    kind: 'lance' | 'plasma' | 'beam' | 'starfall' | 'crit' | 'parry'
  ): void {
    if (kind === 'plasma') {
      this.spawnThermobaricDetonation(position);
      return;
    }

    const group = new THREE.Group();
    group.position.copy(position);
    this.vfxRoot.add(group);

    const color =
      kind === 'crit'
        ? 0xffe46b
        : kind === 'parry'
          ? 0xffd56e
          : kind === 'starfall'
            ? 0x6ce8ff
            : 0x3ae8ff;

    const ringMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const ring = new THREE.Mesh(this.shockTorusGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    group.add(ring);

    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const flash = new THREE.Mesh(this.sphereGeo, flashMat);
    group.add(flash);

    const maxScale = kind === 'crit' || kind === 'parry' ? 6.5 : kind === 'starfall' ? 7.0 : 3.2;
    const maxAge = kind === 'crit' || kind === 'parry' ? 0.45 : 0.34;

    let extraRing: THREE.Mesh | null = null;
    if (kind === 'crit' || kind === 'parry') {
      const mat2 = ringMat.clone();
      mat2.color.setHex(0x64f0ff);
      extraRing = new THREE.Mesh(this.shockTorusGeo, mat2);
      extraRing.rotation.set(0.6, 0.5, 0);
      group.add(extraRing);
    }

    this.transientEffects.push({
      group,
      age: 0,
      maxAge,
      onUpdate: (_dt, p) => {
        const s = 0.6 + p * maxScale;
        ring.scale.setScalar(s);
        ringMat.opacity = (1 - p) * 0.92;
        if (extraRing) {
          extraRing.scale.setScalar(s * 0.85);
          (extraRing.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.85;
        }
        flash.scale.setScalar(0.5 + (1 - p) * (maxScale * 0.32));
        flashMat.opacity = Math.max(0, 1 - p * 1.4);
      },
    });

    const sparkCount = kind === 'beam' ? 6 : kind === 'crit' || kind === 'parry' ? 18 : 12;
    const sparkSpeed = kind === 'crit' || kind === 'parry' ? 18 : 13;
    for (let i = 0; i < sparkCount; i++) {
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        Math.random() * 1.4 - 0.2,
        (Math.random() - 0.5) * 2
      )
        .normalize()
        .multiplyScalar(sparkSpeed * (0.55 + Math.random() * 0.65));
      this.spawnParticle(position, vel, color, 0.35 + Math.random() * 0.22, 1.1, 0.1, 10);
    }
  }

  spawnDashAfterimage(position: THREE.Vector3, yaw: number): void {
    const group = new THREE.Group();
    group.position.copy(position);
    group.rotation.y = yaw;
    this.vfxRoot.add(group);

    const ghostMat = new THREE.MeshBasicMaterial({
      color: 0x3ef0ff,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    const body = new THREE.Mesh(this.afterimageBodyGeo, ghostMat);
    body.position.y = 0.78;
    const head = new THREE.Mesh(this.afterimageHeadGeo, ghostMat);
    head.position.y = 1.62;

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x8ef7ff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const stepRing = new THREE.Mesh(this.shockTorusGeo, ringMat);
    stepRing.rotation.x = Math.PI / 2;
    stepRing.position.y = 0.12;
    stepRing.scale.setScalar(0.7);

    group.add(body, head, stepRing);

    this.transientEffects.push({
      group,
      age: 0,
      maxAge: 0.42,
      onUpdate: (_dt, p) => {
        ghostMat.opacity = 0.65 * (1 - p);
        ringMat.opacity = 0.85 * (1 - p);
        stepRing.scale.setScalar(0.7 + p * 2.1);
      },
    });
  }

  update(
    dt: number,
    playerOrigin: THREE.Vector3,
    aimDir: THREE.Vector3,
    giant: GiantEntity | null
  ): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    if (safeDt <= 0) return;

    const normAim = aimDir.clone().normalize();

    // 1. Update magic circle assemblies (spin + scale-in pop + fade)
    for (let i = this.magicCircles.length - 1; i >= 0; i--) {
      const entry = this.magicCircles[i];
      entry.age += safeDt;
      const popDur = (entry.group.userData.popDuration as number) || 0.16;
      const popT = Math.min(1, entry.age / popDur);
      const popEase = 1 + Math.sin(popT * Math.PI) * 0.12 * (1 - popT);
      const s = entry.baseScale * (0.1 + 0.9 * popT) * popEase;
      entry.group.scale.setScalar(s);

      for (const child of entry.group.children) {
        const spin = (child.userData.spinSpeed as number) || 0;
        child.rotation.z += spin * safeDt;
      }

      if (entry.age >= entry.maxAge) {
        this.vfxRoot.remove(entry.group);
        this.magicCircles.splice(i, 1);
      }
    }

    // 2. Update Plasma Ball windup charges
    for (let i = this.plasmaCharges.length - 1; i >= 0; i--) {
      const ch = this.plasmaCharges[i];
      ch.age += safeDt;
      ch.origin.copy(playerOrigin);
      ch.direction.copy(normAim);

      const p = Math.min(1, ch.age / ch.duration);
      ch.orbMesh.position.copy(ch.origin).addScaledVector(ch.direction, 1.4);
      ch.orbMesh.scale.setScalar(0.25 + p * 0.9);
      ch.light.position.copy(ch.orbMesh.position);
      ch.light.intensity = 2.0 + p * 5.0;

      ch.circleA.position.copy(ch.origin).addScaledVector(ch.direction, 0.8);
      ch.circleA.lookAt(ch.circleA.position.clone().add(ch.direction));
      ch.circleB.position.copy(ch.origin).addScaledVector(ch.direction, 1.5);
      ch.circleB.lookAt(ch.circleB.position.clone().add(ch.direction));

      if (ch.age >= ch.duration) {
        this.vfxRoot.remove(ch.orbMesh);
        (ch.orbMesh.material as THREE.Material).dispose();
        this.vfxRoot.remove(ch.light);
        this.launchPlasmaProjectile(ch.orbMesh.position, ch.direction);
        this.plasmaCharges.splice(i, 1);
      }
    }

    // 3. Update active projectiles
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const proj = this.projectiles[i];
      proj.age += safeDt;

      if (!proj.probe.alive || proj.age >= proj.maxAge || proj.distanceTraveled >= proj.maxRange) {
        this.removeProjectileAt(i);
        continue;
      }

      proj.probe.prevPosition.copy(proj.probe.position);
      const step = proj.velocity.clone().multiplyScalar(safeDt);
      proj.probe.position.add(step);
      proj.distanceTraveled += step.length();
      proj.mesh.position.copy(proj.probe.position);

      // Ground collision check (y <= 0.15)
      if (proj.probe.position.y <= 0.15) {
        proj.probe.position.y = 0.15;
        if (!proj.impactTriggered) {
          proj.impactTriggered = true;
          this.spawnImpactBurst(
            proj.probe.position,
            proj.probe.spellId === 'plasma_ball'
              ? 'plasma'
              : proj.probe.spellId === 'astral_starfall'
                ? 'starfall'
                : 'lance'
          );
        }
        proj.probe.alive = false;
        this.removeProjectileAt(i);
        continue;
      }

      if (proj.coronaMesh) {
        proj.coronaMesh.rotation.x += safeDt * 6.5;
        proj.coronaMesh.rotation.y += safeDt * 8.2;
        const flicker = 0.92 + Math.sin(proj.age * 45) * 0.14;
        proj.coronaMesh.scale.setScalar(flicker);
      }
      if (proj.light) {
        proj.light.intensity = 4.5 + Math.sin(proj.age * 38) * 1.2;
      }

      proj.trailTimer += safeDt;
      if (proj.trailTimer >= 0.025) {
        proj.trailTimer = 0;
        const trailColor =
          proj.probe.spellId === 'astral_starfall'
            ? 0xffe07d
            : proj.probe.spellId === 'plasma_ball'
              ? 0x56b9ff
              : 0x45f2ff;
        this.spawnParticle(
          proj.probe.position,
          new THREE.Vector3(
            (Math.random() - 0.5) * 2.5,
            (Math.random() - 0.5) * 2.5,
            (Math.random() - 0.5) * 2.5
          ),
          trailColor,
          0.22,
          0.9,
          0.08,
          0
        );
      }
    }

    // 4. Update Disintegration Beams
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const beam = this.beams[i];
      beam.age += safeDt;
      beam.tickTimer += safeDt;
      if (beam.tickTimer >= beam.tickInterval) {
        beam.tickTimer -= beam.tickInterval;
        beam.probe.tickReady = true;
      }

      beam.probe.origin.copy(playerOrigin);
      beam.probe.direction.copy(normAim);

      // Compute visual beam length up to giant hit distance if intersecting
      let visualLen = beam.probe.range;
      if (giant) {
        const hitDist = this.computeRayGiantHitDistance(
          beam.probe.origin,
          beam.probe.direction,
          beam.probe.range,
          giant
        );
        if (hitDist !== null) {
          visualLen = Math.max(4, hitDist);
        }
      }
      beam.currentHitLength = visualLen;

      const beamStart = beam.probe.origin.clone().addScaledVector(beam.probe.direction, 1.2);
      const midPoint = beamStart
        .clone()
        .addScaledVector(beam.probe.direction, visualLen * 0.5);

      beam.coreMesh.position.copy(midPoint);
      beam.coreMesh.scale.set(0.36, visualLen, 0.36);
      beam.coreMesh.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        beam.probe.direction
      );

      const pulse = 0.92 + Math.sin(beam.age * 36) * 0.16;
      beam.haloMesh.position.copy(midPoint);
      beam.haloMesh.scale.set(0.95 * pulse, visualLen, 0.95 * pulse);
      beam.haloMesh.quaternion.copy(beam.coreMesh.quaternion);

      beam.helixA.position.copy(midPoint);
      beam.helixA.quaternion.copy(beam.coreMesh.quaternion);
      beam.helixA.rotateY(beam.age * 16);
      beam.helixA.scale.set(1, visualLen / 95, 1);

      beam.helixB.position.copy(midPoint);
      beam.helixB.quaternion.copy(beam.coreMesh.quaternion);
      beam.helixB.rotateY(-beam.age * 16 + Math.PI);
      beam.helixB.scale.set(1, visualLen / 95, 1);

      const circleOffsets = [0.9, 2.0, 3.2];
      for (let c = 0; c < beam.circles.length; c++) {
        const circle = beam.circles[c];
        circle.position.copy(beam.probe.origin).addScaledVector(beam.probe.direction, circleOffsets[c]);
        circle.lookAt(circle.position.clone().add(beam.probe.direction));
      }

      beam.light.position.copy(beamStart).addScaledVector(beam.probe.direction, 2.0);

      // Continuous impact spark fountain at beam hit point
      beam.sparkTimer += safeDt;
      if (beam.sparkTimer >= 0.04 && visualLen < beam.probe.range - 0.5) {
        beam.sparkTimer = 0;
        const hitPos = beamStart.clone().addScaledVector(beam.probe.direction, visualLen);
        for (let s = 0; s < 3; s++) {
          const v = new THREE.Vector3(
            (Math.random() - 0.5) * 14,
            Math.random() * 10 + 2,
            (Math.random() - 0.5) * 14
          );
          this.spawnParticle(hitPos, v, 0x6bf7ff, 0.28, 1.1, 0.1, 14);
        }
      }

      if (beam.age >= beam.duration) {
        this.vfxRoot.remove(beam.group);
        this.disposeGroupMaterialsAndOwnGeos(beam.group);
        this.beams.splice(i, 1);
      }
    }

    // 5. Update Astral Starfall salvos
    for (let i = this.starfalls.length - 1; i >= 0; i--) {
      const sf = this.starfalls[i];
      sf.age += safeDt;
      sf.timer += safeDt;

      // Refresh target center slightly toward giant if locked
      if (giant && sf.nextIndex < sf.strikeOffsets.length) {
        const lockPt = giant.getLockOnPosition();
        sf.centerPos.lerp(lockPt, Math.min(1, safeDt * 3.5));
      }

      while (sf.nextIndex < sf.strikeOffsets.length && sf.timer >= 0) {
        const idx = sf.nextIndex;
        sf.nextIndex++;
        sf.timer -= sf.interval;

        const circle = sf.circles[idx];
        const gatePos = circle.position.clone();
        const target = sf.centerPos.clone().add(sf.strikeOffsets[idx]);
        this.launchStarfallLance(gatePos, target);
      }

      if (sf.age >= sf.maxAge && sf.nextIndex >= sf.strikeOffsets.length) {
        this.starfalls.splice(i, 1);
      }
    }

    // 6. Update transient effects (detonations, afterimages, impact bursts)
    for (let i = this.transientEffects.length - 1; i >= 0; i--) {
      const fx = this.transientEffects[i];
      fx.age += safeDt;
      const p = Math.min(1, fx.age / fx.maxAge);
      fx.onUpdate(safeDt, p);
      if (fx.light && fx.baseLightIntensity !== undefined) {
        fx.light.intensity = fx.baseLightIntensity * Math.pow(1 - p, 2);
      }
      if (fx.age >= fx.maxAge) {
        this.vfxRoot.remove(fx.group);
        this.disposeGroupMaterialsAndOwnGeos(fx.group);
        this.transientEffects.splice(i, 1);
      }
    }

    // 7. Update pooled particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.age += safeDt;
      if (pt.age >= pt.maxAge) {
        this.removeParticleAt(i);
        continue;
      }
      const p = pt.age / pt.maxAge;
      pt.velocity.y -= pt.gravity * safeDt;
      pt.mesh.position.addScaledVector(pt.velocity, safeDt);
      const scale = THREE.MathUtils.lerp(pt.startScale, pt.endScale, p);
      pt.mesh.scale.setScalar(scale);
      (pt.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - p;
    }
  }

  getActiveProjectiles(): ActiveProjectileHitProbe[] {
    return this.projectiles.map((p) => p.probe);
  }

  getActiveBeams(): ActiveBeamProbe[] {
    return this.beams.map((b) => b.probe);
  }

  markProjectileHit(
    probeId: number,
    targetKey: string,
    triggerExplosionPos?: THREE.Vector3
  ): void {
    const entry = this.projectiles.find((p) => p.probe.id === probeId);
    if (!entry) return;
    entry.probe.hitIds.add(targetKey);

    const pos = triggerExplosionPos ?? entry.probe.position;
    if (!entry.impactTriggered) {
      entry.impactTriggered = true;
      if (entry.probe.spellId === 'plasma_ball') {
        this.spawnThermobaricDetonation(pos);
      } else if (entry.probe.spellId === 'astral_starfall') {
        this.spawnImpactBurst(pos, 'starfall');
      } else {
        this.spawnImpactBurst(pos, 'lance');
      }
    }

    entry.probe.alive = false;
  }

  consumeBeamTick(probeId: number): void {
    const entry = this.beams.find((b) => b.probe.id === probeId);
    if (entry) {
      entry.probe.tickReady = false;
    }
  }

  getStats(bloomEnabled: boolean): VFXStats {
    const activeEffects =
      this.projectiles.length +
      this.plasmaCharges.length +
      this.beams.length +
      this.starfalls.length +
      this.transientEffects.length;

    return {
      activeEffects,
      activeProjectiles: this.projectiles.filter((p) => p.probe.alive).length,
      activeParticles: this.particles.length,
      activeMagicCircles: this.magicCircles.length,
      bloomEnabled,
    };
  }

  clearAll(): void {
    for (const c of this.magicCircles) {
      this.vfxRoot.remove(c.group);
    }
    this.magicCircles.length = 0;

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      this.removeProjectileAt(i);
    }

    for (const ch of this.plasmaCharges) {
      this.vfxRoot.remove(ch.orbMesh);
      (ch.orbMesh.material as THREE.Material).dispose();
      this.vfxRoot.remove(ch.light);
    }
    this.plasmaCharges.length = 0;

    for (const b of this.beams) {
      this.vfxRoot.remove(b.group);
      this.disposeGroupMaterialsAndOwnGeos(b.group);
    }
    this.beams.length = 0;

    this.starfalls.length = 0;

    for (const fx of this.transientEffects) {
      this.vfxRoot.remove(fx.group);
      this.disposeGroupMaterialsAndOwnGeos(fx.group);
    }
    this.transientEffects.length = 0;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.removeParticleAt(i);
    }
  }

  dispose(): void {
    this.clearAll();
    this.scene.remove(this.vfxRoot);
    this.circleFactory.dispose();

    this.sphereGeo.dispose();
    this.particleGeo.dispose();
    this.lanceConeGeo.dispose();
    this.lanceCoreGeo.dispose();
    this.machRingGeo.dispose();
    this.shockTorusGeo.dispose();
    this.groundRingGeo.dispose();
    this.beamCylinderGeo.dispose();
    this.coronaGeo.dispose();
    this.afterimageBodyGeo.dispose();
    this.afterimageHeadGeo.dispose();
  }

  private addMagicCircle(
    variant: MagicCircleVariant,
    radius: number,
    colorHex: number,
    position: THREE.Vector3,
    lookDir: THREE.Vector3,
    maxAge: number
  ): THREE.Group {
    const group = this.circleFactory.createMagicCircleAssembly(variant, radius, colorHex);
    group.position.copy(position);
    group.lookAt(position.clone().add(lookDir));
    this.vfxRoot.add(group);
    this.magicCircles.push({
      group,
      age: 0,
      maxAge,
      baseScale: 1,
    });
    return group;
  }

  private spawnJetLance(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const spell = SPELLS.jet_lance;
    this.events.emit('audio:play', { sfx: 'lance' });

    this.addMagicCircle(
      'arcane',
      1.15,
      spell.colorHex,
      origin.clone().addScaledVector(dir, 0.7),
      dir,
      0.34
    );

    const group = new THREE.Group();
    group.position.copy(origin);
    group.lookAt(origin.clone().add(dir));

    const outerMat = new THREE.MeshBasicMaterial({
      color: spell.colorHex,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: spell.coreColorHex,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    const cone = new THREE.Mesh(this.lanceConeGeo, outerMat);
    cone.rotation.x = Math.PI / 2;
    cone.position.z = 0.6;

    const core = new THREE.Mesh(this.lanceCoreGeo, coreMat);
    core.rotation.x = Math.PI / 2;
    core.position.z = -0.2;

    group.add(cone, core);

    // 3 Mach shock rings along shaft
    for (let m = 0; m < 3; m++) {
      const ring = new THREE.Mesh(this.machRingGeo, outerMat);
      ring.position.z = -0.3 - m * 0.75;
      ring.scale.setScalar(1.0 + m * 0.35);
      group.add(ring);
    }

    // Helical mana trail ribbon along lance shaft
    const helixGeo = this.createHelixTubeGeometry(0.32, 3.6, 2.2, 20, 0.045);
    const helix = new THREE.Mesh(helixGeo, coreMat);
    helix.rotation.x = Math.PI / 2;
    helix.position.z = -0.6;
    helix.userData.ownsGeo = true;
    group.add(helix);

    this.vfxRoot.add(group);

    const velocity = dir.clone().multiplyScalar(spell.speed);
    this.projectiles.push({
      probe: {
        id: this.nextProbeId++,
        spellId: 'jet_lance',
        position: origin.clone(),
        prevPosition: origin.clone(),
        radius: 0.95,
        damage: spell.baseDamage,
        staggerDamage: spell.staggerDamage,
        aoeRadius: spell.aoeRadius,
        alive: true,
        hitIds: new Set(),
      },
      mesh: group,
      velocity,
      age: 0,
      maxAge: 1.6,
      distanceTraveled: 0,
      maxRange: spell.range,
      light: null,
      coronaMesh: null,
      trailTimer: 0,
      impactTriggered: false,
    });
  }

  private spawnPlasmaCharge(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const spell = SPELLS.plasma_ball;
    this.events.emit('audio:play', { sfx: 'plasma_charge' });

    const circleA = this.addMagicCircle(
      'plasma',
      1.6,
      spell.colorHex,
      origin.clone().addScaledVector(dir, 0.8),
      dir,
      spell.castWindup + 0.2
    );
    const circleB = this.addMagicCircle(
      'arcane',
      1.05,
      spell.coreColorHex,
      origin.clone().addScaledVector(dir, 1.5),
      dir,
      spell.castWindup + 0.2
    );

    const orbMat = new THREE.MeshBasicMaterial({
      color: spell.coreColorHex,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const orbMesh = new THREE.Mesh(this.sphereGeo, orbMat);
    orbMesh.position.copy(origin).addScaledVector(dir, 1.4);
    orbMesh.scale.setScalar(0.25);
    this.vfxRoot.add(orbMesh);

    const light = new THREE.PointLight(0x47c5ff, 3.0, 22);
    light.position.copy(orbMesh.position);
    this.vfxRoot.add(light);

    this.plasmaCharges.push({
      origin: origin.clone(),
      direction: dir.clone(),
      age: 0,
      duration: spell.castWindup,
      orbMesh,
      circleA,
      circleB,
      light,
    });
  }

  private launchPlasmaProjectile(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const spell = SPELLS.plasma_ball;
    const group = new THREE.Group();
    group.position.copy(origin);

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xf4fcff,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const coronaMat = new THREE.MeshBasicMaterial({
      color: spell.colorHex,
      wireframe: true,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    const coreMesh = new THREE.Mesh(this.sphereGeo, coreMat);
    coreMesh.scale.setScalar(0.95);
    const coronaMesh = new THREE.Mesh(this.coronaGeo, coronaMat);

    const light = new THREE.PointLight(0x3baeff, 5.0, 26);
    group.add(coreMesh, coronaMesh, light);
    this.vfxRoot.add(group);

    this.projectiles.push({
      probe: {
        id: this.nextProbeId++,
        spellId: 'plasma_ball',
        position: origin.clone(),
        prevPosition: origin.clone(),
        radius: 1.55,
        damage: spell.baseDamage,
        staggerDamage: spell.staggerDamage,
        aoeRadius: spell.aoeRadius,
        alive: true,
        hitIds: new Set(),
      },
      mesh: group,
      velocity: dir.clone().multiplyScalar(spell.speed),
      age: 0,
      maxAge: 3.0,
      distanceTraveled: 0,
      maxRange: spell.range,
      light,
      coronaMesh,
      trailTimer: 0,
      impactTriggered: false,
    });
  }

  private spawnThermobaricDetonation(position: THREE.Vector3): void {
    this.events.emit('audio:play', { sfx: 'plasma_boom' });

    const group = new THREE.Group();
    group.position.copy(position);
    this.vfxRoot.add(group);

    const domeMat = new THREE.MeshBasicMaterial({
      color: 0xe8fbff,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const outerDomeMat = new THREE.MeshBasicMaterial({
      color: 0x2ca8ff,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    const innerDome = new THREE.Mesh(this.sphereGeo, domeMat);
    const outerDome = new THREE.Mesh(this.sphereGeo, outerDomeMat);
    group.add(innerDome, outerDome);

    // 3 tilted expanding shockwave torus rings
    const ringMats: THREE.MeshBasicMaterial[] = [];
    const rings: THREE.Mesh[] = [];
    const tilts: Array<[number, number, number]> = [
      [Math.PI / 2, 0, 0],
      [Math.PI / 2 + 0.45, 0.4, 0],
      [Math.PI / 2 - 0.4, -0.5, 0.25],
    ];
    for (let i = 0; i < 3; i++) {
      const rMat = new THREE.MeshBasicMaterial({
        color: i === 0 ? 0xffffff : 0x45ccff,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const ring = new THREE.Mesh(this.shockTorusGeo, rMat);
      ring.rotation.set(tilts[i][0], tilts[i][1], tilts[i][2]);
      group.add(ring);
      rings.push(ring);
      ringMats.push(rMat);
    }

    // Fading ground scorch ring
    const scorchMat = new THREE.MeshBasicMaterial({
      color: 0x5be3ff,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const scorch = new THREE.Mesh(this.groundRingGeo, scorchMat);
    scorch.rotation.x = -Math.PI / 2;
    scorch.position.y = Math.max(-position.y + 0.16, -2.0);
    group.add(scorch);

    const flashLight = new THREE.PointLight(0x8beeff, 14.0, 52);
    group.add(flashLight);

    this.transientEffects.push({
      group,
      age: 0,
      maxAge: 1.5,
      light: flashLight,
      baseLightIntensity: 14.0,
      onUpdate: (_dt, p) => {
        const domePhase = Math.min(1, p * 2.2);
        innerDome.scale.setScalar(1.2 + domePhase * 11.5);
        domeMat.opacity = Math.max(0, 0.96 * (1 - p * 1.35));

        outerDome.scale.setScalar(1.8 + domePhase * 14.0);
        outerDomeMat.opacity = Math.max(0, 0.72 * (1 - p * 1.15));

        for (let r = 0; r < rings.length; r++) {
          const rScale = 1.5 + p * (15.5 + r * 2.5);
          rings[r].scale.setScalar(rScale);
          ringMats[r].opacity = Math.max(0, 0.92 * (1 - p));
        }

        scorch.scale.setScalar(3.5 + Math.min(1, p * 2.5) * 10.5);
        scorchMat.opacity = Math.max(0, 0.75 * (1 - p));
      },
    });

    // Rising incandescent thermal pillar particles
    for (let i = 0; i < 32; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radial = Math.random() * 5.5;
      const spawnPos = new THREE.Vector3(
        position.x + Math.cos(angle) * radial,
        position.y + Math.random() * 2.0,
        position.z + Math.sin(angle) * radial
      );
      const vel = new THREE.Vector3(
        Math.cos(angle) * (2.5 + Math.random() * 6),
        14 + Math.random() * 18,
        Math.sin(angle) * (2.5 + Math.random() * 6)
      );
      this.spawnParticle(
        spawnPos,
        vel,
        i % 3 === 0 ? 0xffffff : 0x45d8ff,
        0.65 + Math.random() * 0.55,
        2.0,
        0.2,
        4
      );
    }
  }

  private spawnDisintegrationBeam(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const spell = SPELLS.disintegration_beam;
    this.events.emit('audio:play', { sfx: 'beam' });

    const group = new THREE.Group();
    this.vfxRoot.add(group);

    // 3 stacked counter-rotating convergence rune circles (1.4m -> 2.4m -> 3.2m)
    const circleRadii = [1.4, 2.4, 3.2];
    const circleOffsets = [0.9, 2.0, 3.2];
    const circles: THREE.Group[] = [];
    for (let i = 0; i < 3; i++) {
      const c = this.addMagicCircle(
        'beam',
        circleRadii[i],
        i === 1 ? 0xffffff : spell.colorHex,
        origin.clone().addScaledVector(dir, circleOffsets[i]),
        dir,
        spell.duration + 0.12
      );
      circles.push(c);
    }

    const coreMat = new THREE.MeshBasicMaterial({
      color: spell.coreColorHex,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: spell.colorHex,
      transparent: true,
      opacity: 0.58,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });

    const coreMesh = new THREE.Mesh(this.beamCylinderGeo, coreMat);
    const haloMesh = new THREE.Mesh(this.beamCylinderGeo, haloMat);

    const helixGeoA = this.createHelixTubeGeometry(1.15, spell.range, 9, 72, 0.14);
    const helixGeoB = this.createHelixTubeGeometry(1.35, spell.range, 9, 72, 0.11);
    const helixA = new THREE.Mesh(helixGeoA, haloMat);
    helixA.userData.ownsGeo = true;
    const helixB = new THREE.Mesh(helixGeoB, coreMat);
    helixB.userData.ownsGeo = true;

    const light = new THREE.PointLight(0x62f4ff, 8.0, 32);
    group.add(coreMesh, haloMesh, helixA, helixB, light);

    const tickInterval = spell.duration / 8;
    this.beams.push({
      probe: {
        id: this.nextProbeId++,
        spellId: 'disintegration_beam',
        origin: origin.clone(),
        direction: dir.clone(),
        range: spell.range,
        radius: spell.aoeRadius,
        tickDamage: spell.baseDamage,
        tickStagger: spell.staggerDamage,
        tickReady: true,
      },
      group,
      coreMesh,
      haloMesh,
      helixA,
      helixB,
      circles,
      light,
      age: 0,
      duration: spell.duration,
      tickTimer: 0,
      tickInterval,
      sparkTimer: 0,
      currentHitLength: spell.range,
    });
  }

  private spawnAstralStarfall(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    targetPos: THREE.Vector3 | null
  ): void {
    const spell = SPELLS.astral_starfall;
    this.events.emit('audio:play', { sfx: 'starfall' });

    const centerPos = targetPos
      ? targetPos.clone()
      : origin.clone().addScaledVector(dir, 36);
    const gateY = Math.max(centerPos.y + 26, 38);

    const circles: THREE.Group[] = [];
    const strikeOffsets: THREE.Vector3[] = [];
    const count = 7;

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const spread = i === 0 ? 0 : 7.5;
      const offset = new THREE.Vector3(Math.cos(angle) * spread, 0, Math.sin(angle) * spread);
      strikeOffsets.push(offset);

      const gatePos = new THREE.Vector3(
        centerPos.x + offset.x * 1.15,
        gateY + (i % 2) * 2.2,
        centerPos.z + offset.z * 1.15
      );
      const circle = this.addMagicCircle(
        'astral',
        3.2,
        i % 2 === 0 ? spell.colorHex : spell.coreColorHex,
        gatePos,
        new THREE.Vector3(0, -1, 0),
        spell.duration + 0.35
      );
      circles.push(circle);
    }

    this.starfalls.push({
      centerPos,
      circles,
      strikeOffsets,
      nextIndex: 0,
      timer: 0,
      interval: 0.17,
      age: 0,
      maxAge: spell.duration + 0.2,
    });
  }

  private launchStarfallLance(gatePos: THREE.Vector3, targetPos: THREE.Vector3): void {
    const spell = SPELLS.astral_starfall;
    const dir = targetPos.clone().sub(gatePos).normalize();

    const group = new THREE.Group();
    group.position.copy(gatePos);
    group.lookAt(gatePos.clone().add(dir));

    const cyanMat = new THREE.MeshBasicMaterial({
      color: spell.colorHex,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const goldMat = new THREE.MeshBasicMaterial({
      color: spell.coreColorHex,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    const spearCone = new THREE.Mesh(this.lanceConeGeo, cyanMat);
    spearCone.rotation.x = Math.PI / 2;
    spearCone.scale.set(1.5, 2.2, 1.5);
    const spearCore = new THREE.Mesh(this.lanceCoreGeo, goldMat);
    spearCore.rotation.x = Math.PI / 2;
    spearCore.scale.set(1.4, 2.4, 1.4);

    // Jagged lightning arc streak trailing behind orbital lance
    const streakGeo = this.createJaggedStreakGeometry(12, 0.8);
    const streak = new THREE.Line(
      streakGeo,
      new THREE.LineBasicMaterial({
        color: spell.coreColorHex,
        transparent: true,
        opacity: 0.9,
      })
    );
    streak.userData.ownsGeo = true;

    group.add(spearCone, spearCore, streak);
    this.vfxRoot.add(group);

    this.projectiles.push({
      probe: {
        id: this.nextProbeId++,
        spellId: 'astral_starfall',
        position: gatePos.clone(),
        prevPosition: gatePos.clone(),
        radius: 1.65,
        damage: spell.baseDamage,
        staggerDamage: spell.staggerDamage,
        aoeRadius: spell.aoeRadius,
        alive: true,
        hitIds: new Set(),
      },
      mesh: group,
      velocity: dir.multiplyScalar(spell.speed),
      age: 0,
      maxAge: 1.5,
      distanceTraveled: 0,
      maxRange: 90,
      light: null,
      coronaMesh: null,
      trailTimer: 0,
      impactTriggered: false,
    });
  }

  private createHelixTubeGeometry(
    radius: number,
    length: number,
    turns: number,
    segments: number,
    tubeRadius: number
  ): THREE.TubeGeometry {
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const angle = t * turns * Math.PI * 2;
      points.push(
        new THREE.Vector3(
          Math.cos(angle) * radius,
          (t - 0.5) * length,
          Math.sin(angle) * radius
        )
      );
    }
    const curve = new THREE.CatmullRomCurve3(points);
    return new THREE.TubeGeometry(curve, segments, tubeRadius, 5, false);
  }

  private createJaggedStreakGeometry(length: number, jitter: number): THREE.BufferGeometry {
    const pts: THREE.Vector3[] = [];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      pts.push(
        new THREE.Vector3(
          (Math.random() - 0.5) * jitter,
          (Math.random() - 0.5) * jitter,
          -t * length
        )
      );
    }
    return new THREE.BufferGeometry().setFromPoints(pts);
  }

  private computeRayGiantHitDistance(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxRange: number,
    giant: GiantEntity
  ): number | null {
    const spheres = [
      ...giant.getWeakPointsWorld().map((w) => ({ center: w.worldPos, radius: w.radius })),
      ...giant.getBodyHitSpheres(),
    ];
    let bestT: number | null = null;
    const oc = new THREE.Vector3();

    for (const sp of spheres) {
      oc.subVectors(sp.center, origin);
      const proj = oc.dot(dir);
      if (proj < 0 || proj > maxRange) continue;
      const perpSq = oc.lengthSq() - proj * proj;
      const rSq = (sp.radius + 1.2) * (sp.radius + 1.2);
      if (perpSq <= rSq) {
        const hitT = Math.max(0, proj - Math.sqrt(Math.max(0, rSq - perpSq)));
        if (bestT === null || hitT < bestT) {
          bestT = hitT;
        }
      }
    }
    return bestT;
  }

  private spawnParticle(
    position: THREE.Vector3,
    velocity: THREE.Vector3,
    colorHex: number,
    maxAge: number,
    startScale: number,
    endScale: number,
    gravity: number
  ): void {
    if (this.particles.length >= MAX_PARTICLES) {
      this.removeParticleAt(0);
    }

    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(this.particleGeo, mat);
    mesh.position.copy(position);
    mesh.scale.setScalar(startScale);
    this.vfxRoot.add(mesh);

    this.particles.push({
      mesh,
      velocity,
      gravity,
      age: 0,
      maxAge,
      startScale,
      endScale,
    });
  }

  private removeParticleAt(index: number): void {
    const pt = this.particles[index];
    this.vfxRoot.remove(pt.mesh);
    (pt.mesh.material as THREE.Material).dispose();
    this.particles.splice(index, 1);
  }

  private removeProjectileAt(index: number): void {
    const proj = this.projectiles[index];
    this.vfxRoot.remove(proj.mesh);
    this.disposeGroupMaterialsAndOwnGeos(proj.mesh);
    this.projectiles.splice(index, 1);
  }

  private disposeGroupMaterialsAndOwnGeos(group: THREE.Group): void {
    const disposedMats = new Set<THREE.Material>();
    group.traverse((obj) => {
      const anyObj = obj as THREE.Mesh & { geometry?: THREE.BufferGeometry };
      if (anyObj.userData?.ownsGeo && anyObj.geometry) {
        anyObj.geometry.dispose();
      }
      if (anyObj.material) {
        const mats = Array.isArray(anyObj.material) ? anyObj.material : [anyObj.material];
        for (const m of mats) {
          if (!disposedMats.has(m)) {
            m.dispose();
            disposedMats.add(m);
          }
        }
      }
    });
  }
}
