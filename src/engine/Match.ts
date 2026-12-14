// One 1-v-1 match: fixed-step simulation of two players and a ball, kickoffs, goals and
// full time. Controllers (keyboard, gamepad, touch, AI) only ever supply PlayerInput.

import { type BallEvent, type BallState, ballInGoal, clampToField, inputDir, stepBall } from './physics';
import {
  type Barbu, CENTER, FIELD, GOAL, MATCH, PHYS, type PlayerInput, type Team, type Vec,
  clamp, dist, dot, len, norm, sub,
} from './types';

export interface PlayerState {
  team: Team;
  barbu: Barbu;
  pos: Vec;
  vel: Vec;
  /** Unit vector the player faces (last movement direction). */
  facing: Vec;
  /** Seconds the kick button has been held; -1 when not held. */
  charge: number;
  kickHeld: boolean;
  kickCooldown: number;
  /** A released kick waiting for the ball to come in reach. */
  pending: { power: number; ttl: number } | null;
  /** Top speed multiplier (AI difficulty can lower it). */
  speedScale: number;
  /** Seconds since this player last touched the ball (for sound throttling and stats). */
  sinceTouch: number;
  /** Animation: seconds since the last kick (for the leg-out frame). */
  sinceKick: number;
}

export type MatchState = 'kickoff' | 'play' | 'goal' | 'fulltime';

export type MatchEvent =
  | BallEvent
  | { kind: 'kick'; team: Team; power: number; at: Vec }
  | { kind: 'whiff'; team: Team }
  | { kind: 'touch'; team: Team; speed: number; at: Vec }
  | { kind: 'bump'; speed: number; at: Vec }
  | { kind: 'goal'; scorer: Team; ownGoal: boolean; at: Vec }
  | { kind: 'whistle' }
  | { kind: 'fulltime'; winner: Team | null };

export interface MatchStats {
  shots: [number, number];
  onTarget: [number, number];
  /** Seconds each team was the last to touch the ball while in play. */
  possession: [number, number];
  topSpeed: number;
}

export interface MatchOptions {
  duration?: number;
  barbus?: [Barbu, Barbu];
}

export class Match {
  players: [PlayerState, PlayerState];
  ball: BallState & { lastTouch: Team | null; spin: number };
  score: [number, number] = [0, 0];
  state: MatchState = 'kickoff';
  stateT: number = MATCH.kickoffPause;
  /** Seconds of play elapsed (stops during kickoffs and goal celebrations). */
  elapsed = 0;
  readonly duration: number;
  stats: MatchStats = { shots: [0, 0], onTarget: [0, 0], possession: [0, 0], topSpeed: 0 };
  /** Events produced by the last step(); the renderer and audio consume them. */
  events: MatchEvent[] = [];
  /** Which team kicks off next (the side that conceded). */
  private kickoffTeam: Team = 0;
  lastScorer: Team | null = null;

  constructor(opts: MatchOptions = {}) {
    this.duration = opts.duration ?? MATCH.duration;
    const [b0, b1] = opts.barbus ?? ['blond', 'brun'];
    this.players = [Match.newPlayer(0, b0), Match.newPlayer(1, b1)];
    this.ball = { pos: { ...CENTER }, vel: { x: 0, y: 0 }, lastTouch: null, spin: 0 };
    this.resetPositions();
    this.events.push({ kind: 'whistle' });
  }

  private static newPlayer(team: Team, barbu: Barbu): PlayerState {
    return {
      team, barbu, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, facing: { x: team === 0 ? 1 : -1, y: 0 },
      charge: -1, kickHeld: false, kickCooldown: 0, pending: null, speedScale: 1, sinceTouch: 9, sinceKick: 9,
    };
  }

  /** Minute shown on the scoreboard, 0..90. */
  get minute(): number {
    return Math.min(90, Math.floor((this.elapsed / this.duration) * 90));
  }

  get timeLeft(): number {
    return Math.max(0, this.duration - this.elapsed);
  }

  resetPositions(): void {
    const off = 78;
    const [a, b] = this.players;
    a.pos = { x: CENTER.x - off, y: CENTER.y };
    b.pos = { x: CENTER.x + off, y: CENTER.y };
    for (const p of this.players) {
      p.vel = { x: 0, y: 0 };
      p.facing = { x: p.team === 0 ? 1 : -1, y: 0 };
      p.charge = -1;
      p.pending = null;
      p.kickCooldown = 0;
    }
    // The side that conceded starts a step closer to the ball.
    const k = this.players[this.kickoffTeam];
    k.pos.x += k.team === 0 ? 30 : -30;
    this.ball.pos = { ...CENTER };
    this.ball.vel = { x: 0, y: 0 };
    this.ball.spin = 0;
  }

