// Core types and tuning for the match simulation. No DOM: runs headless in tests and sims.

export interface Vec { x: number; y: number }

/** Team 0 defends the LEFT goal and attacks right; team 1 the opposite. */
export type Team = 0 | 1;

export type Barbu = 'blond' | 'brun';

/** What a controller (keyboard, gamepad, touch or AI) asks a player to do this tick. */
export interface PlayerInput {
  /** Desired move direction; any length, clamped to 1. */
  mx: number;
  my: number;
  /** Kick button held. Holding charges; the kick fires on release. */
  kick: boolean;
}

export const NO_INPUT: PlayerInput = { mx: 0, my: 0, kick: false };

/**
 * Everything is in "pitch pixels" of the 640x360 internal canvas, seconds and px/s.
 * The pitch is walled like the original 2008 game: the ball bounces off the boards
 * everywhere except through the two goal mouths.
 */
export const W = 640;
export const H = 360;

export const FIELD = { left: 40, right: 600, top: 62, bottom: 342 } as const;
export const CENTER: Vec = { x: (FIELD.left + FIELD.right) / 2, y: (FIELD.top + FIELD.bottom) / 2 };

export const GOAL = {
  /** Half the opening of the mouth (posts are at centre ± this). */
  halfMouth: 46,
  /** How deep the net is behind the goal line. */
  depth: 24,
  postRadius: 2.5,
} as const;

export const PHYS = {
  dt: 1 / 60,
  player: {
    radius: 8,
    maxSpeed: 138,
    accel: 900,
    /** Deceleration when there is no input. */
    brake: 700,
    /** Speed multiplier while charging a kick. */
    chargeSlow: 0.72,
    /** Max centre distance at which a kick connects. */
    reach: 8 + 9 + 7,
  },
  ball: {
    radius: 9,
    /** Exponential rolling drag (1/s) plus a constant rolling resistance (px/s²). */
    drag: 0.85,
    rolling: 18,
    maxSpeed: 560,
    wallBounce: 0.72,
    postBounce: 0.6,
  },
  kick: {
    /** Tap (released quickly) = pass; holding charges toward a full shot. */
    minPower: 210,
    maxPower: 540,
    /** Seconds of holding for full power. */
    fullCharge: 0.65,
    /** A release this long before the ball arrives still connects. */
    buffer: 0.14,
    cooldown: 0.25,
  },
  /** Dribble touch: when a player runs into the ball, it leaves at this multiple of the player's speed. */
  touchCarry: 1.18,
  /** While charging a kick: below 1 so the player keeps up and the ball stays in reach. */
  touchCarryCharging: 0.9,
  touchMin: 40,
} as const;

export const MATCH = {
  /** Real seconds per match; the clock shows 0'..90'. */
  duration: 120,
  kickoffPause: 1.3,
  goalPause: 2.4,
} as const;

// ---------- small vector helpers ----------

export const v = (x: number, y: number): Vec => ({ x, y });
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const len = (a: Vec): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
export const norm = (a: Vec): Vec => {
  const l = Math.hypot(a.x, a.y);
  return l > 1e-9 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Centre of the goal a team DEFENDS. */
export function ownGoal(team: Team): Vec {
  return { x: team === 0 ? FIELD.left : FIELD.right, y: CENTER.y };
}

/** Centre of the goal a team ATTACKS. */
export function targetGoal(team: Team): Vec {
  return ownGoal(team === 0 ? 1 : 0);
}

/** Deterministic PRNG (mulberry32) so matches and AI noise are reproducible. */
export function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
