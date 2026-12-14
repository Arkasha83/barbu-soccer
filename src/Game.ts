// Game controller: menus, the fixed-step loop, input → match → AI → renderer/audio.

import { BarbuAI, DIFFICULTY, makeAI, type Controller, type Difficulty } from './ai/BarbuAI';
import { Match } from './engine/Match';
import { PHYS, type Barbu, type PlayerInput, type Team } from './engine/types';
import { Input } from './input/Input';
import { BARBU_COLORS, Renderer } from './render/Renderer';
import { Audio } from './services/Audio';
import { loadSave, writeSave, type Save } from './services/Storage';

type Mode = { humans: 1; difficulty: Difficulty } | { humans: 2 };

const DIFF_INFO: Record<Difficulty, { name: string; blurb: string }> = {
  classic: { name: 'CLASSIC 2008', blurb: 'The original AI: runs straight at the ball.' },
  rookie: { name: DIFFICULTY.rookie.label, blurb: 'Slow to react, chases everything.' },
  pro: { name: DIFFICULTY.pro.label, blurb: 'Reads the ball, defends goal-side.' },
  legend: { name: DIFFICULTY.legend.label, blurb: 'Predicts 2 s ahead. Picks corners.' },
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

export class Game {
  private save: Save = loadSave();
  private renderer: Renderer;
  private audio = new Audio();
  private input: Input;
  private match: Match | null = null;
  private mode: Mode = { humans: 1, difficulty: 'pro' };
  private ai: Controller | null = null;
  private aiTeam: Team = 1;
  private paused = false;
  private menuOpen = true;
  private acc = 0;
  private last = performance.now();
  private finished = false;

  constructor() {
    const canvas = $<HTMLCanvasElement>('#pitch');
    this.renderer = new Renderer(canvas);
    this.input = new Input($('.stage'), $('.touch-stick'), $('.touch-kick'));
    this.input.onPause = () => this.togglePause();
    this.input.onToggleAI = () => this.toggleAIView();
    this.audio.muted = this.save.muted;
    const fit = () => {
      this.renderer.fit($('.stage'));
      const c = $('#pitch');
      const f = $('.frame');
      f.style.width = c.style.width;
      f.style.height = c.style.height;
    };
    new ResizeObserver(fit).observe($('.stage'));
    $('#btn-pause').addEventListener('click', () => this.togglePause());
    $('#btn-sound').addEventListener('click', () => { this.save.muted = !this.save.muted; this.audio.setMuted(this.save.muted); writeSave(this.save); this.syncButtons(); });
    $('#btn-ai').addEventListener('click', () => this.toggleAIView());
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.match && !this.menuOpen && !this.paused && !this.finished) this.togglePause(); });
    document.addEventListener('pointerdown', () => this.audio.unlock(), { once: false });
    document.addEventListener('keydown', () => this.audio.unlock());
    this.syncButtons();
  }

  async boot(): Promise<void> {
    await this.renderer.load();
    // A demo match plays behind the title screen: Legend vs Pro.
    this.startMatch({ humans: 1, difficulty: 'pro' }, 'blond', true);
    this.titleScreen();
    requestAnimationFrame((t) => this.frame(t));
  }

  // ---------- loop ----------

  private frame(t: number): void {
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    const m = this.match;
    if (m) {
      if (!this.paused) {
        this.acc += dt;
        while (this.acc >= PHYS.dt) {
          this.acc -= PHYS.dt;
          this.stepMatch(m);
        }
      }
      this.renderer.render(m, this.paused ? 0 : dt, {
        labels: this.labels(),
        aiView: this.save.aiView && this.ai instanceof BarbuAI && !this.demo ? { team: this.aiTeam, debug: this.ai.debug } : null,
      });
      this.updateHUD(m);
    }
    requestAnimationFrame((n) => this.frame(n));
  }

  private demo = false;
  private demoAI: Controller | null = null;

  private stepMatch(m: Match): void {
    let inputs: [PlayerInput, PlayerInput];
    if (this.demo) {
      inputs = [this.demoAI!.update(m), this.ai!.update(m)];
    } else if (this.mode.humans === 2) {
      inputs = [this.input.read(0, 2), this.input.read(1, 2)];
    } else {
      const human = this.input.read(0, 1);
      const cpu = this.ai!.update(m);
      inputs = this.aiTeam === 1 ? [human, cpu] : [cpu, human];
    }
    m.step(inputs);
    this.renderer.onEvents(m, m.events);
    if (!this.demo) this.audio.onEvents(m, m.events);
    if (m.events.some((e) => e.kind === 'fulltime')) {
      if (this.demo) { setTimeout(() => this.demo && this.startMatch({ humans: 1, difficulty: 'pro' }, 'blond', true), 1500); return; }
      this.finished = true;
      setTimeout(() => this.fullTime(m), 1400);
    }
  }

  private labels(): [string, string] {
    if (this.demo) return ['CPU', 'CPU'];
    if (this.mode.humans === 2) return ['P1', 'P2'];
    return this.aiTeam === 1 ? ['P1', 'CPU'] : ['CPU', 'P1'];
  }

  // ---------- match setup ----------

  private startMatch(mode: Mode, barbu: Barbu, demo = false): void {
    this.mode = mode;
    this.demo = demo;
    this.finished = false;
    this.paused = false;
    const other: Barbu = barbu === 'blond' ? 'brun' : 'blond';
    this.match = new Match({ barbus: [barbu, other], duration: demo ? 60 : undefined });
    this.aiTeam = 1;
    if (demo) {
      this.demoAI = makeAI(0, 'legend', Date.now() & 0xffff);
      this.ai = makeAI(1, 'pro', (Date.now() >> 4) & 0xffff);
    } else {
      this.ai = mode.humans === 1 ? makeAI(1, mode.difficulty, Date.now() & 0xffff) : null;
      this.audio.setCrowd(0.3);
    }
    this.renderer.onEvents(this.match, []);
    this.syncButtons();
  }

  // ---------- HUD ----------

  private hudKey = '';

  private updateHUD(m: Match): void {
    const [a, b] = m.players;
    const key = `${m.score}|${m.minute}|${a.barbu}|${this.menuOpen}|${this.demo}`;
    if (key === this.hudKey) return;
    this.hudKey = key;
    const ca = BARBU_COLORS[a.barbu];
    const cb = BARBU_COLORS[b.barbu];
    $('#hud-a-name').textContent = ca.name.replace('BARBU ', '');
    $('#hud-b-name').textContent = cb.name.replace('BARBU ', '');
    $('#hud-a').style.setProperty('--team', ca.main);
    $('#hud-b').style.setProperty('--team', cb.main);
    $('#hud-a-score').textContent = String(m.score[0]);
    $('#hud-b-score').textContent = String(m.score[1]);
    $('#hud-clock').textContent = `${String(m.minute).padStart(2, '0')}'`;
    document.body.classList.toggle('in-menu', this.menuOpen);
  }

  private syncButtons(): void {
    $('#btn-sound').classList.toggle('off', this.save.muted);
    $('#btn-ai').classList.toggle('on', this.save.aiView);
    $('#btn-ai').style.display = this.mode.humans === 1 && !this.demo ? '' : 'none';
  }

  private toggleAIView(): void {
    if (this.mode.humans !== 1 || this.demo) return;
    this.save.aiView = !this.save.aiView;
    writeSave(this.save);
    this.syncButtons();
  }

  // ---------- screens ----------

  private screen(html: string, cls = ''): HTMLElement {
    const root = $('#screens');
    root.innerHTML = `<div class="screen ${cls}">${html}</div>`;
    this.menuOpen = true;
    document.body.classList.add('in-menu');
    const el = root.firstElementChild as HTMLElement;
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => this.audio.click()));
    (el.querySelector('button.primary') as HTMLButtonElement | null)?.focus();
    return el;
  }

  private closeScreen(): void {
    $('#screens').innerHTML = '';
    this.menuOpen = false;
    document.body.classList.remove('in-menu');
  }

  private titleScreen(): void {
    this.audio.setCrowd(0);
    const el = this.screen(`
      <img class="title-art" src="original/images/title.png" alt="Barbu Dent Bleu Soccer" width="125" height="156">
      <div class="remaster">REMASTERED</div>
      <div class="menu">
        <button class="primary" data-go="1p">1 PLAYER</button>
        <button data-go="2p">2 PLAYERS</button>
        <button class="ghost" data-go="help">HOW TO PLAY</button>
      </div>
      <div class="credit">ARKACORP 2008 · REMAKE 2026</div>`, 'title');
    el.querySelector('[data-go="1p"]')!.addEventListener('click', () => { this.audio.play('jingle', 0.7); this.setupScreen(); });
    el.querySelector('[data-go="2p"]')!.addEventListener('click', () => { this.audio.play('jingle', 0.7); this.twoPlayerScreen(); });
    el.querySelector('[data-go="help"]')!.addEventListener('click', () => this.helpScreen(() => this.titleScreen()));
  }

  private sprite(barbu: Barbu): string {
    // Relative URL so the build works from any folder (e.g. /Games/BarbuSoccer/).
    return `<span class="spr" style="background-image:url(original/images/walk-${barbu}.png)"></span>`;
  }

  private setupScreen(): void {
    const diffs: Difficulty[] = ['classic', 'rookie', 'pro', 'legend'];
    const el = this.screen(`
      <h2>1 PLAYER</h2>
      <div class="label">PLAY AS</div>
      <div class="pick barbus">
        ${(['blond', 'brun'] as Barbu[]).map((b) => `<button class="barbu ${this.save.barbu === b ? 'sel' : ''}" data-b="${b}" style="--team:${BARBU_COLORS[b].main}">${this.sprite(b)}<span>${BARBU_COLORS[b].name}</span></button>`).join('')}
      </div>
      <div class="label">OPPONENT</div>
      <div class="pick diffs">
        ${diffs.map((d) => { const r = this.save.record[d]; return `<button class="diff ${this.save.difficulty === d ? 'sel' : ''}" data-d="${d}"><b>${DIFF_INFO[d].name}</b><small>${DIFF_INFO[d].blurb}</small><i>W${r[0]} D${r[1]} L${r[2]}</i></button>`; }).join('')}
      </div>
      <div class="menu row">
        <button class="ghost" data-go="back">BACK</button>
        <button class="primary" data-go="start">KICK OFF</button>
      </div>`, 'setup');
    el.querySelectorAll<HTMLButtonElement>('.barbu').forEach((b) => b.addEventListener('click', () => {
      this.save.barbu = b.dataset.b as Barbu;
      el.querySelectorAll('.barbu').forEach((x) => x.classList.toggle('sel', x === b));
    }));
    el.querySelectorAll<HTMLButtonElement>('.diff').forEach((b) => b.addEventListener('click', () => {
      this.save.difficulty = b.dataset.d as Difficulty;
      el.querySelectorAll('.diff').forEach((x) => x.classList.toggle('sel', x === b));
    }));
    el.querySelector('[data-go="back"]')!.addEventListener('click', () => this.titleScreen());
    el.querySelector('[data-go="start"]')!.addEventListener('click', () => {
      writeSave(this.save);
      this.closeScreen();
      this.startMatch({ humans: 1, difficulty: this.save.difficulty }, this.save.barbu);
    });
  }

  private twoPlayerScreen(): void {
    const el = this.screen(`
      <h2>2 PLAYERS</h2>
      <div class="versus">
        <div style="--team:${BARBU_COLORS.blond.main}">${this.sprite('blond')}<b>P1 · BARBU BLOND</b><small>WASD MOVE · SPACE KICK<br>OR GAMEPAD 1</small></div>
        <div class="vs">VS</div>
        <div style="--team:${BARBU_COLORS.brun.main}">${this.sprite('brun')}<b>P2 · BARBU BRUN</b><small>ARROWS MOVE · ENTER KICK<br>OR GAMEPAD 2</small></div>
      </div>
      <p class="hint">Hold kick to charge a power shot, tap to pass.</p>
      <div class="menu row">
        <button class="ghost" data-go="back">BACK</button>
        <button class="primary" data-go="start">KICK OFF</button>
      </div>`, 'setup');
    el.querySelector('[data-go="back"]')!.addEventListener('click', () => this.titleScreen());
    el.querySelector('[data-go="start"]')!.addEventListener('click', () => { this.closeScreen(); this.startMatch({ humans: 2 }, 'blond'); });
  }

  private helpScreen(back: () => void): void {
    const el = this.screen(`
      <h2>HOW TO PLAY</h2>
      <ul class="help">
        <li><b>MOVE</b> WASD or arrow keys · gamepad stick · touch: drag on the left</li>
        <li><b>KICK</b> Space or Enter · gamepad A · touch: KICK button</li>
        <li><b>TAP</b> kick for a pass, <b>HOLD</b> to charge a power shot; it fires when you let go</li>
        <li><b>DRIBBLE</b> just run into the ball, like in 2008</li>
        <li>The boards are solid: bank the ball off them</li>
        <li><b>V</b> shows the AI's thinking · <b>P</b> or <b>ESC</b> pauses</li>
      </ul>
      <div class="menu"><button class="primary" data-go="back">OK</button></div>`, 'help-screen');
    el.querySelector('[data-go="back"]')!.addEventListener('click', back);
  }

  private togglePause(): void {
    if (!this.match || this.demo || this.finished) return;
    if (this.paused) { this.paused = false; this.closeScreen(); this.audio.setCrowd(0.3); return; }
    if (this.menuOpen) return;
    this.paused = true;
    this.audio.setCrowd(0);
    const el = this.screen(`
      <h2>PAUSED</h2>
      <div class="menu">
        <button class="primary" data-go="resume">RESUME</button>
        <button data-go="restart">RESTART MATCH</button>
        <button data-go="help">HOW TO PLAY</button>
        <button class="ghost" data-go="quit">QUIT TO TITLE</button>
      </div>`, 'pause');
    el.querySelector('[data-go="resume"]')!.addEventListener('click', () => this.togglePause());
    el.querySelector('[data-go="restart"]')!.addEventListener('click', () => { this.closeScreen(); this.startMatch(this.mode, this.match!.players[0].barbu); });
    el.querySelector('[data-go="help"]')!.addEventListener('click', () => this.helpScreen(() => { this.paused = false; this.togglePause(); }));
    el.querySelector('[data-go="quit"]')!.addEventListener('click', () => { this.startMatch({ humans: 1, difficulty: 'pro' }, 'blond', true); this.titleScreen(); });
  }

  private fullTime(m: Match): void {
    const [a, b] = m.score;
    const winner: Team | null = a === b ? null : a > b ? 0 : 1;
    // The original's end-of-match lines.
    const title = winner === null ? 'BARBU DRAW!' : `${BARBU_COLORS[m.players[winner].barbu].name} WINS!`;
    let sub = '';
    if (this.mode.humans === 1) {
      const human: Team = this.aiTeam === 1 ? 0 : 1;
      const r = this.save.record[this.mode.difficulty];
      if (winner === null) { r[1]++; sub = 'A HARD-FOUGHT DRAW'; }
      else if (winner === human) { r[0]++; sub = `YOU BEAT ${DIFF_INFO[this.mode.difficulty].name}`; }
      else { r[2]++; sub = `${DIFF_INFO[this.mode.difficulty].name} WINS THIS ONE`; }
      writeSave(this.save);
    }
    const total = m.stats.possession[0] + m.stats.possession[1] || 1;
    const pos = [Math.round((m.stats.possession[0] / total) * 100), 0];
    pos[1] = 100 - pos[0];
    const ca = BARBU_COLORS[m.players[0].barbu];
    const cb = BARBU_COLORS[m.players[1].barbu];
    const row = (label: string, x: string | number, y: string | number) => `<tr><td>${x}</td><th>${label}</th><td>${y}</td></tr>`;
    const el = this.screen(`
      <div class="kicker">FULL TIME</div>
      <h2>${title}</h2>
      ${sub ? `<div class="sub">${sub}</div>` : ''}
      <div class="final"><span style="color:${ca.main}">${a}</span> - <span style="color:${cb.main}">${b}</span></div>
      <table class="stats">
        ${row('SHOTS', m.stats.shots[0], m.stats.shots[1])}
        ${row('ON TARGET', m.stats.onTarget[0], m.stats.onTarget[1])}
        ${row('POSSESSION', `${pos[0]}%`, `${pos[1]}%`)}
      </table>
      <div class="sub small">FASTEST SHOT ${Math.round(m.stats.topSpeed / 4)} KM/H</div>
      <div class="menu row">
        <button class="ghost" data-go="menu">MENU</button>
        <button class="primary" data-go="again">REMATCH</button>
      </div>`, 'fulltime');
    el.querySelector('[data-go="again"]')!.addEventListener('click', () => { this.closeScreen(); this.startMatch(this.mode, m.players[0].barbu); });
    el.querySelector('[data-go="menu"]')!.addEventListener('click', () => { this.startMatch({ humans: 1, difficulty: 'pro' }, 'blond', true); this.titleScreen(); });
  }
}
