import * as THREE from 'three';
import type { EventBus } from '../core/EventBus';
import type { InputManager } from '../core/InputManager';
import { SPELLS } from '../data/spells';
import type { PlayerSnapshot, SpellId } from '../types/game';

const PLAYER_RADIUS = 0.65;
const MOVE_SPEED = 11;
const DASH_SPEED = 28;
const DASH_DURATION = 0.22;
const DASH_INVULN = 0.28;
const DASH_COOLDOWN = 1.1;
const DASH_STAMINA_COST = 12;
const DASH_EMIT_INTERVAL = 0.06;

const JUMP_VELOCITY = 10.5;
const GRAVITY = 26;
const FLIGHT_STAMINA_PER_SEC = 8;
const FLIGHT_VERTICAL_SPEED = 12;
const MAX_FLIGHT_HEIGHT = 48;

const PARRY_WINDOW_SEC = 0.28;
const PARRY_MP_RESTORE = 20;
const BLOCK_DAMAGE_MULTIPLIER = 0.2;

const MAX_HP = 200;
const MAX_MP = 160;
const MP_REGEN_PER_SEC = 16;
const MAX_STAMINA = 100;
const STAMINA_REGEN_PER_SEC = 26;

export class PlayerController {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly input: InputManager;
  private readonly events: EventBus;

  private readonly root = new THREE.Group();
  private readonly visualRoot = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly sigilsGroup = new THREE.Group();
  private readonly castArmGroup = new THREE.Group();
  private readonly leftArmGroup = new THREE.Group();
  private readonly leftLegGroup = new THREE.Group();
  private readonly rightLegGroup = new THREE.Group();
  private readonly palmAnchor = new THREE.Object3D();
  private readonly capePivot = new THREE.Group();

  private readonly flightRing: THREE.Mesh;
  private readonly barrierDome: THREE.Mesh;
  private readonly barrierMat: THREE.MeshBasicMaterial;
  private readonly palmRune: THREE.Mesh;

  private readonly position = new THREE.Vector3(0, 0, 18);
  private readonly velocity = new THREE.Vector3();
  private readonly knockbackVel = new THREE.Vector3();
  private readonly dashDir = new THREE.Vector3(0, 0, -1);

  private hp = MAX_HP;
  private mp = MAX_MP;
  private stamina = MAX_STAMINA;

  private yaw = 0;
  private cameraYaw = 0;
  private cameraPitch = 0.1;

  private isFlying = false;
  private isDashing = false;
  private isBlocking = false;
  private isGrounded = true;
  private combatActive = true;

  private dashRemaining = 0;
  private dashCooldown = 0;
  private dashEmitAccum = 0;
  private invulnRemaining = 0;
  private blockElapsed = 0;
  private parryFlashTimer = 0;
  private castAnimTimer = 0;
  private activeBeamTime = 0;
  private animElapsed = 0;

