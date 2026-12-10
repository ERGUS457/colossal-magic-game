import * as THREE from 'three';

export type MagicCircleVariant = 'arcane' | 'plasma' | 'beam' | 'astral';

const TEXTURE_SIZE = 512;

export class MagicCircleFactory {
  private readonly textureCache = new Map<string, THREE.Texture>();
  private readonly materialCache = new Map<string, THREE.MeshBasicMaterial>();
  private unitPlaneGeo: THREE.PlaneGeometry | null = null;
  private unitRingGeo: THREE.RingGeometry | null = null;

  createCircleTexture(variant: MagicCircleVariant, colorHex: number): THREE.CanvasTexture {
    const key = `${variant}:${colorHex}`;
    const existing = this.textureCache.get(key);
    if (existing) {
      return existing as THREE.CanvasTexture;
    }

    const tex = this.buildProceduralTexture(variant, colorHex);
    this.textureCache.set(key, tex);
    return tex as THREE.CanvasTexture;
  }

  createMagicCircleAssembly(
    variant: MagicCircleVariant,
    radius: number,
    colorHex: number
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = `magic_circle_${variant}`;
    group.userData.popAge = 0;
    group.userData.popDuration = 0.16;
    group.userData.targetScale = 1;
    group.scale.setScalar(0.08);

    const planeGeo = this.getUnitPlaneGeometry();
    const ringGeo = this.getUnitRingGeometry();

    const primaryMat = this.getOrCreateMaterial(variant, colorHex, 0.95);
    const secondaryHex = this.computeSecondaryColor(variant, colorHex);
    const secondaryMat = this.getOrCreateMaterial(
      variant === 'beam' ? 'arcane' : variant === 'plasma' ? 'astral' : variant,
      secondaryHex,
      0.72
    );
    const coreMat = this.getOrCreateRingMaterial(0xffffff, 0.85);

    const layerSpecs: Array<{
      scale: number;
      zOffset: number;
      spinSpeed: number;
      mat: THREE.MeshBasicMaterial;
      useRing?: boolean;
    }> =
      variant === 'beam'
        ? [
            { scale: radius * 2.0, zOffset: 0, spinSpeed: 2.2, mat: primaryMat },
            { scale: radius * 1.48, zOffset: 0.04, spinSpeed: -3.4, mat: secondaryMat },
            { scale: radius * 0.92, zOffset: 0.08, spinSpeed: 4.8, mat: coreMat, useRing: true },
          ]
        : variant === 'plasma'
          ? [
              { scale: radius * 2.0, zOffset: 0, spinSpeed: 2.8, mat: primaryMat },
              { scale: radius * 1.45, zOffset: 0.03, spinSpeed: -4.1, mat: secondaryMat },
              { scale: radius * 0.72, zOffset: 0.06, spinSpeed: 5.5, mat: coreMat, useRing: true },
            ]
          : variant === 'astral'
            ? [
                { scale: radius * 2.0, zOffset: 0, spinSpeed: 1.65, mat: primaryMat },
                { scale: radius * 1.56, zOffset: 0.03, spinSpeed: -2.9, mat: secondaryMat },
                { scale: radius * 0.98, zOffset: 0.06, spinSpeed: 3.9, mat: coreMat, useRing: true },
              ]
            : [
                { scale: radius * 2.0, zOffset: 0, spinSpeed: 2.4, mat: primaryMat },
                { scale: radius * 1.38, zOffset: 0.02, spinSpeed: -3.6, mat: secondaryMat },
              ];

    for (let i = 0; i < layerSpecs.length; i++) {
      const spec = layerSpecs[i];
      const mesh = new THREE.Mesh(spec.useRing ? ringGeo : planeGeo, spec.mat);
      mesh.scale.set(spec.scale, spec.scale, 1);
      mesh.position.z = spec.zOffset;
      mesh.rotation.z = (i * Math.PI) / 6;
      mesh.userData.spinSpeed = spec.spinSpeed;
      mesh.renderOrder = 10 + i;
      group.add(mesh);
    }

    return group;
  }

  dispose(): void {
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();

    for (const mat of this.materialCache.values()) {
      mat.dispose();
    }
    this.materialCache.clear();

    if (this.unitPlaneGeo) {
      this.unitPlaneGeo.dispose();
      this.unitPlaneGeo = null;
    }
    if (this.unitRingGeo) {
      this.unitRingGeo.dispose();
      this.unitRingGeo = null;
    }
  }

  private getUnitPlaneGeometry(): THREE.PlaneGeometry {
    if (!this.unitPlaneGeo) {
      this.unitPlaneGeo = new THREE.PlaneGeometry(1, 1);
    }
    return this.unitPlaneGeo;
  }

