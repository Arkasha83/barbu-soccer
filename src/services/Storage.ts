// Settings and head-to-head record, saved in localStorage (in-memory if unavailable).

import type { Difficulty } from '../ai/BarbuAI';
import type { Barbu } from '../engine/types';

export interface Save {
  muted: boolean;
  aiView: boolean;
  barbu: Barbu;
  difficulty: Difficulty;
  /** Results of 1-player matches per difficulty: wins, draws, losses. */
  record: Record<Difficulty, [number, number, number]>;
}

const KEY = 'barbu-soccer:save';

const fresh = (): Save => ({
  muted: false,
  aiView: false,
  barbu: 'blond',
  difficulty: 'pro',
  record: { classic: [0, 0, 0], rookie: [0, 0, 0], pro: [0, 0, 0], legend: [0, 0, 0] },
});

export function loadSave(): Save {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    const s = JSON.parse(raw) as Partial<Save>;
    const f = fresh();
    return { ...f, ...s, record: { ...f.record, ...(s.record ?? {}) } };
  } catch {
    return fresh();
  }
}

export function writeSave(s: Save): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: keep in memory */ }
}