  private readonly cooldowns: Record<SpellId, number> = {
    jet_lance: 0,
    plasma_ball: 0,
    disintegration_beam: 0,
    astral_starfall: 0,
  };

  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    input: InputManager,
    events: EventBus
  ) {
    this.scene = scene;
    this.camera = camera;
    this.input = input;
    this.events = events;

    const built = this.buildMageMesh();
    this.flightRing = built.flightRing;
    this.barrierDome = built.barrierDome;
    this.barrierMat = built.barrierMat;
    this.palmRune = built.palmRune;

    this.root.position.copy(this.position);
    this.scene.add(this.root);
    this.updateCameraTransform(null, 1, () => 0);
  }

  private buildMageMesh(): {
    flightRing: THREE.Mesh;
    barrierDome: THREE.Mesh;
    barrierMat: THREE.MeshBasicMaterial;
    palmRune: THREE.Mesh;
  } {
    this.root.name = 'player_mage';
    this.root.add(this.visualRoot);

    const coatMat = new THREE.MeshStandardMaterial({
      color: 0x16243d,
      roughness: 0.55,
      metalness: 0.25,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0xd6b05c,
      roughness: 0.3,
      metalness: 0.8,
      emissive: new THREE.Color(0x3a2a0a),
      emissiveIntensity: 0.35,
    });
    const innerShirtMat = new THREE.MeshStandardMaterial({
      color: 0x263b5e,
      roughness: 0.6,
      metalness: 0.15,
    });
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0x7ef7ff,
      emissive: new THREE.Color(0x3ce8ff),
      emissiveIntensity: 2.2,
      roughness: 0.15,
    });
    const sigilMat = new THREE.MeshBasicMaterial({
      color: 0x52f2ff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
    });

    // Legs (0.0m -> 0.85m)
    const legGeo = new THREE.CylinderGeometry(0.11, 0.09, 0.78, 8);
    const leftLeg = new THREE.Mesh(legGeo, innerShirtMat);
    leftLeg.position.y = -0.39;
    leftLeg.castShadow = true;
    this.leftLegGroup.position.set(-0.16, 0.82, 0);
    this.leftLegGroup.add(leftLeg);

    const rightLeg = new THREE.Mesh(legGeo, innerShirtMat);
    rightLeg.position.y = -0.39;
    rightLeg.castShadow = true;
    this.rightLegGroup.position.set(0.16, 0.82, 0);
    this.rightLegGroup.add(rightLeg);

    this.visualRoot.add(this.leftLegGroup, this.rightLegGroup);

    // Torso & layered battle mage coat (0.78m -> 1.46m)
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.2, 0.64, 10), coatMat);
    torso.position.y = 1.14;
    torso.castShadow = true;
    this.visualRoot.add(torso);

    const skirt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.21, 0.36, 0.56, 10, 1, true),
      coatMat
    );
    skirt.position.y = 0.62;
    skirt.material.side = THREE.DoubleSide;
    this.visualRoot.add(skirt);

    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.04, 8, 16), trimMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 1.45;
    this.visualRoot.add(collar);

    // Head + glowing arcane visor (1.46m -> 1.80m)
    this.headGroup.position.set(0, 1.62, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), innerShirtMat);
    head.castShadow = true;
    this.headGroup.add(head);

    const hood = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.34, 8), coatMat);
    hood.position.set(0, 0.08, 0.04);
    hood.rotation.x = 0.22;
    this.headGroup.add(hood);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.14), visorMat);
    visor.position.set(0, 0.01, -0.12);
    this.headGroup.add(visor);
    this.visualRoot.add(this.headGroup);

    // Floating geometric shoulder sigils
    this.sigilsGroup.position.set(0, 1.5, 0);
    const sigilGeo = new THREE.OctahedronGeometry(0.11, 0);
    const leftSigil = new THREE.Mesh(sigilGeo, sigilMat);
    leftSigil.position.set(-0.46, 0.08, 0);
    const rightSigil = new THREE.Mesh(sigilGeo, sigilMat);
    rightSigil.position.set(0.46, 0.08, 0);
    this.sigilsGroup.add(leftSigil, rightSigil);
    this.visualRoot.add(this.sigilsGroup);

    // Left Arm
    this.leftArmGroup.position.set(-0.32, 1.38, 0);
    const armGeo = new THREE.CylinderGeometry(0.08, 0.065, 0.56, 8);
    const leftArm = new THREE.Mesh(armGeo, coatMat);
    leftArm.position.y = -0.25;
    leftArm.castShadow = true;
    this.leftArmGroup.add(leftArm);
    this.visualRoot.add(this.leftArmGroup);

    // Right Casting Arm + Palm Rune Ring
    this.castArmGroup.position.set(0.32, 1.38, 0);
    const rightArm = new THREE.Mesh(armGeo, coatMat);
    rightArm.position.y = -0.25;
    rightArm.castShadow = true;
    this.castArmGroup.add(rightArm);

    this.palmAnchor.position.set(0, -0.56, -0.18);
    this.castArmGroup.add(this.palmAnchor);

    const palmRune = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.16, 16),
      new THREE.MeshBasicMaterial({
        color: 0x52f7ff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    palmRune.position.copy(this.palmAnchor.position);
    this.castArmGroup.add(palmRune);
    this.visualRoot.add(this.castArmGroup);

    // Dynamic cape ribbon
    this.capePivot.position.set(0, 1.4, 0.2);
    const capeGeo = new THREE.PlaneGeometry(0.48, 1.05, 1, 4);
    capeGeo.translate(0, -0.52, 0);
    const capeMat = new THREE.MeshStandardMaterial({
      color: 0x1b3763,
      emissive: new THREE.Color(0x0c284a),
      emissiveIntensity: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.65,
    });
    const capeMesh = new THREE.Mesh(capeGeo, capeMat);
    capeMesh.rotation.x = 0.16;
    this.capePivot.add(capeMesh);
    this.visualRoot.add(this.capePivot);

    // Magic Flight underfoot thruster rune ring
    const flightRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.68, 0.045, 8, 28),
      new THREE.MeshBasicMaterial({
        color: 0x4df5ff,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    flightRing.rotation.x = Math.PI / 2;
    flightRing.position.y = 0.08;
    flightRing.visible = false;
    this.root.add(flightRing);

    // Reflective Mana Barrier dome
    const barrierMat = new THREE.MeshBasicMaterial({
      color: 0x4beeff,
      wireframe: true,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const barrierDome = new THREE.Mesh(new THREE.IcosahedronGeometry(1.38, 1), barrierMat);
    barrierDome.position.y = 1.05;
    barrierDome.visible = false;
    this.root.add(barrierDome);

    return { flightRing, barrierDome, barrierMat, palmRune };
  }

  reset(spawnPos?: THREE.Vector3): void {
    this.hp = MAX_HP;
    this.mp = MAX_MP;
    this.stamina = MAX_STAMINA;

    if (spawnPos) {
      this.position.copy(spawnPos);
    } else {
      this.position.set(0, 0, 18);
    }
    this.velocity.set(0, 0, 0);
    this.knockbackVel.set(0, 0, 0);
    this.yaw = 0;
    this.cameraYaw = 0;
    this.cameraPitch = 0.1;

    this.isFlying = false;
    this.isDashing = false;
    this.isBlocking = false;
    this.isGrounded = true;

    this.dashRemaining = 0;
    this.dashCooldown = 0;
    this.dashEmitAccum = 0;
    this.invulnRemaining = 0;
    this.blockElapsed = 0;
    this.parryFlashTimer = 0;
    this.castAnimTimer = 0;
    this.activeBeamTime = 0;

    this.cooldowns.jet_lance = 0;
    this.cooldowns.plasma_ball = 0;
    this.cooldowns.disintegration_beam = 0;
    this.cooldowns.astral_starfall = 0;

    this.flightRing.visible = false;
    this.barrierDome.visible = false;
    this.root.position.copy(this.position);
    this.visualRoot.rotation.y = this.yaw;
    this.root.updateMatrixWorld(true);
    this.updateCameraTransform(null, 1, () => this.position.y);
  }

  setCombatActive(active: boolean): void {
    this.combatActive = active;
    if (!active) {
      this.isBlocking = false;
      this.barrierDome.visible = false;
    }
  }

  update(
    dt: number,
    getGroundHeight: (x: number, z: number) => number,
    arenaRadius: number,
    lockTargetPos: THREE.Vector3 | null
  ): void {
    if (this.disposed || dt <= 0) return;

    this.animElapsed += dt;

    // Cooldowns & timers
    for (const key of Object.keys(this.cooldowns) as SpellId[]) {
      if (this.cooldowns[key] > 0) {
        this.cooldowns[key] = Math.max(0, this.cooldowns[key] - dt);
      }
    }
    if (this.dashCooldown > 0) this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.invulnRemaining > 0) this.invulnRemaining = Math.max(0, this.invulnRemaining - dt);
    if (this.parryFlashTimer > 0) this.parryFlashTimer = Math.max(0, this.parryFlashTimer - dt);
    if (this.castAnimTimer > 0) this.castAnimTimer = Math.max(0, this.castAnimTimer - dt);
    if (this.activeBeamTime > 0) this.activeBeamTime = Math.max(0, this.activeBeamTime - dt);

    // MP regen always ticks in combat
    this.mp = Math.min(MAX_MP, this.mp + MP_REGEN_PER_SEC * dt);

    if (!this.combatActive) {
      this.updateAnimations(dt);
      this.updateCameraTransform(lockTargetPos, dt, getGroundHeight);
      return;
    }

    // Mouse look
    const { dx, dy } = this.input.consumeMouseLook();
    if (dx !== 0 || dy !== 0) {
      this.cameraYaw -= dx * 0.0028;
      this.cameraPitch = Math.min(0.85, Math.max(-0.55, this.cameraPitch - dy * 0.0025));
    }

    // Lock-on smooth camera & player yaw alignment
    if (lockTargetPos) {
      const toX = lockTargetPos.x - this.position.x;
      const toZ = lockTargetPos.z - this.position.z;
      const horizDist = Math.hypot(toX, toZ);
      if (horizDist > 0.25) {
        const targetYaw = Math.atan2(-toX, -toZ);
        if (dx === 0) {
          this.cameraYaw = lerpAngle(this.cameraYaw, targetYaw, Math.min(1, dt * 6.5));
        }
        this.yaw = lerpAngle(this.yaw, targetYaw, Math.min(1, dt * 14));
      }
      if (dy === 0) {
        const toY = lockTargetPos.y - (this.position.y + 1.5);
        const closeBoost = horizDist < 26 ? (1 - horizDist / 26) * 0.16 : 0;
        const desiredPitch = Math.min(
          0.72,
          Math.max(-0.22, Math.atan2(toY, Math.max(4, horizDist)) * 0.65 + closeBoost)
        );
        this.cameraPitch += (desiredPitch - this.cameraPitch) * Math.min(1, dt * 5);
      }
    }

    // Movement input relative to cameraYaw
    let moveForward = 0;
    let moveRight = 0;
    if (this.input.isDown('KeyW') || this.input.isDown('ArrowUp')) moveForward += 1;
    if (this.input.isDown('KeyS') || this.input.isDown('ArrowDown')) moveForward -= 1;
    if (this.input.isDown('KeyD') || this.input.isDown('ArrowRight')) moveRight += 1;
    if (this.input.isDown('KeyA') || this.input.isDown('ArrowLeft')) moveRight -= 1;

    const camForward = this.tmpVecA.set(-Math.sin(this.cameraYaw), 0, -Math.cos(this.cameraYaw));
    const camRight = this.tmpVecB.set(Math.cos(this.cameraYaw), 0, -Math.sin(this.cameraYaw));

    const moveVec = this.tmpVecC
      .set(0, 0, 0)
      .addScaledVector(camForward, moveForward)
      .addScaledVector(camRight, moveRight);

    const hasMoveInput = moveVec.lengthSq() > 0.0001;
    if (hasMoveInput) {
      moveVec.normalize();
      if (!lockTargetPos) {
        const moveYaw = Math.atan2(-moveVec.x, -moveVec.z);
        this.yaw = lerpAngle(this.yaw, moveYaw, Math.min(1, dt * 12));
      }
    } else if (!lockTargetPos) {
      this.yaw = lerpAngle(this.yaw, this.cameraYaw, Math.min(1, dt * 5));
    }

    // Reflective Mana Barrier
    const blockHeld = this.input.isSecondaryBlockHeld() || this.input.isDown('KeyV');
    if (blockHeld) {
      if (!this.isBlocking) {
        this.isBlocking = true;
        this.blockElapsed = 0;
        this.events.emit('audio:play', { sfx: 'barrier' });
      } else {
        this.blockElapsed += dt;
      }
    } else {
      this.isBlocking = false;
      this.blockElapsed = 0;
    }

    // Flash Step (Shift)
    const shiftPressed =
      this.input.consumePress('ShiftLeft') || this.input.consumePress('ShiftRight');
    if (shiftPressed && !this.isDashing && this.dashCooldown <= 0 && this.stamina >= DASH_STAMINA_COST) {
      this.stamina -= DASH_STAMINA_COST;
      this.isDashing = true;
      this.dashRemaining = DASH_DURATION;
      this.dashCooldown = DASH_COOLDOWN;
      this.invulnRemaining = Math.max(this.invulnRemaining, DASH_INVULN);
      this.dashEmitAccum = 0;

      if (hasMoveInput) {
        this.dashDir.copy(moveVec);
      } else {
        this.dashDir.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      }

      this.events.emit('player:dash', {
        position: [this.position.x, this.position.y, this.position.z],
        yaw: this.yaw,
      });
      this.events.emit('audio:play', { sfx: 'dash' });
    }

    // Flight toggle (F) or double-tap Space mid-air
    if (this.input.consumePress('KeyF')) {
      this.toggleFlight();
    }

    const spacePressed = this.input.consumePress('Space');
    if (spacePressed) {
      if (this.isGrounded && !this.isFlying) {
        this.velocity.y = JUMP_VELOCITY;
        this.isGrounded = false;
      } else if (!this.isGrounded && !this.isFlying && this.stamina > 0) {
        this.isFlying = true;
        this.velocity.y = Math.max(0, this.velocity.y);
      }
    }

    // Stamina regen / flight drain
    if (this.isFlying) {
      this.stamina = Math.max(0, this.stamina - FLIGHT_STAMINA_PER_SEC * dt);
      if (this.stamina <= 0) {
        this.isFlying = false;
      }
    } else if (!this.isDashing) {
      this.stamina = Math.min(MAX_STAMINA, this.stamina + STAMINA_REGEN_PER_SEC * dt);
    }

    // Horizontal & vertical velocities
    if (this.isDashing) {
      this.dashRemaining -= dt;
      this.dashEmitAccum += dt;
      this.velocity.x = this.dashDir.x * DASH_SPEED;
      this.velocity.z = this.dashDir.z * DASH_SPEED;
      this.velocity.y = 0;

      if (this.dashEmitAccum >= DASH_EMIT_INTERVAL) {
        this.dashEmitAccum -= DASH_EMIT_INTERVAL;
        this.events.emit('player:dash', {
          position: [this.position.x, this.position.y, this.position.z],
          yaw: this.yaw,
        });
      }

      if (this.dashRemaining <= 0) {
        this.isDashing = false;
        this.dashRemaining = 0;
      }
    } else {
      const targetVx = hasMoveInput ? moveVec.x * MOVE_SPEED : 0;
      const targetVz = hasMoveInput ? moveVec.z * MOVE_SPEED : 0;
      const accel = this.isGrounded ? 18 : 10;
      const blend = Math.min(1, accel * dt);
      this.velocity.x += (targetVx - this.velocity.x) * blend;
      this.velocity.z += (targetVz - this.velocity.z) * blend;

      if (this.isFlying) {
        let targetVy = 0;
        if (this.input.isDown('Space')) targetVy += FLIGHT_VERTICAL_SPEED;
        if (
          this.input.isDown('ControlLeft') ||
          this.input.isDown('ControlRight') ||
          this.input.isDown('KeyX')
        ) {
          targetVy -= FLIGHT_VERTICAL_SPEED;
        }
        this.velocity.y += (targetVy - this.velocity.y) * Math.min(1, 10 * dt);
      } else {
        this.velocity.y -= GRAVITY * dt;
      }
    }

    // Integrate position + knockback
    this.position.x += (this.velocity.x + this.knockbackVel.x) * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += (this.velocity.z + this.knockbackVel.z) * dt;

    const kbDecay = Math.exp(-8 * dt);
    this.knockbackVel.multiplyScalar(kbDecay);

    // Clamp to arena boundary
    const maxR = Math.max(4, arenaRadius - 2);
    const distSq = this.position.x * this.position.x + this.position.z * this.position.z;
    if (distSq > maxR * maxR) {
      const dist = Math.sqrt(distSq);
      this.position.x = (this.position.x / dist) * maxR;
      this.position.z = (this.position.z / dist) * maxR;
    }

    // Ground & sky ceiling clamp
    const groundY = getGroundHeight(this.position.x, this.position.z);
    if (this.position.y <= groundY) {
      this.position.y = groundY;
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.isGrounded = true;
    } else {
      this.isGrounded = false;
      if (this.isFlying && this.position.y > groundY + MAX_FLIGHT_HEIGHT) {
        this.position.y = groundY + MAX_FLIGHT_HEIGHT;
        if (this.velocity.y > 0) this.velocity.y = 0;
      }
    }

    this.root.position.copy(this.position);
    this.visualRoot.rotation.y = this.yaw;

    this.updateAnimations(dt);
    this.root.updateMatrixWorld(true);
    this.updateCameraTransform(lockTargetPos, dt, getGroundHeight);
  }

  private updateAnimations(dt: number): void {
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const runFactor = Math.min(1, horizSpeed / MOVE_SPEED);
    const t = this.animElapsed;

    if (this.isGrounded && !this.isFlying) {
      const stride = Math.sin(t * 11) * 0.55 * runFactor;
      this.leftLegGroup.rotation.x = stride;
      this.rightLegGroup.rotation.x = -stride;
      this.leftArmGroup.rotation.x = -stride * 0.65;
    } else {
      this.leftLegGroup.rotation.x = -0.22;
      this.rightLegGroup.rotation.x = 0.14;
      this.leftArmGroup.rotation.x = -0.25;
    }

    // Casting arm animation
    if (this.castAnimTimer > 0) {
      this.castArmGroup.rotation.x = 1.35;
      this.palmRune.scale.setScalar(1.35);
    } else {
      const targetArmX = this.isBlocking ? 0.95 : 0.3 + runFactor * 0.25;
      this.castArmGroup.rotation.x += (targetArmX - this.castArmGroup.rotation.x) * Math.min(1, 14 * dt);
      this.palmRune.scale.setScalar(1.0);
    }
    this.palmRune.rotation.z += dt * 3.5;

    // Floating shoulder sigils bob
    this.sigilsGroup.position.y = 1.5 + Math.sin(t * 3.2) * 0.06;
    this.sigilsGroup.rotation.y = Math.sin(t * 1.6) * 0.18;

    // Dynamic cape ribbon sway
    this.capePivot.rotation.x = 0.18 + runFactor * 0.55 + Math.sin(t * 6.5) * 0.08;

    // Magic Flight thruster ring
    this.flightRing.visible = this.isFlying;
    if (this.isFlying) {
      this.flightRing.rotation.z += dt * 4.2;
      const pulse = 0.92 + 0.12 * Math.sin(t * 12);
      this.flightRing.scale.setScalar(pulse);
    }

    // Reflective Mana Barrier dome
    const showDome = this.isBlocking || this.parryFlashTimer > 0;
    this.barrierDome.visible = showDome;
    if (showDome) {
      this.barrierDome.rotation.y += dt * 1.8;
      if (this.parryFlashTimer > 0) {
        this.barrierMat.color.setHex(0xffe670);
        this.barrierMat.opacity = 0.95;
        this.barrierDome.scale.setScalar(1.22);
      } else {
        this.barrierMat.color.setHex(0x4beeff);
        this.barrierMat.opacity = 0.62;
        this.barrierDome.scale.setScalar(1.0);
      }
    }
  }

  private updateCameraTransform(
    lockTargetPos: THREE.Vector3 | null,
    _dt: number,
    getGroundHeight: (x: number, z: number) => number
  ): void {
    const distBehind = 5.5;
    const shoulderRight = 0.85;
    const baseHeight = 2.4;

    const cosP = Math.cos(this.cameraPitch);
    const sinP = Math.sin(this.cameraPitch);
    const sinY = Math.sin(this.cameraYaw);
    const cosY = Math.cos(this.cameraYaw);

    const lookDirX = -sinY * cosP;
    const lookDirY = sinP;
    const lookDirZ = -cosY * cosP;

    const rightX = cosY;
    const rightZ = -sinY;

    let camX = this.position.x - lookDirX * distBehind + rightX * shoulderRight;
    let camY = this.position.y + baseHeight - lookDirY * distBehind * 0.65;
    let camZ = this.position.z - lookDirZ * distBehind + rightZ * shoulderRight;

    const minCamY = getGroundHeight(camX, camZ) + 0.65;
    if (camY < minCamY) camY = minCamY;

    this.camera.position.set(camX, camY, camZ);

    if (lockTargetPos) {
      const lookX = this.position.x + (lockTargetPos.x - this.position.x) * 0.45;
      const lookY = this.position.y + 1.55 + (lockTargetPos.y - (this.position.y + 1.55)) * 0.42;
      const lookZ = this.position.z + (lockTargetPos.z - this.position.z) * 0.45;
      this.camera.lookAt(lookX, lookY, lookZ);
    } else {
      this.camera.lookAt(
        this.position.x + lookDirX * 14,
        this.position.y + 1.5 + lookDirY * 14,
        this.position.z + lookDirZ * 14
      );
    }
  }

  getSpellOrigin(out = new THREE.Vector3()): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    this.palmAnchor.getWorldPosition(out);
    return out;
  }

  getAimDirection(lockTargetPos: THREE.Vector3 | null, out = new THREE.Vector3()): THREE.Vector3 {
    if (lockTargetPos) {
      const origin = this.getSpellOrigin(this.tmpVecA);
      out.subVectors(lockTargetPos, origin);
      if (out.lengthSq() > 0.0001) {
        return out.normalize();
      }
    }

    const cosP = Math.cos(this.cameraPitch);
    out.set(
      -Math.sin(this.cameraYaw) * cosP,
      Math.sin(this.cameraPitch),
      -Math.cos(this.cameraYaw) * cosP
    );
    return out.normalize();
  }

  canCast(spellId: SpellId): boolean {
    if (!this.combatActive) return false;
    const cfg = SPELLS[spellId];
    return this.mp >= cfg.manaCost && this.cooldowns[spellId] <= 0;
  }

  consumeMpAndCooldown(spellId: SpellId): boolean {
    if (!this.canCast(spellId)) return false;
    const cfg = SPELLS[spellId];
    this.mp = Math.max(0, this.mp - cfg.manaCost);
    this.cooldowns[spellId] = cfg.cooldown;
    this.castAnimTimer = Math.max(0.26, cfg.castWindup);
    if (spellId === 'disintegration_beam') {
      this.activeBeamTime = cfg.duration;
    }
    return true;
  }

  toggleFlight(): void {
    if (this.isFlying) {
      this.isFlying = false;
      return;
    }
    if (this.stamina <= 0) return;
    this.isFlying = true;
    if (this.isGrounded) {
      this.position.y += 0.35;
      this.velocity.y = 4.5;
      this.isGrounded = false;
    } else {
      this.velocity.y = Math.max(0, this.velocity.y);
    }
  }

  applyDamage(
    amount: number,
    knockbackDir: THREE.Vector3,
    knockbackForce: number
  ): { taken: number; blocked: boolean; parried: boolean } {
    if (this.invulnRemaining > 0 || amount <= 0) {
      return { taken: 0, blocked: false, parried: false };
    }

    if (this.isBlocking) {
      if (this.blockElapsed <= PARRY_WINDOW_SEC) {
        this.mp = Math.min(MAX_MP, this.mp + PARRY_MP_RESTORE);
        this.invulnRemaining = Math.max(this.invulnRemaining, 0.35);
        this.parryFlashTimer = 0.35;
        return { taken: 0, blocked: true, parried: true };
      }

      const taken = amount * BLOCK_DAMAGE_MULTIPLIER;
      this.hp = Math.max(0, this.hp - taken);
      this.applyKnockback(knockbackDir, knockbackForce * 0.35);
      return { taken, blocked: true, parried: false };
    }

    this.hp = Math.max(0, this.hp - amount);
    this.invulnRemaining = 0.35;
    this.applyKnockback(knockbackDir, knockbackForce);
    return { taken: amount, blocked: false, parried: false };
  }

  private applyKnockback(dir: THREE.Vector3, force: number): void {
    if (force <= 0) return;
    const len = Math.hypot(dir.x, dir.z);
    if (len > 0.001) {
      this.knockbackVel.x += (dir.x / len) * force;
      this.knockbackVel.z += (dir.z / len) * force;
    }
  }

  getPosition(): THREE.Vector3 {
    return this.position.clone();
  }

  getRadius(): number {
    return PLAYER_RADIUS;
  }

  getSnapshot(): PlayerSnapshot {
    return {
      hp: this.hp,
      maxHp: MAX_HP,
      mp: this.mp,
      maxMp: MAX_MP,
      stamina: this.stamina,
      maxStamina: MAX_STAMINA,
      position: [this.position.x, this.position.y, this.position.z],
      velocity: [this.velocity.x, this.velocity.y, this.velocity.z],
      yaw: this.yaw,
      isFlying: this.isFlying,
      isDashing: this.isDashing,
      isBlocking: this.isBlocking,
      isGrounded: this.isGrounded,
      invulnRemaining: this.invulnRemaining,
      cooldowns: { ...this.cooldowns },
      activeBeamTime: this.activeBeamTime,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) {
        mesh.geometry.dispose();
      }
      const mat = (mesh as { material?: THREE.Material | THREE.Material[] }).material;
      if (mat) {
        const mats = Array.isArray(mat) ? mat : [mat];
        for (const m of mats) m.dispose();
      }
    });
    this.scene.remove(this.root);
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}
