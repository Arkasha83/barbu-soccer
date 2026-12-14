import { describe, expect, it } from 'vitest';
import { Match } from '../src/engine/Match';
import { ballInGoal, predictBall, stepBall, type BallState } from '../src/engine/physics';
import { CENTER, FIELD, GOAL, MATCH, NO_INPUT, PHYS, type PlayerInput } from '../src/engine/types';

const ball = (x: number, y: number, vx = 0, vy = 0): BallState => ({ pos: { x, y }, vel: { x: vx, y: vy } });
const run = (b: BallState, seconds: number) => { for (let t = 0; t < seconds; t += PHYS.dt) stepBall(b, PHYS.dt); };

/** Steps a match until play starts (the kickoff pause). */
function toPlay(m: Match): void {
  for (let i = 0; i < 200 && m.state !== 'play'; i++) m.step([NO_INPUT, NO_INPUT]);
}

describe('ball physics', () => {
  it('rolls to a stop', () => {
    const b = ball(CENTER.x, CENTER.y, 200, 0);
    run(b, 6);
    expect(Math.hypot(b.vel.x, b.vel.y)).toBe(0);
    expect(b.pos.x).toBeGreaterThan(CENTER.x + 100);
  });

  it('bounces off the side boards and loses some speed', () => {
    const b = ball(CENTER.x, FIELD.top + 30, 0, -300);
    run(b, 0.2);
    expect(b.vel.y).toBeGreaterThan(0);
    expect(b.vel.y).toBeLessThan(300);
    expect(b.pos.y - PHYS.ball.radius).toBeGreaterThanOrEqual(FIELD.top - 1e-6);
  });

  it('bounces off the end board outside the goal mouth', () => {
    const b = ball(FIELD.left + 40, CENTER.y - GOAL.halfMouth - 40, -300, 0);
    run(b, 0.3);
    expect(b.vel.x).toBeGreaterThan(0);
    expect(ballInGoal(b)).toBeNull();
  });

  it('goes in through the mouth and is a goal only once fully over the line', () => {
    const b = ball(FIELD.left + 60, CENTER.y, -250, 0);
    let scored: number | null = null;
    for (let t = 0; t < 2 && scored === null; t += PHYS.dt) { stepBall(b, PHYS.dt); scored = ballInGoal(b); }
    expect(scored).toBe(0);
    expect(b.pos.x + PHYS.ball.radius).toBeLessThan(FIELD.left);
  });

  it('a ball aimed at the post bounces back out', () => {
    const b = ball(FIELD.left + 50, CENTER.y - GOAL.halfMouth, -300, 0);
    const events: { kind: string }[] = [];
    for (let t = 0; t < 0.5; t += PHYS.dt) stepBall(b, PHYS.dt, events as never);
    expect(events.some((e) => e.kind === 'post')).toBe(true);
    expect(ballInGoal(b)).toBeNull();
  });

  it('a ball squeezed past the end board beside the goal comes back out, not into the net', () => {
    // A player pinned it in the corner: centre already behind the goal line, outside the mouth.
    const b = ball(FIELD.left - 6, CENTER.y + GOAL.halfMouth + 60, -20, 0);
    stepBall(b, PHYS.dt);
    expect(b.pos.x).toBeGreaterThanOrEqual(FIELD.left + PHYS.ball.radius - 1e-6);
    expect(b.pos.y).toBeCloseTo(CENTER.y + GOAL.halfMouth + 60, 0);
    expect(ballInGoal(b)).toBeNull();
  });

  it('prediction matches the real simulation', () => {
    const b = ball(200, 150, 320, 140);
    const path = predictBall(b, 1, PHYS.dt);
    run(b, 1 - PHYS.dt / 2);
    const last = path[path.length - 1];
    expect(Math.abs(last.x - b.pos.x)).toBeLessThan(0.5);
    expect(Math.abs(last.y - b.pos.y)).toBeLessThan(0.5);
  });
});