  private getUnitRingGeometry(): THREE.RingGeometry {
    if (!this.unitRingGeo) {
      this.unitRingGeo = new THREE.RingGeometry(0.44, 0.5, 48);
    }
    return this.unitRingGeo;
  }

  private getOrCreateMaterial(
    variant: MagicCircleVariant,
    colorHex: number,
    opacity: number
  ): THREE.MeshBasicMaterial {
    const key = `mat:${variant}:${colorHex}:${opacity.toFixed(2)}`;
    const existing = this.materialCache.get(key);
    if (existing) {
      return existing;
    }
    const map = this.createCircleTexture(variant, colorHex);
    const mat = new THREE.MeshBasicMaterial({
      map,
      color: 0xffffff,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.materialCache.set(key, mat);
    return mat;
  }

  private getOrCreateRingMaterial(colorHex: number, opacity: number): THREE.MeshBasicMaterial {
    const key = `ring:${colorHex}:${opacity.toFixed(2)}`;
    const existing = this.materialCache.get(key);
    if (existing) {
      return existing;
    }
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.materialCache.set(key, mat);
    return mat;
  }

  private computeSecondaryColor(variant: MagicCircleVariant, primaryHex: number): number {
    if (variant === 'astral') return 0xffe484;
    if (variant === 'plasma') return 0x8be8ff;
    if (variant === 'beam') return 0xffffff;
    const c = new THREE.Color(primaryHex);
    c.lerp(new THREE.Color(0xffffff), 0.35);
    return c.getHex();
  }

  private buildProceduralTexture(variant: MagicCircleVariant, colorHex: number): THREE.Texture {
    if (typeof document === 'undefined') {
      // Deterministic lightweight fallback texture for non-DOM Node unit tests
      const size = 16;
      const data = new Uint8Array(size * size * 4);
      const color = new THREE.Color(colorHex);
      const r = Math.round(color.r * 255);
      const g = Math.round(color.g * 255);
      const b = Math.round(color.b * 255);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const dx = x - size / 2 + 0.5;
          const dy = y - size / 2 + 0.5;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const idx = (y * size + x) * 4;
          const ring = Math.abs(dist - 6) < 1.2 || Math.abs(dist - 3.5) < 0.9;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = ring ? 255 : 0;
        }
      }
      const fallback = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
      fallback.needsUpdate = true;
      return fallback;
    }

    const canvas = document.createElement('canvas');
    canvas.width = TEXTURE_SIZE;
    canvas.height = TEXTURE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const empty = new THREE.CanvasTexture(canvas);
      return empty;
    }

    const cx = TEXTURE_SIZE / 2;
    const cy = TEXTURE_SIZE / 2;
    const maxR = TEXTURE_SIZE * 0.46;

    const mainColor = new THREE.Color(colorHex);
    const brightColor = mainColor.clone().lerp(new THREE.Color(0xffffff), 0.65);
    const mainCss = `#${mainColor.getHexString()}`;
    const brightCss = `#${brightColor.getHexString()}`;