  /** Advance one fixed step (PHYS.dt). */
  step(inputs: [PlayerInput, PlayerInput]): void {
    const dt = PHYS.dt;
    this.events = [];
    this.stateT -= dt;
    switch (this.state) {
      case 'kickoff':
        // Everyone holds position until the whistle.
        for (const p of this.players) this.trackKickButton(p, inputs[p.team], dt, false);
        if (this.stateT <= 0) { this.state = 'play'; this.events.push({ kind: 'whistle' }); }
        return;
      case 'play':
        this.elapsed += dt;
        this.simulate(inputs, dt);
        if (this.ball.lastTouch !== null) this.stats.possession[this.ball.lastTouch] += dt;
        {
          const g = ballInGoal(this.ball);
          if (g !== null) {
            const scorer: Team = g === 0 ? 1 : 0;
            this.score[scorer]++;
            this.lastScorer = scorer;
            this.kickoffTeam = g === 0 ? 0 : 1;
            this.events.push({ kind: 'goal', scorer, ownGoal: this.ball.lastTouch !== null && this.ball.lastTouch !== scorer, at: { ...this.ball.pos } });
            this.state = 'goal';
            this.stateT = MATCH.goalPause;
            return;
          }
        }
        if (this.elapsed >= this.duration) {
          this.state = 'fulltime';
          const [a, b] = this.score;
          this.events.push({ kind: 'fulltime', winner: a === b ? null : a > b ? 0 : 1 });
        }
        return;
      case 'goal':
        // Players can celebrate; the ball settles in the net.
        this.simulate(inputs, dt, false);
        if (this.stateT <= 0) {
          if (this.elapsed >= this.duration) {
            this.state = 'fulltime';
            const [a, b] = this.score;
            this.events.push({ kind: 'fulltime', winner: a === b ? null : a > b ? 0 : 1 });
            return;
          }
          this.resetPositions();
          this.state = 'kickoff';
          this.stateT = MATCH.kickoffPause;
          this.events.push({ kind: 'whistle' });
        }
        return;
      case 'fulltime':
        return;
    }
  }

  private simulate(inputs: [PlayerInput, PlayerInput], dt: number, ballLive = true): void {
    for (const p of this.players) this.movePlayer(p, inputs[p.team], dt);
    this.separatePlayers();
    const ballEvents: BallEvent[] = [];
    stepBall(this.ball, dt, ballEvents);
    this.events.push(...ballEvents);
    if (ballLive) for (const p of this.players) { this.touchBall(p); this.tryKick(p, dt); }
    this.ball.spin += (this.ball.vel.x / PHYS.ball.radius) * dt;
    this.stats.topSpeed = Math.max(this.stats.topSpeed, len(this.ball.vel));
  }

  private movePlayer(p: PlayerState, inp: PlayerInput, dt: number): void {
    const P = PHYS.player;
    p.sinceTouch += dt;
    p.sinceKick += dt;
    p.kickCooldown = Math.max(0, p.kickCooldown - dt);
    this.trackKickButton(p, inp, dt, true);
    const d = inputDir(inp.mx, inp.my);
    const top = P.maxSpeed * p.speedScale * (p.charge >= 0 ? P.chargeSlow : 1);
    const want = { x: d.x * top, y: d.y * top };
    const moving = d.x !== 0 || d.y !== 0;
    const dvx = want.x - p.vel.x;
    const dvy = want.y - p.vel.y;
    const dl = Math.hypot(dvx, dvy);
    const lim = (moving ? P.accel : P.brake) * dt;
    if (dl > lim) { p.vel.x += (dvx / dl) * lim; p.vel.y += (dvy / dl) * lim; }
    else { p.vel.x = want.x; p.vel.y = want.y; }
    if (moving) p.facing = norm(d);
    p.pos.x += p.vel.x * dt;
    p.pos.y += p.vel.y * dt;
    const before = { ...p.pos };
    clampToField(p.pos);
    if (p.pos.x !== before.x) p.vel.x = 0;
    if (p.pos.y !== before.y) p.vel.y = 0;
  }

  /** Charge while held; on release queue a kick (pass if tapped, power shot if held). */
  private trackKickButton(p: PlayerState, inp: PlayerInput, dt: number, live: boolean): void {
    const K = PHYS.kick;
    if (inp.kick) {
      if (!p.kickHeld) p.charge = 0;
      else if (p.charge >= 0) p.charge = Math.min(K.fullCharge, p.charge + dt);
    } else if (p.kickHeld && p.charge >= 0) {
      if (live) {
        const t = clamp((p.charge - 0.08) / (K.fullCharge - 0.08), 0, 1);
        p.pending = { power: K.minPower + (K.maxPower - K.minPower) * t, ttl: K.buffer };
      }
      p.charge = -1;
    }
    p.kickHeld = inp.kick;
  }

