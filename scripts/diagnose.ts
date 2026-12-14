// Plays one AI match and logs every goal with how it happened.
import { BarbuAI, makeAI, type Difficulty } from '../src/ai/BarbuAI';
import { Match } from '../src/engine/Match';
const [a, b] = (process.argv.slice(2, 4) as Difficulty[]);
const m = new Match();
const ctl = [makeAI(0, a ?? 'legend', 2), makeAI(1, b ?? 'classic', 12)];
const modes: Record<string, number> = {};
const trail: string[] = [];
for (let i = 0; i < 60 * 200 && m.state !== 'fulltime'; i++) {
  const ins: [ReturnType<typeof ctl[0]['update']>, ReturnType<typeof ctl[0]['update']>] = [ctl[0].update(m), ctl[1].update(m)];
  m.step(ins);
  const dbg = (ctl[0] as BarbuAI).debug;
  if (dbg && m.state === 'play') modes[dbg.mode] = (modes[dbg.mode] ?? 0) + 1;
  if (i % 4 === 0 && m.state === "play") {
    const p = m.players[0];
    trail.push(`t=${m.elapsed.toFixed(1)} ball(${m.ball.pos.x.toFixed(0)},${m.ball.pos.y.toFixed(0)} v${Math.hypot(m.ball.vel.x, m.ball.vel.y).toFixed(0)}) ai(${p.pos.x.toFixed(0)},${p.pos.y.toFixed(0)}) mode=${dbg?.mode} tgt(${dbg?.target.x.toFixed(0)},${dbg?.target.y.toFixed(0)}) myT=${dbg?.myT.toFixed(2)} oppT=${dbg?.oppT.toFixed(2)} opp(${m.players[1].pos.x.toFixed(0)},${m.players[1].pos.y.toFixed(0)})`);
    if (trail.length > 30) trail.shift();
  }
  for (const e of m.events) {
    if (e.kind === 'goal') {
      console.log(`GOAL scorer=${e.scorer} own=${e.ownGoal} at t=${m.elapsed.toFixed(1)} score=${m.score}`);
      console.log('  ' + trail.slice(-14).join('\n  '));
    }
    if (e.kind === 'kick') console.log(`  kick team=${e.team} power=${e.power.toFixed(0)} at (${e.at.x.toFixed(0)},${e.at.y.toFixed(0)}) t=${m.elapsed.toFixed(1)}`);
  }
}
console.log('final', m.score, 'modes', modes);