    ctx.clearRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);

    // Subtle radial arcane halo
    const grad = ctx.createRadialGradient(cx, cy, maxR * 0.12, cx, cy, maxR * 1.04);
    grad.addColorStop(0, 'rgba(255,255,255,0.22)');
    grad.addColorStop(0.55, `${mainCss}44`);
    grad.addColorStop(0.88, `${mainCss}22`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.shadowColor = mainCss;
    ctx.shadowBlur = 12;

    // Outer perimeter rings
    this.strokeCircle(ctx, maxR, mainCss, 4.5);
    this.strokeCircle(ctx, maxR * 0.935, brightCss, 2.0);
    this.strokeCircle(ctx, maxR * 0.85, mainCss, 2.6);

    // Degree tick ring (Kenja no Mago formula script aesthetic)
    const tickCount = variant === 'astral' ? 72 : 60;
    ctx.strokeStyle = brightCss;
    for (let i = 0; i < tickCount; i++) {
      const angle = (i / tickCount) * Math.PI * 2;
      const major = i % 5 === 0;
      const r0 = maxR * (major ? 0.855 : 0.88);
      const r1 = maxR * 0.93;
      ctx.lineWidth = major ? 2.6 : 1.3;
      ctx.beginPath();
      ctx.moveTo(Math.cos(angle) * r0, Math.sin(angle) * r0);
      ctx.lineTo(Math.cos(angle) * r1, Math.sin(angle) * r1);
      ctx.stroke();
    }

    // Geometric rune glyph dashes between 0.76R and 0.84R
    const glyphCount = variant === 'beam' ? 24 : 18;
    ctx.strokeStyle = brightCss;
    ctx.lineWidth = 2.0;
    for (let i = 0; i < glyphCount; i++) {
      const a0 = (i / glyphCount) * Math.PI * 2;
      const a1 = a0 + (Math.PI * 2) / (glyphCount * 2.2);
      ctx.beginPath();
      ctx.arc(0, 0, maxR * 0.795, a0, a1);
      ctx.stroke();
      // Orthogonal glyph crossbar
      const mid = (a0 + a1) * 0.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(mid) * maxR * 0.77, Math.sin(mid) * maxR * 0.77);
      ctx.lineTo(Math.cos(mid) * maxR * 0.83, Math.sin(mid) * maxR * 0.83);
      ctx.stroke();
    }

    // Nested polygons: hexagram / octagram / dodecagram depending on variant
    if (variant === 'arcane') {
      this.strokeStarPolygon(ctx, maxR * 0.74, 3, 0, mainCss, 3.0);
      this.strokeStarPolygon(ctx, maxR * 0.74, 3, Math.PI, brightCss, 2.4);
      this.strokeStarPolygon(ctx, maxR * 0.52, 6, Math.PI / 6, mainCss, 2.2);
    } else if (variant === 'plasma') {
      this.strokeStarPolygon(ctx, maxR * 0.74, 4, 0, mainCss, 3.2);
      this.strokeStarPolygon(ctx, maxR * 0.74, 4, Math.PI / 4, brightCss, 2.8);
      this.strokeStarPolygon(ctx, maxR * 0.52, 8, Math.PI / 8, brightCss, 2.0);
    } else if (variant === 'beam') {
      this.strokeStarPolygon(ctx, maxR * 0.75, 4, 0, brightCss, 3.0);
      this.strokeStarPolygon(ctx, maxR * 0.75, 4, Math.PI / 4, mainCss, 2.6);
      this.strokeStarPolygon(ctx, maxR * 0.61, 3, -Math.PI / 2, brightCss, 2.6);
      this.strokeStarPolygon(ctx, maxR * 0.61, 3, Math.PI / 2, mainCss, 2.6);
    } else {
      // astral
      this.strokeStarPolygon(ctx, maxR * 0.75, 7, -Math.PI / 2, brightCss, 2.6);
      this.strokeStarPolygon(ctx, maxR * 0.75, 7, Math.PI / 2, mainCss, 2.2);
      this.strokeStarPolygon(ctx, maxR * 0.53, 4, 0, brightCss, 2.4);
    }

    // Inner conduit rings & geometric focal nodes
    this.strokeCircle(ctx, maxR * 0.54, brightCss, 2.2);
    this.strokeCircle(ctx, maxR * 0.32, mainCss, 2.8);
    this.strokeCircle(ctx, maxR * 0.16, brightCss, 2.4);

    const nodeCount = variant === 'plasma' || variant === 'beam' ? 8 : 6;
    for (let i = 0; i < nodeCount; i++) {
      const a = (i / nodeCount) * Math.PI * 2;
      const nx = Math.cos(a) * maxR * 0.54;
      const ny = Math.sin(a) * maxR * 0.54;
      // Conduit ray
      ctx.strokeStyle = `${brightCss}aa`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * maxR * 0.16, Math.sin(a) * maxR * 0.16);
      ctx.lineTo(Math.cos(a) * maxR * 0.74, Math.sin(a) * maxR * 0.74);
      ctx.stroke();

      // Node diamond
      ctx.fillStyle = brightCss;
      ctx.beginPath();
      ctx.arc(nx, ny, 5.5, 0, Math.PI * 2);
      ctx.fill();
      this.strokeCircleAt(ctx, nx, ny, 10, mainCss, 1.8);
    }

    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }

  private strokeCircle(
    ctx: CanvasRenderingContext2D,
    radius: number,
    color: string,
    lineWidth: number
  ): void {
    this.strokeCircleAt(ctx, 0, 0, radius, color, lineWidth);
  }

  private strokeCircleAt(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    color: string,
    lineWidth: number
  ): void {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();
  }

  private strokeStarPolygon(
    ctx: CanvasRenderingContext2D,
    radius: number,
    sides: number,
    rotation: number,
    color: string,
    lineWidth: number
  ): void {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (let i = 0; i <= sides; i++) {
      const a = rotation + (i / sides) * Math.PI * 2;
      const x = Math.cos(a) * radius;
      const y = Math.sin(a) * radius;
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }
}
