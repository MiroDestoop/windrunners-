// Computer players. They see only what a person at the table sees: the dice in a bag are known,
// their order is not, so risk is estimated by sampling from the bag's contents.
import { BAZAAR, DICE, faceOf } from './dice';
import { DRAW_CLIMB, MAX_HULL } from './rules';
import {
  crashSave, currentPlayer, drawable, gemsLeft, hullNow, hullPrice, rerollsLeft, stormLoad, tally, toGo, whyCant,
} from './engine';
import { FORK, distance } from './track';
import type { Action, Die, DieType, GameState } from './types';

export type BotLevel = 'easy' | 'normal' | 'bold';

export const BOT_LEVELS: { id: BotLevel; name: string }[] = [
  { id: 'easy', name: 'Easy' },
  { id: 'normal', name: 'Normal' },
  { id: 'bold', name: 'Bold' },
];

/** Highest crash chance the bot accepts for one more climb. */
const RISK: Record<BotLevel, number> = { easy: 0.25, normal: 0.45, bold: 0.6 };

const USEFUL = new Set(['gust', 'gem', 'compass', 'lantern']);

/** Chance that one more climb crashes, by sampling the dice that would be rolled. */
export function crashChance(s: GameState, rnd: () => number, samples = 300): number {
  const p = currentPlayer(s);
  const margin = hullNow(s) - stormLoad(s);
  const unkept = s.turn.pool.length - (s.turn.kept.some((d) => d.fresh) || s.turn.pool.length === 0 ? 0 : 1);
  const source: Die[] = p.bag.length >= DRAW_CLIMB ? p.bag : [...p.bag, ...p.discard];
  const toDraw = Math.min(DRAW_CLIMB, drawable(p));
  const rolling: Die[][] = [];
  let crashes = 0;
  for (let i = 0; i < samples; i++) {
    const pick = [...source];
    const dice: Die[] = s.turn.pool.slice(0, unkept);
    for (let k = 0; k < toDraw && pick.length > 0; k++) dice.push(pick.splice(Math.floor(rnd() * pick.length), 1)[0]);
    rolling.push(dice);
    let load = 0;
    for (const d of dice) {
      if (DICE[d.type].auto) continue;
      const k = faceOf(d.type, Math.floor(rnd() * 6)).kind;
      if (k === 'storm') load++;
      else if (k === 'shield') load--;
    }
    if (load >= margin) crashes++;
  }
  return crashes / samples;
}

function dieValue(type: DieType, s: GameState): number {
  const p = currentPlayer(s);
  const left = toGo(p);
  const late = left < 14;
  const base: Record<DieType, number> = {
    white: 0, tailwind: 6, merchant: late ? 2 : 5, ballast: 5.5, lantern: 5, compass: 7, anchor: 8,
  };
  return base[type];
}

function shopAction(s: GameState, level: BotLevel, rnd: () => number): Action {
  const p = currentPlayer(s);
  const gems = gemsLeft(s);
  if (p.hull < MAX_HULL && p.crashes >= 1 + p.hullUps * 2 && gems >= hullPrice(p) && toGo(p) > 10) return { type: 'buyHull' };
  const options = BAZAAR.filter((t) => !whyCant(s, { type: 'buy', die: t }))
    .map((t) => ({ t, v: dieValue(t, s) + (level === 'easy' ? rnd() * 4 : 0) + DICE[t].price * 0.3 }))
    .filter((o) => o.v > 0)
    .sort((a, b) => b.v - a.v);
  if (options.length > 0) return { type: 'buy', die: options[0].t };
  return { type: 'endTurn' };
}

function rollAction(s: GameState, level: BotLevel, rnd: () => number): Action {
  const p = currentPlayer(s);
  const t = s.turn;
  // The jet stream is only worth it with a strong hull.
  if (p.node <= FORK) {
    const want = p.hull >= 4 ? 'high' : 'low';
    if (p.route !== want) return { type: 'route', route: want };
  }
  // A lantern first saves a storm, otherwise rerolls a blank.
  if (rerollsLeft(s) > 0) {
    const storm = t.kept.find((d) => faceOf(d.type, d.face).kind === 'storm');
    if (storm && stormLoad(s) >= hullNow(s) - 1) return { type: 'reroll', uid: storm.uid };
    const blank = t.pool.find((d) => faceOf(d.type, d.face).kind === 'blank');
    if (blank) return { type: 'reroll', uid: blank.uid };
    if (storm) return { type: 'reroll', uid: storm.uid };
  }
  const useful = t.pool.find((d) => USEFUL.has(faceOf(d.type, d.face).kind));
  if (useful) return { type: 'keep', uid: useful.uid };

  const v = tally(t.kept);
  // Already enough wind to reach the finish: take it.
  const dist = distance(p.node, p.route);
  if (!s.finalRound && v.gust >= dist) return { type: 'land' };
  let risk = RISK[level];
  if (s.finalRound) risk += 0.25;
  if (whyCant(s, { type: 'climb' }) && !(t.pool.length > 0 && !t.kept.some((d) => d.fresh))) return { type: 'land' };
  if (drawable(p) + t.pool.length === 0) return { type: 'land' };
  const chance = crashChance(s, rnd);
  if (chance > risk) return { type: 'land' };
  // Climbing needs one die kept from this roll.
  if (t.pool.length > 0 && !t.kept.some((d) => d.fresh)) return { type: 'keep', uid: t.pool[0].uid };
  return { type: 'climb' };
}

/** One action for the player whose turn it is. */
export function chooseAction(s: GameState, level: BotLevel, rnd: () => number = Math.random): Action {
  const p = currentPlayer(s);
  switch (s.phase) {
    case 'crash': {
      const v = crashSave(s.turn.kept);
      const moveWorth = v.gust * (toGo(p) < 12 ? 1.6 : 1);
      return { type: 'crashTake', take: moveWorth >= v.gem * 0.8 ? 'move' : 'buy' };
    }
    case 'shop':
      return shopAction(s, level, rnd);
    case 'roll':
      return rollAction(s, level, rnd);
    case 'done':
      return { type: 'endTurn' };
  }
}
