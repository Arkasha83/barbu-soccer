// Keyboard, gamepad and touch input, turned into PlayerInput per local player.
//   1 player: WASD or arrows to move, Space / Enter / J to kick, gamepad 1, or touch.
//   2 players: P1 = WASD + Space (or gamepad 1), P2 = arrows + Enter (or gamepad 2).

import type { PlayerInput } from '../engine/types';

const P1 = { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], kick: ['Space', 'KeyF', 'KeyJ'] };
const P2 = { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'], kick: ['Enter', 'NumpadEnter', 'Numpad0', 'Slash', 'ShiftRight'] };
const GAME_KEYS = new Set([...Object.values(P1).flat(), ...Object.values(P2).flat()]);

type Keymap = typeof P1;

export class Input {
  private down = new Set<string>();
  private touch = { active: false, id: -1, ox: 0, oy: 0, x: 0, y: 0, kick: false, kickId: -1 };
  /** Set when any touch happens, so the UI can show the on-screen controls. */
  usedTouch = false;
  onPause: () => void = () => {};
  onToggleAI: () => void = () => {};

  constructor(private stage: HTMLElement, private stick: HTMLElement, private kickBtn: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      if (e.code === 'Escape' || e.code === 'KeyP') this.onPause();
      if (e.code === 'KeyV' || e.code === 'Backquote') this.onToggleAI();
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());
    this.bindTouch();
  }

  private bindTouch(): void {
    const opts = { passive: false } as const;
    this.stage.addEventListener('touchstart', (e) => {
      this.usedTouch = true;
      document.body.classList.add('touch');
      for (const t of Array.from(e.changedTouches)) {
        const onKick = (t.target as HTMLElement).closest('.touch-kick');
        if (onKick) { this.touch.kick = true; this.touch.kickId = t.identifier; this.kickBtn.classList.add('down'); continue; }
        if (!this.touch.active && t.clientX < window.innerWidth * 0.6) {
          Object.assign(this.touch, { active: true, id: t.identifier, ox: t.clientX, oy: t.clientY, x: t.clientX, y: t.clientY });
          this.stick.style.left = `${t.clientX}px`;
          this.stick.style.top = `${t.clientY}px`;
          this.stick.classList.add('on');
        }
      }
      if ((e.target as HTMLElement).closest('.stage')) e.preventDefault();
    }, opts);
    this.stage.addEventListener('touchmove', (e) => {
      for (const t of Array.from(e.changedTouches)) if (t.identifier === this.touch.id) { this.touch.x = t.clientX; this.touch.y = t.clientY; }
      const knob = this.stick.firstElementChild as HTMLElement | null;
      if (knob) {
        const dx = Math.max(-40, Math.min(40, this.touch.x - this.touch.ox));
        const dy = Math.max(-40, Math.min(40, this.touch.y - this.touch.oy));
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
      }
      e.preventDefault();
    }, opts);
    const end = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === this.touch.id) { this.touch.active = false; this.touch.id = -1; this.stick.classList.remove('on'); }
        if (t.identifier === this.touch.kickId) { this.touch.kick = false; this.touch.kickId = -1; this.kickBtn.classList.remove('down'); }
      }
    };
    this.stage.addEventListener('touchend', end);
    this.stage.addEventListener('touchcancel', end);
  }

  private keys(map: Keymap): PlayerInput {
    const has = (codes: string[]) => codes.some((c) => this.down.has(c));
    return {
      mx: (has(map.right) ? 1 : 0) - (has(map.left) ? 1 : 0),
      my: (has(map.down) ? 1 : 0) - (has(map.up) ? 1 : 0),
      kick: has(map.kick),
    };
  }

  private pad(index: number): PlayerInput | null {
    const p = navigator.getGamepads?.()[index];
    if (!p) return null;
    let mx = p.axes[0] ?? 0;
    let my = p.axes[1] ?? 0;
    if (Math.hypot(mx, my) < 0.2) { mx = 0; my = 0; }
    const b = (i: number) => !!p.buttons[i]?.pressed;
    if (b(14)) mx = -1; if (b(15)) mx = 1; if (b(12)) my = -1; if (b(13)) my = 1;
    return { mx, my, kick: b(0) || b(1) || b(2) || b(7) };
  }

  private touchInput(): PlayerInput {
    let mx = 0;
    let my = 0;
    if (this.touch.active) {
      const dx = this.touch.x - this.touch.ox;
      const dy = this.touch.y - this.touch.oy;
      const d = Math.hypot(dx, dy);
      if (d > 8) { const k = Math.min(1, d / 40); mx = (dx / d) * k; my = (dy / d) * k; }
    }
    return { mx, my, kick: this.touch.kick };
  }

  private static merge(...ins: (PlayerInput | null)[]): PlayerInput {
    const out = { mx: 0, my: 0, kick: false };
    for (const i of ins) if (i) { out.mx += i.mx; out.my += i.my; out.kick ||= i.kick; }
    return out;
  }

  /** Input for local player `slot` (0 or 1) given how many humans are playing. */
  read(slot: 0 | 1, humans: 1 | 2): PlayerInput {
    if (humans === 1) return Input.merge(this.keys(P1), this.keys(P2), this.pad(0), this.touchInput());
    return slot === 0 ? Input.merge(this.keys(P1), this.pad(0)) : Input.merge(this.keys(P2), this.pad(1));
  }

  /** True while any "confirm" key is down (used to start from menus). */
  anyKick(): boolean {
    return [...P1.kick, ...P2.kick].some((c) => this.down.has(c));
  }
}
