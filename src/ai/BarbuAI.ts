// AI opponent. It drives a player through the same PlayerInput a human uses, so it cannot
// cheat on physics: it only sees the match state, thinks every `reaction` seconds, and
// otherwise steers toward its last plan.
//
// Each think:
//   1. Predict the ball's path with the real ball physics (predictBall).
//   2. Find the earliest point on that path it can reach from BEHIND the ball (relative to
//      where it wants to send it), and the earliest point the opponent can reach at all.
//   3. Pick a mode from those two times:
//        attack  - it wins the race: go to the approach point, then dribble or shoot
//        clear   - the ball is near its own goal: hoof it toward a wing
//        defend  - the opponent gets there first: stand goal-side on the ball's line
//   4. Low-level steering every frame: walk around the ball instead of through it (no own
//      goals), push through it when lined up, and charge/release kicks to hit a power target.

import type { Match, PlayerState } from '../engine/Match';
import { predictBall } from '../engine/physics';
import {
  CENTER, FIELD, GOAL, NO_INPUT, PHYS, type PlayerInput, type Team, type Vec,
  add, clamp, dist, dot, len, mul, norm, ownGoal, rng, sub, targetGoal,
} from '../engine/types';

export type Difficulty = 'classic' | 'rookie' | 'pro' | 'legend';

export interface AIParams {
  label: string;
  /** Seconds between decisions (reaction time). */
  reaction: number;
  /** Top speed relative to a human player. */
  speedScale: number;
  /** Shot aim error (radians, ~1 sigma). */
  aimError: number;
  /** How far ahead it predicts the ball (s). */
  horizon: number;
  /** Max distance from goal it will shoot from (px). */
  shootRange: number;
  /** Extra seconds it will concede in a race and still go for the ball. */
  aggression: number;
  /** Random offset added to positioning targets (px). */
  sloppiness: number;
}

export const DIFFICULTY: Record<Exclude<Difficulty, 'classic'>, AIParams> = {
  rookie: { label: 'ROOKIE', reaction: 0.34, speedScale: 0.8, aimError: 0.13, horizon: 0.7, shootRange: 210, aggression: 0.45, sloppiness: 14 },
  pro: { label: 'PRO', reaction: 0.17, speedScale: 0.92, aimError: 0.09, horizon: 1.3, shootRange: 270, aggression: 0.12, sloppiness: 5 },
  legend: { label: 'LEGEND', reaction: 0.08, speedScale: 1.0, aimError: 0.035, horizon: 2.0, shootRange: 330, aggression: 0.05, sloppiness: 0 },
};

export type AIMode = 'wait' | 'attack' | 'dribble' | 'shoot' | 'clear' | 'defend' | 'unstick' | 'celebrate';

/** What the AI is thinking, for the on-screen "AI view" overlay. */
export interface AIDebug {
  mode: AIMode;
  /** Where it is steering. */
  target: Vec;
  /** Predicted ball point it plans to meet, and when. */
  intercept: Vec | null;
  myT: number;
  oppT: number;
  /** Where it wants to send the ball. */
  aim: Vec | null;
  /** Sampled predicted ball path. */
  path: Vec[];
  /** Kick charge it is aiming for (0..1) while holding. */
  charge: number;
}

export interface Controller {
  readonly team: Team;
  update(m: Match): PlayerInput;
  debug?: AIDebug;
}

const CONTACT = PHYS.player.radius + PHYS.ball.radius;
/** Within this distance of our goal the defender stops shadowing and blocks the ball. */
const PRESS_ZONE = 175;

type AimKind = 'goal' | 'forward' | 'clear';

export class BarbuAI implements Controller {
  readonly params: AIParams;
  debug: AIDebug;
  private rand: () => number;
  private thinkIn = 0;
  private mode: AIMode = 'wait';
  private target: Vec = { ...CENTER };
  private aim: Vec | null = null;
  private aimKind: AimKind = 'goal';
  private oppNear = false;
  private aimNoise = 0;
  private wantCharge = 0;
  private holding = false;
  private stuckT = 0;
  private stuckFrom: Vec = { ...CENTER };

