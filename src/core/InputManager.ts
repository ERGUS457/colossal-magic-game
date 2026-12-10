import type { EventBus } from './EventBus';

const PREVENT_DEFAULT_CODES = new Set<string>([
  'Tab',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

export class InputManager {
  private readonly domElement: HTMLElement;
  private readonly events: EventBus;
  private readonly downCodes = new Set<string>();
  private readonly pressedCodes = new Set<string>();

  private primaryFireHeld = false;
  private secondaryBlockHeld = false;
  private isDraggingLook = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private mouseDx = 0;
  private mouseDy = 0;
  private disposed = false;

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (PREVENT_DEFAULT_CODES.has(e.code)) {
      e.preventDefault?.();
    }
    if (!this.downCodes.has(e.code)) {
      this.pressedCodes.add(e.code);
    }
    this.downCodes.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.downCodes.delete(e.code);
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.primaryFireHeld = true;
      this.downCodes.add('Mouse0');
      this.pressedCodes.add('Mouse0');
      if (!this.isPointerLocked()) {
        this.isDraggingLook = true;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      }
    } else if (e.button === 1) {
      e.preventDefault?.();
      this.downCodes.add('Mouse1');
      this.pressedCodes.add('Mouse1');
    } else if (e.button === 2) {
      this.secondaryBlockHeld = true;
      this.downCodes.add('Mouse2');
      this.pressedCodes.add('Mouse2');
    }
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.primaryFireHeld = false;
      this.isDraggingLook = false;
      this.downCodes.delete('Mouse0');
    } else if (e.button === 1) {
      this.downCodes.delete('Mouse1');
    } else if (e.button === 2) {
      this.secondaryBlockHeld = false;
      this.downCodes.delete('Mouse2');
    }
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (this.isPointerLocked()) {
      this.mouseDx += e.movementX || 0;
      this.mouseDy += e.movementY || 0;
      return;
    }

    if (this.isDraggingLook) {
      const dx =
        typeof e.movementX === 'number' && e.movementX !== 0
          ? e.movementX
          : e.clientX - this.lastMouseX;
      const dy =
        typeof e.movementY === 'number' && e.movementY !== 0
          ? e.movementY
          : e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.mouseDx += dx || 0;
      this.mouseDy += dy || 0;
    }
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault?.();
  };

  private readonly onBlur = (): void => {
    this.resetAllInputs();
  };

  private readonly onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden) {
      this.resetAllInputs();
    }
  };

  constructor(domElement: HTMLElement, events: EventBus) {
    this.domElement = domElement;
    this.events = events;
    void this.events;

    this.domElement.addEventListener?.('mousedown', this.onMouseDown as EventListener);
    this.domElement.addEventListener?.('contextmenu', this.onContextMenu as EventListener);

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
      window.addEventListener('mouseup', this.onMouseUp);
      window.addEventListener('mousemove', this.onMouseMove);
      window.addEventListener('blur', this.onBlur);
    } else {
      this.domElement.addEventListener?.('keydown', this.onKeyDown as EventListener);
      this.domElement.addEventListener?.('keyup', this.onKeyUp as EventListener);
      this.domElement.addEventListener?.('mouseup', this.onMouseUp as EventListener);
      this.domElement.addEventListener?.('mousemove', this.onMouseMove as EventListener);
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  private isPointerLocked(): boolean {
    return typeof document !== 'undefined' && document.pointerLockElement === this.domElement;
  }

  private resetAllInputs(): void {
    this.downCodes.clear();
    this.pressedCodes.clear();
    this.primaryFireHeld = false;
    this.secondaryBlockHeld = false;
    this.isDraggingLook = false;
    this.mouseDx = 0;
    this.mouseDy = 0;
  }

  isDown(code: string): boolean {
    return this.downCodes.has(code);
  }

  consumePress(code: string): boolean {
    if (!this.pressedCodes.has(code)) {
      return false;
    }
    this.pressedCodes.delete(code);
    return true;
  }

  consumeMouseLook(): { dx: number; dy: number } {
    const dx = this.mouseDx;
    const dy = this.mouseDy;
    this.mouseDx = 0;
    this.mouseDy = 0;
    return { dx, dy };
  }

  isPrimaryFireHeld(): boolean {
    return this.primaryFireHeld;
  }

  isSecondaryBlockHeld(): boolean {
    return this.secondaryBlockHeld;
  }

  requestPointerLock(): void {
    if (this.disposed) return;
    try {
      Promise.resolve(this.domElement.requestPointerLock?.()).catch(() => {});
    } catch {
      // Ignore pointer lock errors in headless or restricted contexts
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetAllInputs();

    this.domElement.removeEventListener?.('mousedown', this.onMouseDown as EventListener);
    this.domElement.removeEventListener?.('contextmenu', this.onContextMenu as EventListener);

    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
      window.removeEventListener('keyup', this.onKeyUp);
      window.removeEventListener('mouseup', this.onMouseUp);
      window.removeEventListener('mousemove', this.onMouseMove);
      window.removeEventListener('blur', this.onBlur);
    } else {
      this.domElement.removeEventListener?.('keydown', this.onKeyDown as EventListener);
      this.domElement.removeEventListener?.('keyup', this.onKeyUp as EventListener);
      this.domElement.removeEventListener?.('mouseup', this.onMouseUp as EventListener);
      this.domElement.removeEventListener?.('mousemove', this.onMouseMove as EventListener);
    }

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
  }
}
