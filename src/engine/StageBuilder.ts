import * as THREE from 'three';
import { STAGES } from '../data/stages';
import type { StageConfig, StageId } from '../types/game';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function computeStageGroundHeight(stageId: StageId, x: number, z: number): number {
  const r = Math.hypot(x, z);
  switch (stageId) {
    case 'citadel': {
      if (r <= 50) return 0;
      const t = smoothstep(50, 74, r);
      const stepped = Math.floor(t * 3) / 3 * 0.35 + t * 0.65;
      return Math.min(1.5, stepped * 1.5);
    }
    case 'caldera': {
      if (r <= 18) return 0;
      const t = Math.min(1, Math.max(0, (r - 18) / (85 - 18)));
      return 3.0 * Math.pow(t, 1.55);
    }
    case 'glacier': {
      if (r <= 52) return 0;
      return 2.0 * smoothstep(52, 76, r);
    }
  }
}

interface AnimatedObelisk {
  group: THREE.Object3D;
  baseY: number;
  phase: number;
  bobAmp: number;
  spinSpeed: number;
}

interface AnimatedFlame {
  mesh: THREE.Mesh;
  light?: THREE.PointLight;
  baseIntensity: number;
  phase: number;
}

export class StageBuilder {
  private readonly scene: THREE.Scene;
  private currentStageId: StageId = 'citadel';
  private currentConfig: StageConfig = STAGES.citadel;
  private stageGroup: THREE.Group | null = null;
  private skyUniforms: {
    uTopColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uGlowColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
    uAuroraStrength: { value: number };
  } | null = null;

  private animatedObelisks: AnimatedObelisk[] = [];
  private animatedFlames: AnimatedFlame[] = [];
  private particlePoints: THREE.Points | null = null;
  private particlePositions: Float32Array | null = null;
  private particleVelocities: Float32Array | null = null;
  private particleCount = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  loadStage(stageId: StageId): StageConfig {
    this.disposeCurrentStage();

    const config = STAGES[stageId];
    this.currentStageId = stageId;
    this.currentConfig = config;

    const group = new THREE.Group();
    group.name = `stage_${stageId}`;
    this.stageGroup = group;

    this.scene.fog = new THREE.FogExp2(config.fogHex, config.fogDensity);
    this.scene.background = new THREE.Color(config.skyTopHex);

    this.buildSkyDome(group, config);
    this.buildLighting(group, config);
    this.buildTerrain(group, config);

    if (stageId === 'citadel') {
      this.buildCitadelLandmarks(group, config);
    } else if (stageId === 'caldera') {
      this.buildCalderaLandmarks(group, config);
    } else {
      this.buildGlacierLandmarks(group, config);
    }

    this.buildAmbientParticles(group, stageId, config);

    this.scene.add(group);
    return config;
  }