  constructor(readonly team: Team, difficulty: Exclude<Difficulty, 'classic'>, seed = 1) {
    this.params = DIFFICULTY[difficulty];
    this.rand = rng(seed * 7919 + team);
    this.debug = { mode: 'wait', target: { ...CENTER }, intercept: null, myT: 0, oppT: 0, aim: null, path: [], charge: 0 };
  }

  update(m: Match): PlayerInput {
    const me = m.players[this.team];
    me.speedScale = this.params.speedScale;
    if (m.state === 'kickoff' || m.state === 'fulltime') {
      this.holding = false;
      this.mode = 'wait';
      this.debug.mode = 'wait';
      this.thinkIn = 0;
      return NO_INPUT;
    }
    if (m.state === 'goal') return this.celebrate(m, me);

    this.thinkIn -= PHYS.dt;
    if (this.thinkIn <= 0) {
      this.think(m, me);
      this.thinkIn = this.params.reaction * (0.8 + this.rand() * 0.4);
    }
    return this.act(m, me);
  }

  // ---------- deciding ----------

  private think(m: Match, me: PlayerState): void {
    const opp = m.players[this.team === 0 ? 1 : 0];
    const P = this.params;
    const step = 1 / 30;
    const path = predictBall(m.ball, P.horizon, step);
    const speed = PHYS.player.maxSpeed * P.speedScale;
    const oppSpeed = PHYS.player.maxSpeed * opp.speedScale;

    // Earliest point the opponent can reach the ball at all.
    let oppT = Infinity;
    for (let i = 0; i < path.length; i++) {
      if (BarbuAI.reachTime(opp, path[i], oppSpeed) <= (i + 1) * step) { oppT = (i + 1) * step; break; }
    }
    if (oppT === Infinity) oppT = P.horizon + BarbuAI.reachTime(opp, path[path.length - 1] ?? m.ball.pos, oppSpeed);

    // Danger: ball heading into (or sitting near) our goal mouth.
    const home = ownGoal(this.team);
    const danger = dist(m.ball.pos, home) < 120;

    // For each way of playing the ball (shot at goal, knock it up-field, clearance), find the
    // earliest point on the path we can reach from BEHIND the ball for that aim. Pick the
    // cheapest option; a shot is preferred, so the others carry a small time penalty.
    const options: { kind: AimKind; aimFor: (bp: Vec) => Vec; penalty: number }[] = danger
      ? [{ kind: 'clear', aimFor: (bp) => this.clearAim(bp), penalty: 0 }, { kind: 'forward', aimFor: (bp) => this.forwardAim(bp, opp), penalty: 0.05 }]
      : [{ kind: 'goal', aimFor: (bp) => this.attackAim(bp, opp), penalty: 0 }, { kind: 'forward', aimFor: (bp) => this.forwardAim(bp, opp), penalty: 0.25 }];
    let myT = Infinity;
    let best = Infinity;
    let meet: Vec = path[path.length - 1] ?? m.ball.pos;
    let aimAt: Vec = options[0].aimFor(meet);
    let kind: AimKind = options[0].kind;
    for (const o of options) {
      let t = Infinity;
      let bpHit: Vec | null = null;
      for (let i = 0; i < path.length; i++) {
        const aim = o.aimFor(path[i]);
        if (BarbuAI.reachTime(me, this.approachPoint(path[i], aim), speed) + 0.05 <= (i + 1) * step) { t = (i + 1) * step; bpHit = path[i]; break; }
      }
      if (!bpHit) {
        bpHit = path[path.length - 1] ?? m.ball.pos;
        t = P.horizon + BarbuAI.reachTime(me, this.approachPoint(bpHit, o.aimFor(bpHit)), speed);
      }
      if (t + o.penalty < best) { best = t + o.penalty; myT = t; meet = bpHit; aimAt = o.aimFor(bpHit); kind = o.kind; }
    }

    this.aimNoise = kind === 'goal' ? (this.rand() + this.rand() - 1) * P.aimError * 1.7 : 0;
    this.aim = aimAt;
    this.aimKind = kind;
    const wins = myT <= oppT + P.aggression;
    // Threat: the opponent is about to play the ball within shooting range of our goal.
    // With no keepers, unless we are clearly first we get on the shot line instead.
    const threat = oppT < 0.4 && dist(m.ball.pos, home) < 270 && myT > oppT - 0.12;
    // A loose, still ball next to an opponent who isn't playing it: go and take it rather
    // than waiting goal-side forever.
    const loose = len(m.ball.vel) < 40 && len(opp.vel) < 30;
    if (danger && myT <= oppT + 0.3) this.mode = 'clear';
    else if (loose) this.mode = 'attack';
    else if (threat && P.aggression < 0.3) this.mode = 'defend';
    else if (wins) this.mode = 'attack';
    else this.mode = 'defend';
    this.oppNear = dist(opp.pos, m.ball.pos) < 60;

    // Unstick: pinned against the boards with nothing happening for a while.
    if (dist(m.ball.pos, this.stuckFrom) > 24) { this.stuckFrom = { ...m.ball.pos }; this.stuckT = 0; }
    else if (dist(me.pos, m.ball.pos) < 40) this.stuckT += this.params.reaction;
    if (this.stuckT > 2.2) {
      this.mode = 'unstick';
      this.aim = { x: CENTER.x + (this.rand() - 0.5) * 200, y: CENTER.y + (this.rand() - 0.5) * 120 };
      this.aimKind = 'clear';
      this.stuckT = 0;
    }

    if (this.mode === 'defend') {
      const focus = path[Math.min(path.length - 1, Math.round(Math.min(oppT, P.horizon) / step) - 1)] ?? m.ball.pos;
      this.target = this.defendPoint(focus);
    } else {
      this.target = this.approachPoint(meet, this.aim!);
    }
    if (P.sloppiness) this.target = add(this.target, { x: (this.rand() - 0.5) * P.sloppiness, y: (this.rand() - 0.5) * P.sloppiness });

    this.debug = {
      mode: this.mode, target: { ...this.target }, intercept: meet ? { ...meet } : null,
      myT, oppT, aim: this.aim ? { ...this.aim } : null, path: path.filter((_, i) => i % 3 === 2), charge: this.wantCharge,
    };
  }