describe('players and kicks', () => {
  it('waits for the kickoff whistle, then moves', () => {
    const m = new Match();
    const x0 = m.players[0].pos.x;
    m.step([{ mx: 1, my: 0, kick: false }, NO_INPUT]);
    expect(m.players[0].pos.x).toBe(x0);
    toPlay(m);
    for (let i = 0; i < 30; i++) m.step([{ mx: 1, my: 0, kick: false }, NO_INPUT]);
    expect(m.players[0].pos.x).toBeGreaterThan(x0 + 20);
  });

  it('a held kick is stronger than a tap', () => {
    const power = (holdFrames: number) => {
      const m = new Match();
      toPlay(m);
      const p = m.players[0];
      p.pos = { x: m.ball.pos.x - 18, y: m.ball.pos.y };
      p.facing = { x: 1, y: 0 };
      const kick: PlayerInput = { mx: 0, my: 0, kick: true };
      for (let i = 0; i < holdFrames; i++) m.step([kick, NO_INPUT]);
      m.step([NO_INPUT, NO_INPUT]);
      m.step([NO_INPUT, NO_INPUT]);
      return m.ball.vel.x;
    };
    const tap = power(2);
    const full = power(60);
    expect(tap).toBeGreaterThan(150);
    expect(full).toBeGreaterThan(tap * 2);
  });

  it('running into the ball dribbles it forward', () => {
    const m = new Match();
    toPlay(m);
    const p = m.players[0];
    p.pos = { x: m.ball.pos.x - 40, y: m.ball.pos.y };
    for (let i = 0; i < 40; i++) m.step([{ mx: 1, my: 0, kick: false }, NO_INPUT]);
    expect(m.ball.vel.x).toBeGreaterThan(80);
    expect(m.ball.lastTouch).toBe(0);
  });

  it('players cannot overlap or leave the pitch', () => {
    const m = new Match();
    toPlay(m);
    m.players[0].pos = { x: CENTER.x - 30, y: CENTER.y + 60 };
    m.players[1].pos = { x: CENTER.x + 30, y: CENTER.y + 60 };
    for (let i = 0; i < 120; i++) m.step([{ mx: 1, my: 1, kick: false }, { mx: -1, my: 1, kick: false }]);
    const [a, b] = m.players;
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y)).toBeGreaterThanOrEqual(PHYS.player.radius * 2 - 0.5);
    expect(a.pos.y).toBeLessThanOrEqual(FIELD.bottom - PHYS.player.radius);
  });
});

describe('match flow', () => {
  it('counts a goal, celebrates, then restarts from the centre', () => {
    const m = new Match();
    toPlay(m);
    m.ball.pos = { x: FIELD.right - 30, y: CENTER.y };
    m.ball.vel = { x: 300, y: 0 };
    m.ball.lastTouch = 0;
    let goal = false;
    for (let i = 0; i < 60 && !goal; i++) { m.step([NO_INPUT, NO_INPUT]); goal = m.events.some((e) => e.kind === 'goal'); }
    expect(goal).toBe(true);
    expect(m.score).toEqual([1, 0]);
    expect(m.state).toBe('goal');
    for (let i = 0; i < Math.ceil(MATCH.goalPause / PHYS.dt) + 2; i++) m.step([NO_INPUT, NO_INPUT]);
    expect(m.state).toBe('kickoff');
    expect(m.ball.pos).toEqual(CENTER);
  });

  it('ends at full time with the right result', () => {
    const m = new Match({ duration: 1 });
    toPlay(m);
    let ft: { kind: string; winner?: unknown } | undefined;
    for (let i = 0; i < 120 && !ft; i++) { m.step([NO_INPUT, NO_INPUT]); ft = m.events.find((e) => e.kind === 'fulltime'); }
    expect(m.state).toBe('fulltime');
    expect(ft?.winner).toBeNull();
    expect(m.minute).toBe(90);
  });
});

describe('dribble and shoot', () => {
  it('holding kick while running into the ball keeps it in reach, so the release connects', () => {
    const m = new Match();
    toPlay(m);
    const p = m.players[0];
    m.players[1].pos = { x: FIELD.right - 20, y: FIELD.top + 20 };
    p.pos = { x: m.ball.pos.x - 30, y: m.ball.pos.y };
    for (let i = 0; i < 40; i++) m.step([{ mx: 1, my: 0, kick: true }, NO_INPUT]);
    let kicked = false;
    for (let i = 0; i < 3 && !kicked; i++) { m.step([{ mx: 1, my: 0, kick: false }, NO_INPUT]); kicked = m.events.some((e) => e.kind === 'kick'); }
    expect(kicked).toBe(true);
    expect(m.ball.vel.x).toBeGreaterThan(400);
  });
});
