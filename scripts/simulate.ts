// Headless AI-vs-AI tournament. Usage: npx tsx scripts/simulate.ts [matches=20]
// Prints win/draw/loss and goals for each pairing so AI changes can be judged by numbers.

import { makeAI, type Difficulty } from '../src/ai/BarbuAI';
import { Match } from '../src/engine/Match';

export function playMatch(a: Difficulty, b: Difficulty, seed: number, duration = 120): Match {
  const m = new Match({ duration });
  const ctl = [makeAI(0, a, seed), makeAI(1, b, seed + 1000)];
  for (let i = 0; i < 60 * (duration + 60) && m.state !== 'fulltime'; i++) m.step([ctl[0].update(m), ctl[1].update(m)]);
  return m;
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/simulate.ts');
if (isMain) {
  const n = Number(process.argv[2] ?? 20);
  const pairs: [Difficulty, Difficulty][] = [
    ['legend', 'classic'], ['pro', 'classic'], ['rookie', 'classic'],
    ['legend', 'rookie'], ['legend', 'pro'], ['pro', 'rookie'], ['pro', 'pro'],
  ];
  for (const [a, b] of pairs) {
    let w = 0, d = 0, l = 0, ga = 0, gb = 0, shots = 0;
    const t0 = Date.now();
    for (let s = 0; s < n; s++) {
      // Alternate sides so neither AI always defends the same goal.
      const flip = s % 2 === 1;
      const m = flip ? playMatch(b, a, s) : playMatch(a, b, s);
      const [x, y] = flip ? [m.score[1], m.score[0]] : m.score;
      ga += x; gb += y; shots += m.stats.shots[flip ? 1 : 0];
      if (x > y) w++; else if (x === y) d++; else l++;
    }
    console.log(`${a.padEnd(7)} vs ${b.padEnd(7)}  W${String(w).padStart(3)} D${String(d).padStart(3)} L${String(l).padStart(3)}  goals ${(ga / n).toFixed(1)}-${(gb / n).toFixed(1)}  shots/match ${(shots / n).toFixed(1)}  (${Date.now() - t0}ms)`);
  }
}
