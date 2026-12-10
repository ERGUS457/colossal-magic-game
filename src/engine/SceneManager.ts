import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export function clampFrameDelta(rawDt: number): number {
  if (!Number.isFinite(rawDt)) return 0;
  return Math.min(Math.max(rawDt, 0), 0.05);
}

export class SceneManager {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;

  private readonly container: HTMLElement;
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;

  private bloomEnabled = true;
  private trauma = 0;
  private hitstopRemaining = 0;
  private shakeTime = 0;
  private contextLost = false;
  private rendererInfoStr = 'Unknown WebGL Renderer';
  private isSoftwareRenderer = false;
  private disposed = false;

  private readonly savedCamPos = new THREE.Vector3();
  private readonly savedCamQuat = new THREE.Quaternion();

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault?.();
    this.contextLost = true;
  };

  private readonly onContextRestored = (): void => {
    this.contextLost = false;
    this.resize();
  };

  constructor(container: HTMLElement) {
    this.container = container;
    const width = Math.max(1, container.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280));
    const height = Math.max(1, container.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720));

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(65, width / height, 0.25, 650);
    this.camera.position.set(0, 3.2, 16);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });

    this.detectRendererInfo();
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    this.renderer.setPixelRatio(Math.min(dpr, this.isSoftwareRenderer ? 1 : 1.5));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);

    this.container.appendChild(canvas);

    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.75,
      0.45,
      0.72
    );
    this.outputPass = new OutputPass();

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);
  }

  private detectRendererInfo(): void {
    try {
      const gl = this.renderer.getContext();
      let info = String(gl.getParameter(gl.RENDERER) || 'WebGL');
      const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugExt) {
        const unmasked = gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL);
        if (typeof unmasked === 'string' && unmasked.trim().length > 0) {
          info = unmasked.trim();
        }
      }
      this.rendererInfoStr = info;
      this.isSoftwareRenderer = /swiftshader|llvmpipe|software/i.test(info);
    } catch {
      this.rendererInfoStr = 'WebGL';
      this.isSoftwareRenderer = false;
    }
  }

  setBloomEnabled(enabled: boolean): void {
    this.bloomEnabled = enabled;
  }

  isBloomEnabled(): boolean {
    return this.bloomEnabled;
  }

  addCameraShake(trauma: number): void {
    if (!Number.isFinite(trauma) || trauma <= 0) return;
    this.trauma = Math.min(1, this.trauma + trauma);
  }

  triggerHitstop(durationSec: number): void {
    if (!Number.isFinite(durationSec) || durationSec <= 0) return;
    this.hitstopRemaining = Math.max(this.hitstopRemaining, durationSec);
  }

  stepTimers(rawDt: number): { simDt: number; renderDt: number } {
    const clampedDt = clampFrameDelta(rawDt);
    let simDt = clampedDt;

    if (this.hitstopRemaining > 0) {
      this.hitstopRemaining = Math.max(0, this.hitstopRemaining - clampedDt);
      simDt = clampedDt * 0.05;
    }

    return {
      simDt,
      renderDt: clampedDt,
    };
  }

  render(renderDt: number): void {
    if (this.disposed || this.contextLost) return;

    const dt = clampFrameDelta(renderDt);
    this.shakeTime += dt;

    let appliedShake = false;
    if (this.trauma > 0.001) {
      appliedShake = true;
      this.savedCamPos.copy(this.camera.position);
      this.savedCamQuat.copy(this.camera.quaternion);

      const shake = this.trauma * this.trauma;
      const t = this.shakeTime * 42;
      const offsetX = Math.sin(t * 1.13) * 0.35 * shake;
      const offsetY = Math.cos(t * 1.47) * 0.35 * shake;
      const rotZ = Math.sin(t * 1.83) * 0.025 * shake;
      const rotX = Math.cos(t * 1.31) * 0.018 * shake;

      this.camera.position.x += offsetX;
      this.camera.position.y += offsetY;
      this.camera.rotation.z += rotZ;
      this.camera.rotation.x += rotX;

      this.trauma = Math.max(0, this.trauma - dt * 1.9);
    }

    try {
      if (this.bloomEnabled) {
        this.composer.render();
      } else {
        this.renderer.render(this.scene, this.camera);
      }
    } finally {
      if (appliedShake) {
        this.camera.position.copy(this.savedCamPos);
        this.camera.quaternion.copy(this.savedCamQuat);
      }
    }
  }

  resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280));
    const height = Math.max(1, this.container.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720));

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    this.renderer.setPixelRatio(Math.min(dpr, this.isSoftwareRenderer ? 1 : 1.5));
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  }

  getRendererInfo(): string {
    return this.rendererInfoStr;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored);

    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
    this.renderer.dispose();

    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