  /**
   * Where to send the ball when attacking. With the goal unguarded, safely inside the frame;
   * with the opponent guarding it, the corner farther from them (tight, but inside the post).
   */
  private attackAim(from: Vec, opp: PlayerState): Vec {
    const g = targetGoal(this.team);
    const guarded = dist(opp.pos, g) < 150 && Math.abs(opp.pos.x - g.x) < Math.abs(from.x - g.x);
    const inset = guarded ? GOAL.halfMouth - PHYS.ball.radius - 9 : 10;
    const top = { x: g.x, y: CENTER.y - inset };
    const bot = { x: g.x, y: CENTER.y + inset };
    // Ball tucked in the corner beside the goal: cut it back toward the middle instead.
    if (Math.abs(from.x - g.x) < 46 && Math.abs(from.y - CENTER.y) > GOAL.halfMouth) {
      return { x: g.x + (this.team === 0 ? -110 : 110), y: CENTER.y };
    }
    return dist(opp.pos, top) > dist(opp.pos, bot) ? top : bot;
  }

  /**
   * Knock it up-field: quicker to line up than a shot. Drifts toward the middle, but if the
   * opponent stands in the way it angles off to the side away from them.
   */
  private forwardAim(from: Vec, opp: PlayerState): Vec {
    const dir = this.team === 0 ? 1 : -1;
    const aim = { x: from.x + dir * 170, y: from.y * 0.6 + CENTER.y * 0.4 };
    const ahead = (opp.pos.x - from.x) * dir;
    if (ahead > 0 && ahead < 120 && Math.abs(opp.pos.y - from.y) < 40) {
      aim.y = clamp(from.y + (opp.pos.y > from.y ? -110 : 110), FIELD.top + 20, FIELD.bottom - 20);
    }
    return aim;
  }

  /** Clearance: up the wing on the side the ball is on, well away from our goal. */
  private clearAim(from: Vec): Vec {
    const dir = this.team === 0 ? 1 : -1;
    return { x: from.x + dir * 220, y: from.y < CENTER.y ? FIELD.top + 30 : FIELD.bottom - 30 };
  }

