// Ball and player physics. Pure functions over plain objects so the AI can run the exact
// same ball model forward to predict where the ball will be.

import { CENTER, FIELD, GOAL, PHYS, type Vec, clamp, dot, len, norm } from './types';

export interface BallState {
  pos: Vec;
  vel: Vec;
}

export type BallEvent = { kind: 'wall' | 'post' | 'net'; speed: number; at: Vec };

const MOUTH_TOP = CENTER.y - GOAL.halfMouth;
const MOUTH_BOT = CENTER.y + GOAL.halfMouth;
const POSTS: Vec[] = [
  { x: FIELD.left, y: MOUTH_TOP }, { x: FIELD.left, y: MOUTH_BOT },
  { x: FIELD.right, y: MOUTH_TOP }, { x: FIELD.right, y: MOUTH_BOT },
];

export function inMouth(y: number): boolean {
  return y > MOUTH_TOP && y < MOUTH_BOT;
}

/** Which goal the ball is fully inside, if any: 0 = left goal (team 0's), 1 = right goal. */
export function ballInGoal(b: BallState): 0 | 1 | null {
  const r = PHYS.ball.radius;
  if (b.pos.x + r < FIELD.left && inMouth(b.pos.y)) return 0;
  if (b.pos.x - r > FIELD.right && inMouth(b.pos.y)) return 1;
  return null;
}

/**
 * Advances the ball by dt: drag, then movement in two sub-steps with collisions against
 * the boards, the posts and the inside of the nets. Events are appended when `events` is given.
 */
export function stepBall(b: BallState, dt: number, events?: BallEvent[]): void {
  const P = PHYS.ball;
  // Drag: exponential (air/grass) plus constant rolling resistance.
  const k = Math.exp(-P.drag * dt);
  b.vel.x *= k;
  b.vel.y *= k;
  let s = len(b.vel);
  if (s > P.maxSpeed) { b.vel.x *= P.maxSpeed / s; b.vel.y *= P.maxSpeed / s; s = P.maxSpeed; }
  if (s > 0) {
    const ns = Math.max(0, s - P.rolling * dt);
    b.vel.x *= ns / s;
    b.vel.y *= ns / s;
  }
  const sub = 2;
  const h = dt / sub;
  for (let i = 0; i < sub; i++) {
    b.pos.x += b.vel.x * h;
    b.pos.y += b.vel.y * h;
    collide(b, events);
  }
}

function collide(b: BallState, events?: BallEvent[]): void {
  const r = PHYS.ball.radius;
  const P = PHYS.ball;
  const p = b.pos;
  const vl = b.vel;
  const emit = (kind: BallEvent['kind'], speed: number) => {
    if (events && speed > 25) events.push({ kind, speed, at: { x: p.x, y: p.y } });
  };
  // Posts (circles at the ends of each goal mouth).
  for (const post of POSTS) {
    const dx = p.x - post.x;
    const dy = p.y - post.y;
    const d = Math.hypot(dx, dy);
    const min = r + GOAL.postRadius;
    if (d < min && d > 1e-6) {
      const n = { x: dx / d, y: dy / d };
      p.x = post.x + n.x * min;
      p.y = post.y + n.y * min;
      const vn = dot(vl, n);
      if (vn < 0) {
        vl.x -= (1 + P.postBounce) * vn * n.x;
        vl.y -= (1 + P.postBounce) * vn * n.y;
        emit('post', -vn);
      }
    }
  }
  // Past a goal line with the centre inside the mouth = in the net. Past it OUTSIDE the
  // mouth (a player squeezed it against the end board) falls through to the board bounce
  // below, which pushes it back onto the pitch instead of teleporting it into the net.
  const behindLeft = p.x < FIELD.left && inMouth(p.y);
  const behindRight = p.x > FIELD.right && inMouth(p.y);
  if (behindLeft || behindRight) {
    // Inside a net: side netting and the back of the net soak up most of the speed.
    const back = behindLeft ? FIELD.left - GOAL.depth : FIELD.right + GOAL.depth;
    if (p.y - r < MOUTH_TOP) { p.y = MOUTH_TOP + r; if (vl.y < 0) { emit('net', -vl.y); vl.y = -vl.y * 0.25; } }
    if (p.y + r > MOUTH_BOT) { p.y = MOUTH_BOT - r; if (vl.y > 0) { emit('net', vl.y); vl.y = -vl.y * 0.25; } }
    if (behindLeft && p.x - r < back) { p.x = back + r; if (vl.x < 0) { emit('net', -vl.x); vl.x = -vl.x * 0.2; } }
    if (behindRight && p.x + r > back) { p.x = back - r; if (vl.x > 0) { emit('net', vl.x); vl.x = -vl.x * 0.2; } }
    return;
  }
  // Boards. The end boards are open across the goal mouths.
  if (p.y - r < FIELD.top) { p.y = FIELD.top + r; if (vl.y < 0) { emit('wall', -vl.y); vl.y = -vl.y * P.wallBounce; } }
  if (p.y + r > FIELD.bottom) { p.y = FIELD.bottom - r; if (vl.y > 0) { emit('wall', vl.y); vl.y = -vl.y * P.wallBounce; } }
  if (!inMouth(p.y)) {
    if (p.x - r < FIELD.left) { p.x = FIELD.left + r; if (vl.x < 0) { emit('wall', -vl.x); vl.x = -vl.x * P.wallBounce; } }
    if (p.x + r > FIELD.right) { p.x = FIELD.right - r; if (vl.x > 0) { emit('wall', vl.x); vl.x = -vl.x * P.wallBounce; } }
  }
}

/** Positions of the ball over the next `horizon` seconds, sampled every `step` (no players). */
export function predictBall(b: BallState, horizon: number, step = 1 / 30): Vec[] {
  const sim: BallState = { pos: { ...b.pos }, vel: { ...b.vel } };
  const out: Vec[] = [];
  const n = Math.ceil(horizon / step);
  for (let i = 0; i < n; i++) {
    stepBall(sim, step);
    out.push({ ...sim.pos });
  }
  return out;
}

/** Keeps a player's feet inside the boards. */
export function clampToField(p: Vec): void {
  const r = PHYS.player.radius;
  p.x = clamp(p.x, FIELD.left + r, FIELD.right - r);
  p.y = clamp(p.y, FIELD.top + r, FIELD.bottom - r);
}

/** Unit vector, or (0,0) for a dead-zone input. */
export function inputDir(mx: number, my: number): Vec {
  const l = Math.hypot(mx, my);
  if (l < 0.15) return { x: 0, y: 0 };
  return l > 1 ? { x: mx / l, y: my / l } : { x: mx, y: my };
}

export { norm };