  private buildSkyDome(group: THREE.Group, config: StageConfig): void {
    const sunDir = new THREE.Vector3(...config.sunPosition).normalize();
    this.skyUniforms = {
      uTopColor: { value: new THREE.Color(config.skyTopHex) },
      uHorizonColor: { value: new THREE.Color(config.skyHorizonHex) },
      uGlowColor: { value: new THREE.Color(config.skyGlowHex) },
      uSunDir: { value: sunDir },
      uTime: { value: 0 },
      uAuroraStrength: { value: config.id === 'glacier' ? 1.0 : 0.0 },
    };

    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.skyUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uGlowColor;
        uniform vec3 uSunDir;
        uniform float uTime;
        uniform float uAuroraStrength;
        varying vec3 vWorldDir;

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          vec3 sky = mix(uHorizonColor, uTopColor, pow(h, 0.52));

          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float sunHalo = pow(sunDot, 7.0) * 0.55 + pow(sunDot, 48.0) * 0.9;
          float horizonBand = exp(-abs(dir.y) * 5.2) * 0.35;
          sky += uGlowColor * (sunHalo + horizonBand);

          if (uAuroraStrength > 0.1) {
            float bandA = sin(dir.x * 5.5 + uTime * 0.35 + sin(dir.z * 3.0 + uTime * 0.2) * 1.4);
            float bandB = cos(dir.z * 4.5 - uTime * 0.28 + dir.x * 2.2);
            float ribbon = smoothstep(0.25, 0.95, bandA * 0.5 + bandB * 0.5);
            float altMask = smoothstep(0.08, 0.38, dir.y) * (1.0 - smoothstep(0.45, 0.85, dir.y));
            vec3 auroraColor = mix(vec3(0.15, 0.95, 0.82), vec3(0.35, 0.55, 1.0), 0.5 + 0.5 * sin(uTime * 0.4 + dir.x * 3.0));
            sky += auroraColor * ribbon * altMask * 0.72 * uAuroraStrength;
          }

          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });

    const skyGeo = new THREE.SphereGeometry(280, 32, 20);
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    skyMesh.name = 'sky_dome';
    group.add(skyMesh);
  }

  private buildLighting(group: THREE.Group, config: StageConfig): void {
    const hemi = new THREE.HemisphereLight(config.ambientHex, config.fogHex, config.ambientIntensity);
    group.add(hemi);

    const sun = new THREE.DirectionalLight(config.sunHex, config.sunIntensity);
    sun.position.set(...config.sunPosition);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 5;
    sun.shadow.camera.far = 220;
    const d = 90;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0005;
    group.add(sun);

    const rimFill = new THREE.DirectionalLight(config.accentHex, 0.55);
    rimFill.position.set(-config.sunPosition[0], 25, -config.sunPosition[2]);
    group.add(rimFill);
  }

  private buildTerrain(group: THREE.Group, config: StageConfig): void {
    const size = 192;
    const segments = 96;
    const floorGeo = new THREE.PlaneGeometry(size, size, segments, segments);
    floorGeo.rotateX(-Math.PI / 2);

    const pos = floorGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, computeStageGroundHeight(config.id, x, z));
    }
    pos.needsUpdate = true;
    floorGeo.computeVertexNormals();

    const { map, emissiveMap } = this.createFloorTextures(config.id);

    const floorMat = new THREE.MeshStandardMaterial({
      map,
      emissiveMap,
      emissive:
        config.id === 'caldera'
          ? new THREE.Color(0xff5a1f)
          : config.id === 'glacier'
            ? new THREE.Color(0x36e6ff)
            : new THREE.Color(0x284b63),
      emissiveIntensity: config.id === 'caldera' ? 1.55 : config.id === 'glacier' ? 1.15 : 0.25,
      roughness: config.id === 'glacier' ? 0.28 : config.id === 'caldera' ? 0.85 : 0.78,
      metalness: config.id === 'glacier' ? 0.18 : 0.08,
    });

    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.receiveShadow = true;
    floorMesh.name = 'arena_floor';
    group.add(floorMesh);

    // Arena boundary mana/stone ring marker at r = arenaRadius
    const ringGeo = new THREE.RingGeometry(config.arenaRadius - 0.55, config.arenaRadius + 0.15, 96);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: config.accentHex,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.y = computeStageGroundHeight(config.id, config.arenaRadius, 0) + 0.08;
    group.add(ringMesh);
  }

  private createFloorTextures(stageId: StageId): {
    map: THREE.Texture;
    emissiveMap: THREE.Texture | null;
  } {
    if (typeof document === 'undefined') {
      const fallback = new THREE.DataTexture(new Uint8Array([120, 120, 130, 255]), 1, 1);
      fallback.needsUpdate = true;
      return { map: fallback, emissiveMap: null };
    }

    const size = 512;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const ctx = colorCanvas.getContext('2d');

    const emissiveCanvas = document.createElement('canvas');
    emissiveCanvas.width = size;
    emissiveCanvas.height = size;
    const ectx = emissiveCanvas.getContext('2d');

    if (ctx && ectx) {
      ectx.fillStyle = '#000000';
      ectx.fillRect(0, 0, size, size);

      if (stageId === 'citadel') {
        ctx.fillStyle = '#5a5962';
        ctx.fillRect(0, 0, size, size);

        // Tiled flagstones
        const tile = 32;
        for (let y = 0; y < size; y += tile) {
          const offset = (y / tile) % 2 === 0 ? 0 : tile * 0.5;
          for (let x = -tile; x < size + tile; x += tile) {
            const hash = Math.abs(Math.sin((x + 17) * 12.9898 + (y + 31) * 78.233) * 43758.5453) % 1;
            const shade = Math.floor(74 + hash * 28);
            ctx.fillStyle = `rgb(${shade + 4}, ${shade + 2}, ${shade - 4})`;
            ctx.fillRect(x + offset + 1.5, y + 1.5, tile - 3, tile - 3);
          }
        }

        // Concentric plaza border & subtle arcane inlays
        const cx = size / 2;
        const cy = size / 2;
        ctx.strokeStyle = 'rgba(220, 198, 154, 0.38)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(cx, cy, 132, 0, Math.PI * 2);
        ctx.stroke();

        ectx.strokeStyle = '#66c8e8';
        ectx.lineWidth = 2;
        ectx.beginPath();
        ectx.arc(cx, cy, 132, 0, Math.PI * 2);
        ectx.stroke();
      } else if (stageId === 'caldera') {
        ctx.fillStyle = '#241b1e';
        ctx.fillRect(0, 0, size, size);

        // Basalt grain patches
        for (let i = 0; i < 650; i++) {
          const x = ((i * 73) % size);
          const y = ((i * 139) % size);
          const r = 4 + (i % 11);
          const v = 24 + (i % 22);
          ctx.fillStyle = `rgb(${v + 8}, ${v}, ${v + 2})`;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }

        // Radial glowing magma fissures
        const cx = size / 2;
        const cy = size / 2;
        for (let arm = 0; arm < 10; arm++) {
          const baseAngle = (arm / 10) * Math.PI * 2;
          ctx.beginPath();
          ectx.beginPath();
          let px = cx + Math.cos(baseAngle) * 24;
          let py = cy + Math.sin(baseAngle) * 24;
          ctx.moveTo(px, py);
          ectx.moveTo(px, py);
          for (let step = 1; step <= 8; step++) {
            const dist = 24 + step * 26;
            const jitter = Math.sin(arm * 5.3 + step * 2.1) * 0.14;
            px = cx + Math.cos(baseAngle + jitter) * dist;
            py = cy + Math.sin(baseAngle + jitter) * dist;
            ctx.lineTo(px, py);
            ectx.lineTo(px, py);
          }
          ctx.strokeStyle = '#ff6d2e';
          ctx.lineWidth = 3.5;
          ctx.stroke();

          ectx.strokeStyle = '#ffffff';
          ectx.lineWidth = 4;
          ectx.stroke();
        }
      } else {
        // Glacier sanctum
        const grad = ctx.createRadialGradient(size / 2, size / 2, 16, size / 2, size / 2, size * 0.55);
        grad.addColorStop(0, '#a8e8f8');
        grad.addColorStop(0.55, '#599ec2');
        grad.addColorStop(1, '#2d5c7f');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, size, size);

        // Ice facets
        ctx.strokeStyle = 'rgba(220, 250, 255, 0.22)';
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 36; i++) {
          const a = (i / 36) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(size / 2, size / 2);
          ctx.lineTo(size / 2 + Math.cos(a) * 250, size / 2 + Math.sin(a) * 250);
          ctx.stroke();
        }

        // Etched arcane sanctum circle
        const cx = size / 2;
        const cy = size / 2;
        const drawCircle = (c: CanvasRenderingContext2D, color: string, width: number) => {
          c.strokeStyle = color;
          c.lineWidth = width;
          c.beginPath();
          c.arc(cx, cy, 148, 0, Math.PI * 2);
          c.stroke();
          c.beginPath();
          c.arc(cx, cy, 112, 0, Math.PI * 2);
          c.stroke();
          // Hexagram
          for (let tri = 0; tri < 2; tri++) {
            c.beginPath();
            for (let k = 0; k <= 3; k++) {
              const ang = (k / 3) * Math.PI * 2 + (tri * Math.PI) / 3;
              const px = cx + Math.cos(ang) * 144;
              const py = cy + Math.sin(ang) * 144;
              if (k === 0) c.moveTo(px, py);
              else c.lineTo(px, py);
            }
            c.stroke();
          }
        };

        drawCircle(ctx, 'rgba(180, 255, 255, 0.72)', 3);
        drawCircle(ectx, '#d6ffff', 3);
      }
    }

    const map = new THREE.CanvasTexture(colorCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;

    const emissiveMap = new THREE.CanvasTexture(emissiveCanvas);
    emissiveMap.anisotropy = 4;

    return { map, emissiveMap };
  }

  private buildCitadelLandmarks(group: THREE.Group, config: StageConfig): void {
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0x7b787f,
      roughness: 0.88,
      metalness: 0.06,
    });
    const darkStoneMat = new THREE.MeshStandardMaterial({
      color: 0x504e56,
      roughness: 0.92,
      metalness: 0.05,
    });
    const brazierBowlMat = new THREE.MeshStandardMaterial({
      color: 0x3b3532,
      roughness: 0.55,
      metalness: 0.65,
    });
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0x5ef0ff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
    });

    // 10 fluted stone pillars
    const pillarCount = 10;
    const pillarBaseGeo = new THREE.BoxGeometry(3.8, 1.4, 3.8);
    const pillarCapGeo = new THREE.BoxGeometry(3.4, 1.1, 3.4);

    for (let i = 0; i < pillarCount; i++) {
      const angle = (i / pillarCount) * Math.PI * 2 + 0.25;
      const radius = 58 + (i % 3) * 8;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const gy = computeStageGroundHeight('citadel', x, z);

      const broken = i % 3 === 1;
      const height = broken ? 6 + (i % 4) * 1.8 : 14.5;

      const colGroup = new THREE.Group();
      colGroup.position.set(x, gy, z);

      const base = new THREE.Mesh(pillarBaseGeo, darkStoneMat);
      base.position.y = 0.7;
      base.castShadow = true;
      base.receiveShadow = true;
      colGroup.add(base);

      const shaftGeo = new THREE.CylinderGeometry(1.15, 1.35, height, 10);
      const shaft = new THREE.Mesh(shaftGeo, stoneMat);
      shaft.position.y = 1.4 + height * 0.5;
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      colGroup.add(shaft);

      if (!broken) {
        const cap = new THREE.Mesh(pillarCapGeo, darkStoneMat);
        cap.position.y = 1.4 + height + 0.55;
        cap.castShadow = true;
        colGroup.add(cap);
      } else {
        // Fallen column chunk nearby
        const fallenGeo = new THREE.CylinderGeometry(1.05, 1.1, 4.2, 10);
        const fallen = new THREE.Mesh(fallenGeo, stoneMat);
        fallen.rotation.z = Math.PI * 0.46;
        fallen.rotation.y = angle + 0.7;
        fallen.position.set(Math.cos(angle + 0.5) * 3.2, 1.0, Math.sin(angle + 0.5) * 3.2);
        fallen.castShadow = true;
        fallen.receiveShadow = true;
        colGroup.add(fallen);
      }

      group.add(colGroup);
    }

    // Shattered grand archway on the north edge
    const archGroup = new THREE.Group();
    const archZ = -68;
    const archY = computeStageGroundHeight('citadel', 0, archZ);
    archGroup.position.set(0, archY, archZ);

    const pierGeo = new THREE.BoxGeometry(4.8, 19, 4.8);
    const leftPier = new THREE.Mesh(pierGeo, stoneMat);
    leftPier.position.set(-9.5, 9.5, 0);
    leftPier.castShadow = true;
    leftPier.receiveShadow = true;
    archGroup.add(leftPier);

    const rightPier = new THREE.Mesh(pierGeo, stoneMat);
    rightPier.position.set(9.5, 9.5, 0);
    rightPier.castShadow = true;
    rightPier.receiveShadow = true;
    archGroup.add(rightPier);

    const leftArchHalf = new THREE.Mesh(new THREE.BoxGeometry(10.5, 3.6, 4.2), darkStoneMat);
    leftArchHalf.position.set(-5.2, 18.8, 0);
    leftArchHalf.rotation.z = 0.22;
    leftArchHalf.castShadow = true;
    archGroup.add(leftArchHalf);

    const rightArchHalf = new THREE.Mesh(new THREE.BoxGeometry(8.5, 3.4, 4.2), darkStoneMat);
    rightArchHalf.position.set(6.2, 18.2, 0);
    rightArchHalf.rotation.z = -0.32;
    rightArchHalf.castShadow = true;
    archGroup.add(rightArchHalf);

    group.add(archGroup);

    // Perimeter ruined stone battlements
    const wallSegments = 16;
    const wallGeo = new THREE.BoxGeometry(14, 4.2, 2.4);
    for (let i = 0; i < wallSegments; i++) {
      const a = (i / wallSegments) * Math.PI * 2;
      const r = config.arenaRadius - 1.5;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const gy = computeStageGroundHeight('citadel', x, z);

      const wall = new THREE.Mesh(wallGeo, darkStoneMat);
      wall.position.set(x, gy + (i % 3 === 0 ? 1.4 : 2.1), z);
      wall.rotation.y = -a + Math.PI / 2;
      wall.scale.y = i % 3 === 0 ? 0.65 : 1.0;
      wall.castShadow = true;
      wall.receiveShadow = true;
      group.add(wall);
    }

    // Glowing ward braziers
    const pedGeo = new THREE.CylinderGeometry(0.65, 0.9, 2.2, 8);
    const bowlGeo = new THREE.CylinderGeometry(1.15, 0.55, 0.7, 8);
    const flameGeo = new THREE.ConeGeometry(0.62, 1.7, 7);

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const r = 47;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const gy = computeStageGroundHeight('citadel', x, z);

      const brazier = new THREE.Group();
      brazier.position.set(x, gy, z);

      const ped = new THREE.Mesh(pedGeo, darkStoneMat);
      ped.position.y = 1.1;
      ped.castShadow = true;
      brazier.add(ped);

      const bowl = new THREE.Mesh(bowlGeo, brazierBowlMat);
      bowl.position.y = 2.4;
      brazier.add(bowl);

      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.y = 3.3;
      brazier.add(flame);

      let light: THREE.PointLight | undefined;
      if (i % 2 === 0) {
        light = new THREE.PointLight(0x4deeff, 5.5, 22, 1.8);
        light.position.y = 3.6;
        brazier.add(light);
      }

      this.animatedFlames.push({
        mesh: flame,
        light,
        baseIntensity: 5.5,
        phase: i * 1.1,
      });

      group.add(brazier);
    }
  }

  private buildCalderaLandmarks(group: THREE.Group, _config: StageConfig): void {
    const obsidianMat = new THREE.MeshStandardMaterial({
      color: 0x171219,
      roughness: 0.28,
      metalness: 0.65,
      emissive: new THREE.Color(0x3a0c08),
      emissiveIntensity: 0.45,
    });
    const basaltMat = new THREE.MeshStandardMaterial({
      color: 0x2b2022,
      roughness: 0.92,
      metalness: 0.1,
    });
    const magmaGlowMat = new THREE.MeshBasicMaterial({
      color: 0xff6222,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    });

    // 12 jagged obsidian spires angled outward around caldera rim
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2 + 0.12;
      const radius = 64 + (i % 3) * 6;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const gy = computeStageGroundHeight('caldera', x, z);

      const height = 18 + (i % 4) * 5;
      const spireGeo = new THREE.ConeGeometry(3.2 + (i % 2) * 1.1, height, 5);
      const spire = new THREE.Mesh(spireGeo, obsidianMat);
      spire.position.set(x, gy + height * 0.42, z);

      // Angle outward from center
      const outwardDir = new THREE.Vector3(x, 0, z).normalize();
      const tiltAxis = new THREE.Vector3(-outwardDir.z, 0, outwardDir.x);
      spire.quaternion.setFromAxisAngle(tiltAxis, 0.34 + (i % 3) * 0.06);
      spire.rotateY(i * 0.7);
      spire.castShadow = true;
      spire.receiveShadow = true;
      group.add(spire);
    }

    // Volcanic rock outcrops
    const rockGeo = new THREE.DodecahedronGeometry(2.6, 0);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + 0.3;
      const r = 46 + (i % 5) * 6;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const gy = computeStageGroundHeight('caldera', x, z);

      const rock = new THREE.Mesh(rockGeo, basaltMat);
      rock.position.set(x, gy + 0.8, z);
      rock.scale.set(1.2 + (i % 3) * 0.4, 0.65 + (i % 2) * 0.4, 1.0 + (i % 2) * 0.35);
      rock.rotation.set(i * 0.4, i * 1.1, 0.2);
      rock.castShadow = true;
      rock.receiveShadow = true;
      group.add(rock);
    }

    // Fiery underglow point lights along magma channels
    const fissureGlowGeo = new THREE.RingGeometry(1.4, 3.2, 24);
    fissureGlowGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const r = 36;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const gy = computeStageGroundHeight('caldera', x, z);

      const glowDisc = new THREE.Mesh(fissureGlowGeo, magmaGlowMat);
      glowDisc.position.set(x, gy + 0.08, z);
      group.add(glowDisc);

      const light = new THREE.PointLight(0xff4e19, 10, 32, 1.6);
      light.position.set(x, gy + 2.2, z);
      group.add(light);

      this.animatedFlames.push({
        mesh: glowDisc,
        light,
        baseIntensity: 10,
        phase: i * 1.57,
      });
    }
  }

  private buildGlacierLandmarks(group: THREE.Group, _config: StageConfig): void {
    const iceMat = new THREE.MeshStandardMaterial({
      color: 0x7beeff,
      emissive: new THREE.Color(0x165e88),
      emissiveIntensity: 0.45,
      roughness: 0.14,
      metalness: 0.15,
      transparent: true,
      opacity: 0.78,
    });
    const obeliskBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e334a,
      roughness: 0.35,
      metalness: 0.7,
    });
    const obeliskCoreMat = new THREE.MeshBasicMaterial({
      color: 0x45fff0,
    });

    // 8 towering translucent cyan ice monoliths
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2 + 0.2;
      const radius = 64 + (i % 2) * 8;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const gy = computeStageGroundHeight('glacier', x, z);

      const h = 19 + (i % 3) * 5;
      const monoGeo = new THREE.CylinderGeometry(1.1, 3.2, h, 6);
      const monolith = new THREE.Mesh(monoGeo, iceMat);
      monolith.position.set(x, gy + h * 0.48, z);
      monolith.rotation.y = angle;
      monolith.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.08;
      monolith.castShadow = true;
      group.add(monolith);
    }

    // 8 hovering runic obelisks bobbing gently at the perimeter
    const obBodyGeo = new THREE.OctahedronGeometry(1.5, 0);
    const obRingGeo = new THREE.TorusGeometry(2.1, 0.11, 8, 24);
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const radius = 50 + (i % 2) * 5;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const baseY = computeStageGroundHeight('glacier', x, z) + 7.5 + (i % 3) * 1.4;

      const obGroup = new THREE.Group();
      obGroup.position.set(x, baseY, z);

      const crystal = new THREE.Mesh(obBodyGeo, obeliskBodyMat);
      crystal.scale.set(0.85, 2.2, 0.85);
      obGroup.add(crystal);

      const runeRing = new THREE.Mesh(obRingGeo, obeliskCoreMat);
      runeRing.rotation.x = Math.PI / 2;
      obGroup.add(runeRing);

      if (i % 2 === 0) {
        const light = new THREE.PointLight(0x3bf0d5, 5.0, 26, 1.7);
        obGroup.add(light);
      }

      group.add(obGroup);
      this.animatedObelisks.push({
        group: obGroup,
        baseY,
        phase: i * 0.9,
        bobAmp: 0.75,
        spinSpeed: 0.55 + (i % 3) * 0.15,
      });
    }
  }

  private buildAmbientParticles(group: THREE.Group, stageId: StageId, config: StageConfig): void {
    const count = 210;
    this.particleCount = count;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);

    for (let i = 0; i < count; i++) {
      const angle = ((i * 137.5) % 360) * (Math.PI / 180);
      const rad = 6 + ((i * 31) % 76);
      const x = Math.cos(angle) * rad;
      const z = Math.sin(angle) * rad;
      const y = 1 + ((i * 19) % 40);

      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;

      if (stageId === 'caldera') {
        velocities[i * 3] = Math.sin(i) * 0.6;
        velocities[i * 3 + 1] = 2.2 + (i % 5) * 0.55;
        velocities[i * 3 + 2] = Math.cos(i) * 0.6;
      } else if (stageId === 'glacier') {
        velocities[i * 3] = 0.9 + (i % 3) * 0.25;
        velocities[i * 3 + 1] = -1.6 - (i % 4) * 0.35;
        velocities[i * 3 + 2] = 0.4;
      } else {
        velocities[i * 3] = Math.sin(i * 0.7) * 0.45;
        velocities[i * 3 + 1] = 0.25 + (i % 3) * 0.15;
        velocities[i * 3 + 2] = Math.cos(i * 0.7) * 0.45;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const sprite = this.createParticleSpriteTexture(stageId);
    const mat = new THREE.PointsMaterial({
      size: stageId === 'caldera' ? 0.65 : stageId === 'glacier' ? 0.58 : 0.48,
      map: sprite,
      color:
        stageId === 'caldera'
          ? 0xff7733
          : stageId === 'glacier'
            ? 0xaef9ff
            : config.skyGlowHex,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const points = new THREE.Points(geo, mat);
    points.name = 'ambient_particles';
    group.add(points);

    this.particlePoints = points;
    this.particlePositions = positions;
    this.particleVelocities = velocities;
  }

  private createParticleSpriteTexture(stageId: StageId): THREE.Texture {
    if (typeof document === 'undefined') {
      const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      tex.needsUpdate = true;
      return tex;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
      if (stageId === 'caldera') {
        grad.addColorStop(0, 'rgba(255, 240, 180, 1)');
        grad.addColorStop(0.45, 'rgba(255, 110, 30, 0.75)');
        grad.addColorStop(1, 'rgba(255, 60, 0, 0)');
      } else if (stageId === 'glacier') {
        grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
        grad.addColorStop(0.45, 'rgba(110, 245, 255, 0.75)');
        grad.addColorStop(1, 'rgba(60, 200, 255, 0)');
      } else {
        grad.addColorStop(0, 'rgba(255, 245, 210, 1)');
        grad.addColorStop(0.5, 'rgba(255, 200, 120, 0.55)');
        grad.addColorStop(1, 'rgba(255, 180, 90, 0)');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  update(dt: number, elapsed: number): void {
    if (this.skyUniforms) {
      this.skyUniforms.uTime.value = elapsed;
    }

    for (const ob of this.animatedObelisks) {
      ob.group.position.y = ob.baseY + Math.sin(elapsed * 1.4 + ob.phase) * ob.bobAmp;
      ob.group.rotation.y += dt * ob.spinSpeed;
    }

    for (const flame of this.animatedFlames) {
      const flicker = 0.85 + 0.25 * Math.sin(elapsed * 9.5 + flame.phase) + 0.1 * Math.cos(elapsed * 15.2 + flame.phase);
      if (this.currentStageId === 'caldera') {
        flame.mesh.scale.setScalar(0.92 + 0.12 * Math.sin(elapsed * 4.5 + flame.phase));
      } else {
        flame.mesh.scale.set(1, flicker, 1);
      }
      if (flame.light) {
        flame.light.intensity = flame.baseIntensity * flicker;
      }
    }

    if (this.particlePoints && this.particlePositions && this.particleVelocities) {
      const pos = this.particlePositions;
      const vel = this.particleVelocities;
      const rLimit = this.currentConfig.arenaRadius;

      for (let i = 0; i < this.particleCount; i++) {
        const idx = i * 3;
        pos[idx] += vel[idx] * dt;
        pos[idx + 1] += vel[idx + 1] * dt;
        pos[idx + 2] += vel[idx + 2] * dt;

        if (pos[idx + 1] > 42) {
          pos[idx + 1] = 0.5;
        } else if (pos[idx + 1] < 0.2) {
          pos[idx + 1] = 40;
        }

        if (Math.abs(pos[idx]) > rLimit) pos[idx] *= -0.9;
        if (Math.abs(pos[idx + 2]) > rLimit) pos[idx + 2] *= -0.9;
      }

      const attr = this.particlePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.needsUpdate = true;
    }
  }

  getGroundHeight(x: number, z: number): number {
    return computeStageGroundHeight(this.currentStageId, x, z);
  }

  getArenaRadius(): number {
    return this.currentConfig.arenaRadius;
  }

  disposeCurrentStage(): void {
    if (this.stageGroup) {
      this.stageGroup.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) {
          mesh.geometry.dispose();
        }
        const mat = (mesh as { material?: THREE.Material | THREE.Material[] }).material;
        if (mat) {
          const mats = Array.isArray(mat) ? mat : [mat];
          for (const m of mats) {
            this.disposeMaterialAndTextures(m);
          }
        }
      });
      this.scene.remove(this.stageGroup);
      this.stageGroup = null;
    }

    this.scene.fog = null;
    this.skyUniforms = null;
    this.animatedObelisks = [];
    this.animatedFlames = [];
    this.particlePoints = null;
    this.particlePositions = null;
    this.particleVelocities = null;
    this.particleCount = 0;
  }

  private disposeMaterialAndTextures(mat: THREE.Material): void {
    const rec = mat as unknown as Record<string, unknown>;
    const texKeys = ['map', 'emissiveMap', 'alphaMap', 'roughnessMap', 'metalnessMap', 'normalMap'];
    for (const key of texKeys) {
      const val = rec[key];
      if (val instanceof THREE.Texture) {
        val.dispose();
      }
    }
    if (mat instanceof THREE.ShaderMaterial && mat.uniforms) {
      for (const uniform of Object.values(mat.uniforms)) {
        if (uniform && uniform.value instanceof THREE.Texture) {
          uniform.value.dispose();
        }
      }
    }
    mat.dispose();
  }
}