  /** The spot just behind the ball on the line toward `aim`. */
  private approachPoint(ball: Vec, aim: Vec): Vec {
    const d = norm(sub(aim, ball));
    const p = sub(ball, mul(d, CONTACT + 3));
    const r = PHYS.player.radius;
    return { x: clamp(p.x, FIELD.left + r, FIELD.right - r), y: clamp(p.y, FIELD.top + r, FIELD.bottom - r) };
  }

  /**
   * Goal-side position on the line from our goal to the ball. Far away it shadows from
   * about halfway back; inside the press zone it body-blocks right against the ball, so an
   * opponent dribbling at goal runs the ball into it.
   */
  private defendPoint(ball: Vec): Vec {
    const g = ownGoal(this.team);
    const toBall = sub(ball, g);
    const d = len(toBall);
    const press = d < PRESS_ZONE;
    const k = press ? d - CONTACT - 1 : clamp(d * 0.45, 30, 170);
    const p = add(g, mul(norm(toBall), Math.max(0, Math.min(k, d - CONTACT - 1))));
    const r = PHYS.player.radius;
    return { x: clamp(p.x, FIELD.left + r + 4, FIELD.right - r - 4), y: clamp(p.y, FIELD.top + r, FIELD.bottom - r) };
  }

  /** Seconds to run to `p`, with a penalty for turning around. */
  private static reachTime(p: PlayerState, target: Vec, speed: number): number {
    const to = sub(target, p.pos);
    const d = len(to);
    const v = len(p.vel);
    const turn = v > 20 && d > 1 ? (1 - dot(norm(p.vel), norm(to))) * 0.12 : 0;
    return d / speed + turn;
  }

  // ---------- acting (every frame) ----------

  private act(m: Match, me: PlayerState): PlayerInput {
    const ball = m.ball.pos;
    const toBall = sub(ball, me.pos);
    const dBall = len(toBall);
    const attacking = this.mode === 'attack' || this.mode === 'clear' || this.mode === 'unstick';
    let kick = false;

    if (attacking && this.aim) {
      const shotDir = this.rotate(norm(sub(this.aim, ball)), this.aimNoise);
      const behind = dBall > 1 ? dot(norm(toBall), shotDir) : 1;
      // Hysteresis: once a kick is being charged, a slightly worse angle still counts.
      const lined = behind > (this.holding ? 0.55 : 0.82);
      const goalDist = dist(ball, targetGoal(this.team));
      // Kick when clearing/unsticking, or when lined up on goal within range; otherwise dribble.
      const shooting = this.mode !== 'attack' || (this.aimKind === 'goal' && goalDist < this.params.shootRange);

      if (lined && dBall < 70) {
        // Lined up: push through the ball along the shot line (dribble), or charge a kick.
        // The plan (this.mode) stays; only the displayed sub-mode changes.
        const phase: AIMode = shooting ? (this.mode === 'attack' ? 'shoot' : this.mode) : 'dribble';
        this.debug.mode = phase;
        if (shooting) {
          // Full power from range; a quicker, softer strike when the opponent is closing in.
          this.wantCharge = (phase === 'shoot' ? clamp(goalDist / 300, 0.45, 1) : 0.7) * (this.oppNear ? 0.55 : 1);
          this.debug.charge = this.wantCharge;
          if (!this.holding && dBall < 60 && me.sinceKick > 0.3) this.holding = true;
          const charged = (me.charge >= 0 ? me.charge : 0) >= this.wantCharge * PHYS.kick.fullCharge - 0.01;
          if (this.holding) {
            // Release once charged and in reach; until then keep holding.
            kick = !(charged && dBall <= PHYS.player.reach - 1);
            if (!kick) this.holding = false;
          }
          if (this.holding && !charged) {
            // Wind-up: wait just behind the ball on the shot line instead of bumping it away.
            const spot = sub(ball, mul(shotDir, PHYS.player.reach - 3));
            const to = sub(spot, me.pos);
            const d = len(to);
            if (d > 2.5) { const n = norm(to); const k = clamp(d / 16, 0.3, 1); return { mx: n.x * k, my: n.y * k, kick }; }
            return { mx: shotDir.x * 0.16, my: shotDir.y * 0.16, kick };
          }
          // Charged: step through the ball down the shot line so the kick goes where it should.
          const dir = dBall <= PHYS.player.reach + 6 ? shotDir : norm(add(toBall, mul(shotDir, 6)));
          return { mx: dir.x, my: dir.y, kick };
        }
        const through = norm(add(norm(toBall), mul(shotDir, 1.2)));
        return { mx: through.x, my: through.y, kick: this.keepHolding(dBall) };
      }
      this.debug.mode = this.mode;
      // Not lined up: go to the approach point, walking around the ball rather than through it.
      const approach = this.approachPoint(ball, this.aim);
      return { ...this.steer(me, dBall < 60 ? approach : this.target, ball), kick: this.keepHolding(dBall) };
    }

    return { ...this.steer(me, this.target, ball), kick: this.keepHolding(dBall) };
  }

