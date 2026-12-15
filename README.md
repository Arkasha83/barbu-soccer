# Barbu Dent Bleu Soccer (2026 remake)

[![CI](https://github.com/Arkasha83/barbu-soccer/actions/workflows/ci.yml/badge.svg)](https://github.com/Arkasha83/barbu-soccer/actions/workflows/ci.yml)

**[▶ Play it in your browser](https://chris-ferrario.com/games/barbu-soccer)**

![Barbu Dent Bleu Soccer in play, with the AI view showing the opponent's predicted ball path](docs/screenshot.jpg)


A web remake of *Barbu Dent Bleu Soccer*, a 1-v-1 football game I made for J2ME phones in 2008 (ArkaCorp). It keeps the original's sprites, sounds, walled pitch, momentum physics and "GOAL!!!!" card, and adds a kick/power-shot button, a landscape pitch, and a new AI opponent.

Play it: `npm install`, then `npm run dev` (http://localhost:5174).

The original 2008 J2ME source (NetBeans project, MIDP 2.0) is kept unchanged in [`j2me-2008/`](j2me-2008/).

## The AI

The 2008 AI ran straight at the ball. That version is still in the game as **Classic 2008**. The new AI (`src/ai/BarbuAI.ts`) uses the same controls a human does (move plus a kick button) and cannot touch the physics. Each think:

1. **Predicts** the ball's path by running the real ball physics forward (`predictBall`), including bounces off the boards.
2. **Races** for it. It finds the earliest point on that path it can reach *from behind the ball*, for each way of playing it (a shot at goal, a knock up-field, a clearance). It also finds the earliest point the opponent can reach at all.
3. **Picks a mode** from the two times:
   - **attack:** it wins the race. It goes to the approach point, then dribbles, or winds up a charged shot at the corner away from the opponent.
   - **clear:** the ball is near its own goal. It hoofs it toward a wing.
   - **defend:** the opponent gets there first. It shadows goal-side, and near its goal it body-blocks the shot line.
4. **Steers** every frame. It walks around the ball rather than through it (no own goals), and keeps holding a charged kick until it is lined up, because a release always kicks.

Difficulty changes only human-like limits: reaction time, top speed, aim error, how far ahead it predicts, and shooting range.

Press **V** in a 1-player match to see its thinking: the predicted path, the point it plans to meet the ball, its target, its aim line, its mode, and the race times.

`npm run sim` plays an AI-vs-AI tournament and prints the results. Over 20 matches each (wins-draws-losses):
- Legend vs Rookie: 12-8-0
- Legend vs Pro: 8-12-0
- Legend vs Classic: 10-8-2

AI-vs-AI games are low-scoring because both sides defend goal-side; against a scripted "casual human", Pro wins 18 of 20 and Legend 19 of 20.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on port 5174 |
| `npm test` | Vitest: physics, match flow, kicks and dribbling, AI behaviour |
| `npm run sim [n]` | AI-vs-AI tournament, n matches per pairing |
| `npm run build` | Type-check and build static files into `dist/` (relative paths, works from any folder) |

## Layout

- `src/engine/`: pure TypeScript simulation (`Match`, `physics`) at a fixed 60 Hz. No DOM, so it runs in tests and sims.
- `src/ai/`: `BarbuAI` (predictive), `ClassicAI` (the 2008 chaser).
- `src/render/`: 640x360 pixel-art renderer and a 3x5 bitmap font.
- `src/input/`: keyboard, gamepad and touch.
- `src/services/`: Web Audio (the original WAVs plus synthesized extras) and saves.
- `public/original/`: the 2008 sprites and sounds, unchanged.

## Controls

| | Move | Kick (tap = pass, hold = power shot) |
| --- | --- | --- |
| 1 player | WASD or arrows, gamepad, touch stick | Space / Enter, gamepad A, touch KICK |
| 2 players, P1 | WASD | Space |
| 2 players, P2 | Arrows | Enter |

P or Esc pauses. V toggles the AI view.
