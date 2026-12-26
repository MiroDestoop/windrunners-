import { describe, expect, it } from 'vitest';
import { chooseAction, type BotLevel } from './ai';
import { applyAction, createGame } from './engine';
import type { DieType, GameState } from './types';

function mulberry(seed: number) {
  return () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function playOut(levels: BotLevel[], seed: number): { state: GameState; actions: number } {
  let s = createGame(levels.map((l, i) => `${l}${i}`), seed);
  const rnd = mulberry(seed * 7 + 1);
  let actions = 0;
  while (s.phase !== 'done') {
    const a = chooseAction(s, levels[s.current], rnd);
    const r = applyAction(s, a);
    if (!r.ok) throw new Error(`Bot chose an illegal action ${JSON.stringify(a)}: ${r.error}`);
    s = r.state;
    if (++actions > 20000) throw new Error('Game did not finish');
  }
  return { state: s, actions };
}

describe('computer players', () => {
  it('finish a game with only legal actions', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { state } = playOut(['normal', 'easy', 'bold'], seed);
      expect(state.ranking).toHaveLength(3);
    }
  }, 60000);

  it('play a sensible length of game (simulation)', () => {
    const levels: BotLevel[][] = [['normal', 'normal'], ['normal', 'normal', 'normal', 'normal'], ['easy', 'normal', 'bold']];
    const rounds: number[] = [];
    const wins: Record<string, number> = {};
    const bought: Record<string, number> = {};
    let crashes = 0;
    let turns = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const lv = levels[seed % levels.length];
      const { state } = playOut(lv, seed);
      rounds.push(state.round);
      const w = state.players[state.ranking![0]].name.replace(/\d+$/, '');
      if (lv.length === 3) wins[w] = (wins[w] ?? 0) + 1;
      for (const p of state.players) {
        crashes += p.crashes;
        turns += state.round;
        for (const d of [...p.bag, ...p.discard]) bought[d.type] = (bought[d.type] ?? 0) + 1;
      }
    }
    const avg = rounds.reduce((a, b) => a + b, 0) / rounds.length;
    const dice = Object.fromEntries(Object.entries(bought).map(([k, v]) => [k, v] as [DieType, number]));
    console.log(
      `avg rounds ${avg.toFixed(1)} (min ${Math.min(...rounds)}, max ${Math.max(...rounds)}), ` +
        `crash rate ${((crashes / turns) * 100).toFixed(0)}%, 3-player wins ${JSON.stringify(wins)}, dice ${JSON.stringify(dice)}`,
    );
    expect(avg).toBeGreaterThan(8);
    expect(avg).toBeLessThan(18);
  }, 60000);
});