  /**
   * Releasing the button always kicks if the ball is in reach (there is no cancel, same as
   * for a human). So a charge is only abandoned once the ball is safely out of reach;
   * otherwise it keeps holding until it is lined up again.
   */
  private keepHolding(dBall: number): boolean {
    if (!this.holding) return false;
    if (dBall > PHYS.player.reach + 16) { this.holding = false; return false; }
    return true;
  }

  /** Arrive at `target`, detouring around the ball if it sits on the way. */
  private steer(me: PlayerState, target: Vec, ball: Vec): PlayerInput {
    let goal = target;
    const seg = sub(target, me.pos);
    const segLen = len(seg);
    if (segLen > 1) {
      const u = mul(seg, 1 / segLen);
      const along = dot(sub(ball, me.pos), u);
      if (along > 0 && along < segLen) {
        const closest = add(me.pos, mul(u, along));
        const clear = CONTACT + 7;
        if (dist(closest, ball) < clear) {
          const perp = { x: -u.y, y: u.x };
          let side = Math.sign(dot(sub(me.pos, ball), perp)) || 1;
          // Prefer the detour that stays inside the pitch.
          const wp = add(ball, mul(perp, side * clear * 1.5));
          if (wp.y < FIELD.top + 10 || wp.y > FIELD.bottom - 10 || wp.x < FIELD.left + 10 || wp.x > FIELD.right - 10) side = -side;
          goal = add(ball, mul(perp, side * clear * 1.5));
        }
      }
    }
    const to = sub(goal, me.pos);
    const d = len(to);
    if (d < 3) return { mx: 0, my: 0, kick: false };
    const s = clamp(d / 24, 0.25, 1); // ease in on arrival
    const n = norm(to);
    return { mx: n.x * s, my: n.y * s, kick: false };
  }

  private celebrate(m: Match, me: PlayerState): PlayerInput {
    this.holding = false;
    this.mode = 'celebrate';
    this.debug.mode = 'celebrate';
    if (m.lastScorer !== this.team) return NO_INPUT;
    // Little victory lap toward the nearest corner flag.
    const corner = { x: me.pos.x < CENTER.x ? FIELD.left + 30 : FIELD.right - 30, y: me.pos.y < CENTER.y ? FIELD.top + 30 : FIELD.bottom - 30 };
    const n = norm(sub(corner, me.pos));
    return dist(corner, me.pos) > 8 ? { mx: n.x, my: n.y, kick: false } : NO_INPUT;
  }

  private rotate(d: Vec, a: number): Vec {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return { x: d.x * c - d.y * s, y: d.x * s + d.y * c };
  }
}

/**
 * The original 2008 AI, ported as-is: run toward the ball in one of 8 directions.
 * It never kicks; it only bumps the ball (that was the whole game back then).
 */
export class ClassicAI implements Controller {
  constructor(readonly team: Team) {}

  update(m: Match): PlayerInput {
    if (m.state !== 'play') return NO_INPUT;
    const me = m.players[this.team].pos;
    const b = m.ball.pos;
    const mx = b.x > me.x + 1 ? 1 : b.x < me.x - 1 ? -1 : 0;
    const my = b.y > me.y + 1 ? 1 : b.y < me.y - 1 ? -1 : 0;
    return { mx, my, kick: false };
  }
}

export function makeAI(team: Team, d: Difficulty, seed = 1): Controller {
  return d === 'classic' ? new ClassicAI(team) : new BarbuAI(team, d, seed);
}
