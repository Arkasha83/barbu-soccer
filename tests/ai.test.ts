import { describe, expect, it } from 'vitest';
import { BarbuAI, ClassicAI, makeAI, type Difficulty } from '../src/ai/BarbuAI';
import { Match } from '../src/engine/Match';
import { CENTER, FIELD, NO_INPUT, type PlayerInput } from '../src/engine/types';

function play(a: Difficulty, b: Difficulty, seed: number, duration = 120): Match {
  const m = new Match({ duration });
  const ctl = [makeAI(0, a, seed), makeAI(1, b, seed + 1000)];
  for (let i = 0; i < 60 * (duration + 60) && m.state !== 'fulltime'; i++) m.step([ctl[0].update(m), ctl[1].update(m)]);
  return m;
}

/** Runs until play starts, with both sides idle. */
function toPlay(m: Match): void {
  for (let i = 0; i < 200 && m.state !== 'play'; i++) m.step([NO_INPUT, NO_INPUT]);
}

describe('AI', () => {
  for (const d of ['rookie', 'pro', 'legend'] as const) {
    it(`${d} scores into an empty net from midfield`, () => {
      const m = new Match();
      toPlay(m);
      const ai = new BarbuAI(0, d, 3);
      m.players[1].pos = { x: CENTER.x, y: FIELD.top + 12 }; // idle opponent out of the way
      m.ball.pos = { x: CENTER.x + 40, y: CENTER.y + 50 };
      let scored = false;
      for (let i = 0; i < 60 * 10 && !scored; i++) {
        m.step([ai.update(m), NO_INPUT]);
        scored = m.events.some((e) => e.kind === 'goal' && e.scorer === 0);
      }
      expect(scored).toBe(true);
    });
  }

  it('walks around the ball instead of pushing it into its own goal', () => {
    // The AI starts on the wrong side: between the ball and the goal it attacks.
    const m = new Match();
    toPlay(m);
    const ai = new BarbuAI(0, 'legend', 5);
    m.players[1].pos = { x: CENTER.x, y: FIELD.bottom - 12 };
    m.ball.pos = { x: FIELD.left + 120, y: CENTER.y };
    m.players[0].pos = { x: FIELD.left + 150, y: CENTER.y };
    for (let i = 0; i < 60 * 6; i++) {
      m.step([ai.update(m), NO_INPUT]);
      expect(m.events.some((e) => e.kind === 'goal' && e.scorer === 1)).toBe(false);
    }
  });

  it('blocks an attacker dribbling at goal (the 2008 AI)', () => {
    let conceded = 0;
    for (let s = 0; s < 4; s++) conceded += play('legend', 'classic', s, 60).score[1];
    expect(conceded).toBeLessThanOrEqual(1);
  });

  it('difficulty levels rank in order over a short series', () => {
    const goals = (a: Difficulty, b: Difficulty) => {
      let x = 0, y = 0;
      for (let s = 0; s < 6; s++) { const m = play(a, b, s, 90); x += m.score[0]; y += m.score[1]; }
      return x - y;
    };
    expect(goals('legend', 'rookie')).toBeGreaterThan(0);
    expect(goals('pro', 'rookie')).toBeGreaterThan(0);
  }, 30_000);

  it('matches are reproducible for a given seed', () => {
    const a = play('pro', 'rookie', 42, 40);
    const b = play('pro', 'rookie', 42, 40);
    expect(a.score).toEqual(b.score);
    expect(a.ball.pos).toEqual(b.ball.pos);
  });

  it('the classic 2008 AI only ever runs at the ball, never kicks', () => {
    const m = new Match();
    toPlay(m);
    const c = new ClassicAI(1);
    const inputs: PlayerInput[] = [];
    for (let i = 0; i < 120; i++) { const inp = c.update(m); inputs.push(inp); m.step([NO_INPUT, inp]); }
    expect(inputs.every((i) => !i.kick)).toBe(true);
    expect(inputs.some((i) => i.mx !== 0)).toBe(true);
  });
});

describe('AI never stalls', () => {
  it('takes a still ball from an opponent who just stands next to it', () => {
    const m = new Match();
    toPlay(m);
    const ai = new BarbuAI(1, 'pro', 9);
    // The human stands right beside the ball and never moves.
    m.players[0].pos = { x: CENTER.x - 20, y: CENTER.y };
    let touched = false;
    for (let i = 0; i < 60 * 6 && !touched; i++) { m.step([NO_INPUT, ai.update(m)]); touched = m.ball.lastTouch === 1; }
    expect(touched).toBe(true);
  });
});
