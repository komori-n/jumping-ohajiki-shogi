import { Vector3, type PerspectiveCamera } from 'three';

export type PopupStyle = 'ko' | 'flip' | 'combo' | 'info' | 'danger';

/** Big animated DOM text bursts, optionally anchored to a world position. */
export class Popups {
  constructor(
    private readonly layer: HTMLElement,
    private readonly camera: PerspectiveCamera,
  ) {}

  show(text: string, style: PopupStyle, at?: Vector3, delayMs = 0): void {
    window.setTimeout(() => {
      const el = document.createElement('div');
      el.className = `popup popup-${style}`;
      el.textContent = text;
      if (at) {
        const p = at.clone().project(this.camera);
        const x = (p.x * 0.5 + 0.5) * 100;
        const y = (-p.y * 0.5 + 0.5) * 100;
        el.style.left = `${Math.min(88, Math.max(12, x))}%`;
        el.style.top = `${Math.min(85, Math.max(12, y - 6))}%`;
      } else {
        el.style.left = '50%';
        el.style.top = '38%';
      }
      el.style.setProperty('--tilt', `${(Math.random() - 0.5) * 16}deg`);
      this.layer.appendChild(el);
      el.addEventListener('animationend', () => el.remove());
    }, delayMs);
  }

  /** Screen flash overlay. */
  flash(color: string): void {
    const el = document.createElement('div');
    el.className = 'flash';
    el.style.background = color;
    this.layer.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
  }
}