  private tryKick(p: PlayerState, dt: number): void {
    if (!p.pending) return;
    const b = this.ball;
    const d = dist(p.pos, b.pos);
    if (p.kickCooldown <= 0 && d <= PHYS.player.reach) {
      // Aim mostly where the player faces, nudged toward the ball so off-centre contacts feel natural.
      const toBall = norm(sub(b.pos, p.pos));
      const dir = norm({ x: p.facing.x * 0.85 + toBall.x * 0.15, y: p.facing.y * 0.85 + toBall.y * 0.15 });
      const power = p.pending.power;
      b.vel = { x: dir.x * power + b.vel.x * 0.1, y: dir.y * power + b.vel.y * 0.1 };
      // Lift the ball clear of the kicker so the follow-through cannot re-touch it.
      const clear = PHYS.player.radius + PHYS.ball.radius + 1;
      if (d < clear) { b.pos.x = p.pos.x + toBall.x * clear; b.pos.y = p.pos.y + toBall.y * clear; }
      b.lastTouch = p.team;
      p.kickCooldown = PHYS.kick.cooldown;
      p.pending = null;
      p.sinceKick = 0;
      p.sinceTouch = 0;
      this.events.push({ kind: 'kick', team: p.team, power, at: { ...b.pos } });
      this.countShot(p.team, dir, power);
      return;
    }
    p.pending.ttl -= dt;
    if (p.pending.ttl <= 0) {
      p.pending = null;
      p.sinceKick = 0;
      this.events.push({ kind: 'whiff', team: p.team });
    }
  }

  /** A kick toward the opponent's goal line that would cross it inside (or near) the mouth. */
  private countShot(team: Team, dir: { x: number; y: number }, power: number): void {
    const goalX = team === 0 ? FIELD.right : FIELD.left;
    if (power < 300 || Math.sign(goalX - this.ball.pos.x) !== Math.sign(dir.x) || Math.abs(dir.x) < 0.2) return;
    const t = (goalX - this.ball.pos.x) / dir.x;
    const y = this.ball.pos.y + dir.y * t;
    if (Math.abs(y - CENTER.y) < GOAL.halfMouth + 30) {
      this.stats.shots[team]++;
      if (Math.abs(y - CENTER.y) < GOAL.halfMouth) this.stats.onTarget[team]++;
    }
  }

  /** Running into the ball pushes it ahead (the original game's only way to play it). */
  private touchBall(p: PlayerState): void {
    const b = this.ball;
    const min = PHYS.player.radius + PHYS.ball.radius;
    const d = dist(p.pos, b.pos);
    if (d >= min) return;
    const n = d > 1e-6 ? norm(sub(b.pos, p.pos)) : p.facing;
    b.pos.x = p.pos.x + n.x * min;
    b.pos.y = p.pos.y + n.y * min;
    // Charging a kick keeps the ball at your feet (pushed slightly slower than you run), so
    // the release still connects; otherwise it is knocked a little ahead, as in the original.
    const carry = p.charge >= 0 ? PHYS.touchCarryCharging : PHYS.touchCarry;
    const target = Math.max(dot(p.vel, n) * carry, PHYS.touchMin);
    const cur = dot(b.vel, n);
    if (cur < target) {
      b.vel.x += n.x * (target - cur);
      b.vel.y += n.y * (target - cur);
      if (p.sinceTouch > 0.18 && target - cur > 30) this.events.push({ kind: 'touch', team: p.team, speed: target, at: { ...b.pos } });
      p.sinceTouch = 0;
    }
    b.lastTouch = p.team;
  }

  private separatePlayers(): void {
    const [a, b] = this.players;
    const min = PHYS.player.radius * 2;
    const d = dist(a.pos, b.pos);
    if (d >= min || d < 1e-6) return;
    const n = norm(sub(b.pos, a.pos));
    const push = (min - d) / 2;
    a.pos.x -= n.x * push; a.pos.y -= n.y * push;
    b.pos.x += n.x * push; b.pos.y += n.y * push;
    clampToField(a.pos);
    clampToField(b.pos);
    // Shoulder-to-shoulder: trade part of the closing speed.
    const rel = dot(sub(a.vel, b.vel), n);
    if (rel > 0) {
      a.vel.x -= n.x * rel * 0.5; a.vel.y -= n.y * rel * 0.5;
      b.vel.x += n.x * rel * 0.5; b.vel.y += n.y * rel * 0.5;
      if (rel > 60) this.events.push({ kind: 'bump', speed: rel, at: { x: (a.pos.x + b.pos.x) / 2, y: (a.pos.y + b.pos.y) / 2 } });
    }
  }
}
