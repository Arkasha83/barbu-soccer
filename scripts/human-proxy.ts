// Rough stand-in for a casual human: runs at the ball and, when roughly facing the goal,
// holds kick for a random time then lets go. Used to sanity-check difficulty, not shipped.
import { makeAI, type Difficulty } from '../src/ai/BarbuAI';
import { Match } from '../src/engine/Match';
import { NO_INPUT, type PlayerInput, dist, norm, rng, sub, targetGoal } from '../src/engine/types';

function proxy(seed: number) {
  const r = rng(seed);
  let hold = 0;
  return (m: Match): PlayerInput => {
    if (m.state !== 'play') return NO_INPUT;
    const me = m.players[0];
    const b = m.ball.pos;
    const to = norm(sub(b, me.pos));
    const goal = norm(sub(targetGoal(0), b));
    const facingGoal = to.x * goal.x + to.y * goal.y > 0.5;
    if (hold > 0) { hold -= 1 / 60; return { mx: goal.x, my: goal.y, kick: hold > 0 }; }
    if (facingGoal && dist(me.pos, b) < 40 && r() < 0.05) hold = 0.15 + r() * 0.5;
    // Reaction lag: sloppy aim at the ball.
    return { mx: to.x + (r() - 0.5) * 0.6, my: to.y + (r() - 0.5) * 0.6, kick: false };
  };
}

for (const d of ['classic', 'rookie', 'pro', 'legend'] as Difficulty[]) {
  let w = 0, dr = 0, l = 0, gf = 0, ga = 0;
  for (let s = 0; s < 20; s++) {
    const m = new Match();
    const human = proxy(s + 1);
    const cpu = makeAI(1, d, s + 77);
    for (let i = 0; i < 60 * 200 && m.state !== 'fulltime'; i++) m.step([human(m), cpu.update(m)]);
    gf += m.score[0]; ga += m.score[1];
    if (m.score[0] > m.score[1]) w++; else if (m.score[0] === m.score[1]) dr++; else l++;
  }
  console.log(`casual human vs ${d.padEnd(7)}  human W${w} D${dr} L${l}  goals ${(gf / 20).toFixed(1)}-${(ga / 20).toFixed(1)}`);
}
