// Pixel-art renderer at a fixed 640x360 internal resolution, scaled up crisply by CSS.
// Uses the original 2008 sprites (players, ball, GOAL card) on a redrawn stadium.

import type { AIDebug } from '../ai/BarbuAI';
import type { Match, MatchEvent, PlayerState } from '../engine/Match';
import { CENTER, FIELD, GOAL, H, PHYS, type Barbu, type Team, W, len } from '../engine/types';
import { drawText, drawTextCentered } from './pixelFont';

export const BARBU_COLORS: Record<Barbu, { main: string; dark: string; light: string; name: string }> = {
  blond: { main: '#ec2f3b', dark: '#8a1020', light: '#ffd75e', name: 'BARBU BLOND' },
  brun: { main: '#8f3be0', dark: '#3c1470', light: '#3f8cff', name: 'BARBU BRUN' },
};

interface Particle {
  kind: 'dust' | 'confetti' | 'spark';
  x: number; y: number; vx: number; vy: number;
  life: number; max: number; color: string; size: number;
}

export interface RenderOptions {
  labels: [string, string];
  /** AI overlay for one team, when the "AI view" toggle is on. */
  aiView: { team: Team; debug: AIDebug } | null;
}

const IMAGES = {
  'walk-blond': 'original/images/walk-blond.png',
  'walk-brun': 'original/images/walk-brun.png',
  ball: 'original/images/ball.png',
  goalCard: 'original/images/goal-card.png',
} as const;

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private img: Partial<Record<keyof typeof IMAGES, HTMLImageElement>> = {};
  private bg: HTMLCanvasElement | null = null;
  private particles: Particle[] = [];
  private shake = 0;
  private goalT = -1;
  private trail: { x: number; y: number }[] = [];
  private netRipple: [number, number] = [0, 0];
  private crowdHype = 0;
  private time = 0;

  constructor(private canvas: HTMLCanvasElement) {
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.ctx.imageSmoothingEnabled = false;
  }

  async load(): Promise<void> {
    await Promise.all(Object.entries(IMAGES).map(([k, src]) => new Promise<void>((res) => {
      const i = new Image();
      i.onload = () => { this.img[k as keyof typeof IMAGES] = i; res(); };
      i.onerror = () => res();
      i.src = src;
    })));
    this.bg = this.buildStadium();
  }

  /** Fit the canvas into `container` at 16:9, as large as possible. */
  fit(container: HTMLElement): void {
    const scale = Math.min(container.clientWidth / W, container.clientHeight / H);
    this.canvas.style.width = `${Math.floor(W * scale)}px`;
    this.canvas.style.height = `${Math.floor(H * scale)}px`;
  }

  /** CSS pixel → internal pixel. */
  toInternal(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * W, y: ((clientY - r.top) / r.height) * H };
  }

  // ---------- effects from match events ----------

  onEvents(m: Match, events: MatchEvent[]): void {
    for (const e of events) {
      switch (e.kind) {
        case 'kick':
          this.burst(e.at.x, e.at.y, 'dust', e.power > 400 ? 12 : 6, '#c9e8a0');
          if (e.power > 420) this.shake = Math.max(this.shake, 2);
          break;
        case 'post':
          this.burst(e.at.x, e.at.y, 'spark', 10, '#ffffff');
          this.shake = Math.max(this.shake, 3);
          break;
        case 'net':
          this.netRipple[e.at.x < CENTER.x ? 0 : 1] = 1;
          break;
        case 'goal':
          this.goalT = 0;
          this.shake = 6;
          this.crowdHype = 1;
          for (let i = 0; i < 90; i++) {
            const col = BARBU_COLORS[m.players[e.scorer].barbu];
            this.particles.push({
              kind: 'confetti', x: Math.random() * W, y: -10 - Math.random() * 80, vx: (Math.random() - 0.5) * 40, vy: 40 + Math.random() * 80,
              life: 0, max: 2.5 + Math.random(), color: [col.main, col.light, '#ffffff'][i % 3], size: 2,
            });
          }
          break;
        case 'bump':
          this.burst(e.at.x, e.at.y, 'dust', 5, '#d8f0b0');
          break;
        default:
          break;
      }
    }
    // Dust from sprinting turns.
    for (const p of m.players) {
      if (len(p.vel) > PHYS.player.maxSpeed * 0.8 && Math.random() < 0.08) this.burst(p.pos.x, p.pos.y + 3, 'dust', 1, '#b7d890');
    }
  }

  private burst(x: number, y: number, kind: Particle['kind'], n: number, color: string): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (kind === 'spark' ? 60 : 25) + Math.random() * (kind === 'spark' ? 120 : 40);
      this.particles.push({ kind, x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - (kind === 'dust' ? 15 : 0), life: 0, max: 0.3 + Math.random() * 0.35, color, size: kind === 'spark' ? 1 : 2 });
    }
  }

  // ---------- drawing ----------

  render(m: Match, dt: number, o: RenderOptions): void {
    this.time += dt;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.shake > 0) {
      ctx.translate(Math.round((Math.random() - 0.5) * this.shake), Math.round((Math.random() - 0.5) * this.shake));
      this.shake = Math.max(0, this.shake - dt * 20);
    }
    if (this.bg) ctx.drawImage(this.bg, 0, 0);
    this.drawCrowd();
    this.drawNets();
    if (o.aiView) this.drawAI(m, o.aiView.team, o.aiView.debug);

    // Ball trail on hard shots.
    const speed = len(m.ball.vel);
    this.trail.push({ ...m.ball.pos });
    if (this.trail.length > 6) this.trail.shift();
    if (speed > 330) {
      for (let i = 0; i < this.trail.length - 1; i++) {
        ctx.fillStyle = `rgba(255,255,255,${0.08 + i * 0.05})`;
        const t = this.trail[i];
        ctx.fillRect(Math.round(t.x - 4), Math.round(t.y - 4), 8, 8);
      }
    }

    // Shadows first, then players and ball back-to-front by y.
    for (const p of m.players) this.shadow(p.pos.x, p.pos.y + 2, 9, 3);
    this.shadow(m.ball.pos.x, m.ball.pos.y + 6, 7, 2);
    const items: { y: number; draw: () => void }[] = [
      ...m.players.map((p) => ({ y: p.pos.y, draw: () => this.drawPlayer(p, o.labels[p.team]) })),
      { y: m.ball.pos.y, draw: () => this.drawBall(m) },
    ];
    items.sort((a, b) => a.y - b.y).forEach((i) => i.draw());
    this.drawPosts();
    this.drawParticles(dt);

    if (m.state === 'kickoff' && Math.floor(this.time * 3) % 2 === 0) drawTextCentered(ctx, 'KICK OFF', CENTER.x, CENTER.y - 60, '#ffffff', 3, '#103010');
    this.drawGoalCard(dt);
    this.crowdHype = Math.max(0, this.crowdHype - dt * 0.4);
  }

  private shadow(x: number, y: number, rx: number, ry: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(0,30,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(Math.round(x), Math.round(y), rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawPlayer(p: PlayerState, label: string): void {
    const ctx = this.ctx;
    const sheet = this.img[p.barbu === 'blond' ? 'walk-blond' : 'walk-brun'];
    const col = BARBU_COLORS[p.barbu];
    const speed = len(p.vel);
    // Charge ring under the feet.
    if (p.charge >= 0) {
      const k = Math.min(1, p.charge / PHYS.kick.fullCharge);
      const full = k >= 1 && Math.floor(this.time * 12) % 2 === 0;
      ctx.strokeStyle = full ? '#ffffff' : col.light;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(Math.round(p.pos.x), Math.round(p.pos.y + 2), 6 + k * 8, 2 + k * 3, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Frame 0 = stride / kick, frame 1 = standing (as in the original sheet).
    const stride = speed > 15 && Math.floor(this.time / Math.max(0.07, 0.17 - speed / 1400)) % 2 === 0;
    const frame = p.sinceKick < 0.16 || stride ? 0 : 1;
    const flip = p.facing.x < -0.1;
    const x = Math.round(p.pos.x);
    const y = Math.round(p.pos.y + 4 - 43 - (speed > 15 && frame === 0 ? 1 : 0));
    if (sheet) {
      ctx.save();
      if (flip) { ctx.translate(x, 0); ctx.scale(-1, 1); ctx.drawImage(sheet, frame * 20, 0, 20, 43, -10, y, 20, 43); }
      else ctx.drawImage(sheet, frame * 20, 0, 20, 43, x - 10, y, 20, 43);
      ctx.restore();
    } else {
      ctx.fillStyle = col.main;
      ctx.fillRect(x - 6, y + 12, 12, 26);
    }
    // Name tag.
    drawTextCentered(ctx, label, x, y - 9, col.light, 1, '#000000');
    ctx.fillStyle = col.light;
    ctx.fillRect(x - 1, y - 3, 3, 1);
    ctx.fillRect(x, y - 2, 1, 1);
  }

  private drawBall(m: Match): void {
    const ctx = this.ctx;
    const b = m.ball.pos;
    const img = this.img.ball;
    // Quantised spin keeps the pixel art crisp.
    const a = Math.round(m.ball.spin / (Math.PI / 4)) * (Math.PI / 4);
    ctx.save();
    ctx.translate(Math.round(b.x), Math.round(b.y));
    ctx.rotate(a);
    if (img) ctx.drawImage(img, -10, -10, 20, 20);
    else { ctx.fillStyle = '#fff'; ctx.fillRect(-8, -8, 16, 16); }
    ctx.restore();
  }

  private drawCrowd(): void {
    // Animated heads in the stand; they jump when a goal goes in.
    const ctx = this.ctx;
    const cols = ['#e8c39e', '#c68c5d', '#8d5a3b', '#f2d3b3', '#5b3a29'];
    const shirts = ['#ec2f3b', '#8f3be0', '#ffffff', '#3f8cff', '#ffd75e', '#2a2a2a'];
    for (let row = 0; row < 4; row++) {
      for (let i = 0; i < 80; i++) {
        const x = 4 + i * 8 + (row % 2) * 4;
        const seed = (i * 7 + row * 13) % 17;
        const jump = this.crowdHype > 0 ? Math.max(0, Math.sin(this.time * 14 + seed)) * 3 * this.crowdHype : (Math.sin(this.time * 2 + seed) > 0.97 ? 1 : 0);
        const y = 8 + row * 11 - Math.round(jump);
        ctx.fillStyle = shirts[(i + row * 3) % shirts.length];
        ctx.fillRect(x - 2, y + 4, 5, 4);
        ctx.fillStyle = cols[seed % cols.length];
        ctx.fillRect(x - 1, y, 3, 4);
      }
    }
  }

  private drawNets(): void {
    const ctx = this.ctx;
    const top = CENTER.y - GOAL.halfMouth;
    const h = GOAL.halfMouth * 2;
    for (const side of [0, 1] as const) {
      const x0 = side === 0 ? FIELD.left - GOAL.depth : FIELD.right;
      const ripple = this.netRipple[side];
      this.netRipple[side] = Math.max(0, ripple - 0.05);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(x0, top, GOAL.depth, h);
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      for (let y = top; y <= top + h; y += 4) {
        const off = Math.round(Math.sin(y * 0.3 + this.time * 30) * 2 * ripple);
        ctx.fillRect(x0 + off, y, GOAL.depth, 1);
      }
      for (let x = x0; x <= x0 + GOAL.depth; x += 4) ctx.fillRect(x, top, 1, h);
    }
  }

  private drawPosts(): void {
    const ctx = this.ctx;
    const top = CENTER.y - GOAL.halfMouth;
    const bot = CENTER.y + GOAL.halfMouth;
    for (const x of [FIELD.left, FIELD.right]) {
      const back = x === FIELD.left ? x - GOAL.depth : x + GOAL.depth;
      ctx.fillStyle = '#dfe7ea';
      // Side frames (top-down view of the goal) and the posts.
      ctx.fillRect(Math.min(x, back), top - 1, GOAL.depth, 2);
      ctx.fillRect(Math.min(x, back), bot - 1, GOAL.depth, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x - 2, top - 3, 5, 5);
      ctx.fillRect(x - 2, bot - 3, 5, 5);
    }
  }

  private drawParticles(dt: number): void {
    const ctx = this.ctx;
    for (const p of this.particles) {
      p.life += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'confetti') { p.vx += Math.sin(this.time * 5 + p.y) * 20 * dt; }
      else { p.vx *= 1 - dt * 4; p.vy *= 1 - dt * 4; }
      ctx.globalAlpha = Math.max(0, 1 - p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
    }
    ctx.globalAlpha = 1;
    this.particles = this.particles.filter((p) => p.life < p.max);
  }

  private drawGoalCard(dt: number): void {
    if (this.goalT < 0) return;
    this.goalT += dt;
    if (this.goalT > 2.3) { this.goalT = -1; return; }
    const img = this.img.goalCard;
    if (!img) return;
    const ctx = this.ctx;
    // Pop in with an overshoot, hold, then drop out.
    const t = this.goalT;
    const s = t < 0.25 ? 2 * (t / 0.25) * 1.15 : t < 0.4 ? 2.3 - (t - 0.25) * 2 : 2;
    const w = Math.round(100 * s / 2) * 2;
    const h = Math.round(80 * s / 2) * 2;
    const y = t > 1.9 ? (t - 1.9) * 500 : 0;
    ctx.drawImage(img, Math.round(CENTER.x - w / 2), Math.round(CENTER.y - h / 2 - 10 + y), w, h);
  }

  /** What the AI is thinking: predicted ball path, planned meeting point, target, aim and mode. */
  private drawAI(m: Match, team: Team, d: AIDebug): void {
    const ctx = this.ctx;
    const col = BARBU_COLORS[m.players[team].barbu].light;
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    for (const p of d.path) ctx.fillRect(Math.round(p.x) - 1, Math.round(p.y) - 1, 2, 2);
    if (d.intercept) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      const { x, y } = d.intercept;
      ctx.beginPath();
      ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5);
      ctx.stroke();
    }
    if (d.aim && (d.mode === 'attack' || d.mode === 'shoot' || d.mode === 'dribble' || d.mode === 'clear')) {
      ctx.strokeStyle = col;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(m.ball.pos.x, m.ball.pos.y);
      ctx.lineTo(d.aim.x, d.aim.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = col;
    ctx.beginPath();
    ctx.arc(Math.round(d.target.x), Math.round(d.target.y), 6, 0, Math.PI * 2);
    ctx.stroke();
    const me = m.players[team].pos;
    const label = d.mode.toUpperCase();
    drawTextCentered(ctx, label, me.x, me.y + 10, col, 1, '#000000');
    const race = Number.isFinite(d.myT) && Number.isFinite(d.oppT) ? `${d.myT.toFixed(1)}S VS ${d.oppT.toFixed(1)}S` : '';
    if (race) drawTextCentered(ctx, race, me.x, me.y + 17, '#ffffff', 1, '#000000');
  }

  // ---------- static stadium ----------

  private buildStadium(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    // Stand.
    g.fillStyle = '#1b1f2e';
    g.fillRect(0, 0, W, FIELD.top - 8);
    for (let row = 0; row < 4; row++) {
      g.fillStyle = row % 2 ? '#232a3d' : '#2a3149';
      g.fillRect(0, 6 + row * 11 + 7, W, 4);
    }
    // Surround (grass outside the boards).
    g.fillStyle = '#2f7d32';
    g.fillRect(0, FIELD.top - 8, W, H - FIELD.top + 8);
    // Mowed stripes.
    for (let x = FIELD.left, i = 0; x < FIELD.right; x += 40, i++) {
      g.fillStyle = i % 2 ? '#3f9a3f' : '#46a646';
      g.fillRect(x, FIELD.top, Math.min(40, FIELD.right - x), FIELD.bottom - FIELD.top);
    }
    // Grass speckle.
    for (let i = 0; i < 1400; i++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
      g.fillRect(FIELD.left + Math.random() * (FIELD.right - FIELD.left), FIELD.top + Math.random() * (FIELD.bottom - FIELD.top), 1, 1);
    }
    // Lines.
    g.fillStyle = '#f2f7ee';
    const line = (x: number, y: number, w: number, h: number) => g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    const box = (x: number, y: number, w: number, h: number) => { line(x, y, w, 2); line(x, y + h - 2, w, 2); line(x, y, 2, h); line(x + w - 2, y, 2, h); };
    box(FIELD.left, FIELD.top, FIELD.right - FIELD.left, FIELD.bottom - FIELD.top);
    line(CENTER.x - 1, FIELD.top, 2, FIELD.bottom - FIELD.top);
    g.strokeStyle = '#f2f7ee';
    g.lineWidth = 2;
    g.beginPath(); g.arc(CENTER.x, CENTER.y, 42, 0, Math.PI * 2); g.stroke();
    line(CENTER.x - 2, CENTER.y - 2, 4, 4);
    const pen = { d: 78, h: 176 };
    const six = { d: 28, h: 112 };
    box(FIELD.left, CENTER.y - pen.h / 2, pen.d, pen.h);
    box(FIELD.right - pen.d, CENTER.y - pen.h / 2, pen.d, pen.h);
    box(FIELD.left, CENTER.y - six.h / 2, six.d, six.h);
    box(FIELD.right - six.d, CENTER.y - six.h / 2, six.d, six.h);
    line(FIELD.left + 58, CENTER.y - 1, 3, 3);
    line(FIELD.right - 61, CENTER.y - 1, 3, 3);
    // Boards (the ball bounces off these, as in the original).
    const board = (x: number, y: number, w: number, h: number, vertical: boolean) => {
      g.fillStyle = '#e9edf2';
      g.fillRect(x, y, w, h);
      g.fillStyle = '#1f4fa8';
      g.fillRect(x + (vertical ? 1 : 0), y + (vertical ? 0 : 1), vertical ? w - 2 : w, vertical ? h : h - 2);
    };
    board(0, FIELD.top - 8, W, 7, false);
    board(0, FIELD.bottom + 1, W, 7, false);
    const top = CENTER.y - GOAL.halfMouth;
    const bot = CENTER.y + GOAL.halfMouth;
    board(FIELD.left - 7, FIELD.top - 1, 6, top - FIELD.top + 1, true);
    board(FIELD.left - 7, bot, 6, FIELD.bottom - bot + 1, true);
    board(FIELD.right + 1, FIELD.top - 1, 6, top - FIELD.top + 1, true);
    board(FIELD.right + 1, bot, 6, FIELD.bottom - bot + 1, true);
    for (let x = 30; x < W - 60; x += 150) {
      drawText(g, 'ARKACORP', x, FIELD.top - 7, '#ffd75e');
      drawText(g, 'BARBU DENT BLEU', x + 50, FIELD.top - 7, '#ffffff');
      drawText(g, 'SOCCER 2026', x + 20, FIELD.bottom + 2, '#ffffff');
      drawText(g, 'ARKACORP', x + 90, FIELD.bottom + 2, '#ffd75e');
    }
    return c;
  }
}
