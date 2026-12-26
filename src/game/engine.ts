// The rules. applyAction is pure: it works on a copy and returns the new state or an error.
// All randomness comes from the seed in the state, so a game can be replayed exactly.
import { BAZAAR, DICE, faceOf } from './dice';
import {
  ANCHOR_SUPPLY, BASE_HULL, CURRENT_BOOST, DRAW_CLIMB, DRAW_START, GEM_SPACE_BONUS, HIGH_HULL_PENALTY, HULL_PRICE,
  HULL_STEP, MAX_HULL, MAX_PLAYERS, MIN_PLAYERS, PLAYER_COLORS, START_DICE, SUPPLY_BASE,
} from './rules';
import { FINISH, distance, nextNode, node, onHigh } from './track';
import type { Action, Die, DieType, GameState, PlayerState, Result, TurnState } from './types';

// ---------- randomness ----------

export function rand(s: GameState): number {
  let t = (s.rng = (s.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffle<T>(s: GameState, arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand(s) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------- setup ----------

function emptyTurn(): TurnState {
  return { pool: [], kept: [], rerollsUsed: 0, hullBonus: 0, gems: 0, spent: 0, crashed: false, climbs: 0 };
}

function newDie(s: GameState, type: DieType): Die {
  return { uid: `d${s.nextUid++}`, type, face: -1, rolls: 0 };
}

export function createGame(names: string[], seed: number): GameState {
  if (names.length < MIN_PLAYERS || names.length > MAX_PLAYERS) {
    throw new Error(`A game needs ${MIN_PLAYERS}–${MAX_PLAYERS} players`);
  }
  const s: GameState = {
    rng: seed | 0, seq: 0, players: [], current: 0, round: 1, phase: 'roll', turn: emptyTurn(),
    supply: {} as Record<DieType, number>, finalRound: false, log: [], lastMove: null, ranking: null, nextUid: 1,
  };
  for (const t of BAZAAR) s.supply[t] = t === 'anchor' ? ANCHOR_SUPPLY + Math.floor(names.length / 2) : SUPPLY_BASE + names.length;
  s.supply.white = 0;
  s.players = names.map((name, id) => {
    const p: PlayerState = {
      id, name, color: PLAYER_COLORS[id], bag: [], discard: [], node: 0, over: 0, route: 'low',
      hull: BASE_HULL, hullUps: 0, patch: 0, crashes: 0, finished: false,
    };
    for (let i = 0; i < START_DICE; i++) p.bag.push(newDie(s, 'white'));
    shuffle(s, p.bag);
    return p;
  });
  log(s, `Round 1. ${s.players[0].name} starts.`);
  startTurn(s);
  return s;
}

// ---------- helpers for the UI and the bot ----------

export function currentPlayer(s: GameState): PlayerState {
  return s.players[s.current];
}

/** Hull for this turn: base hull, plus a Hull Patch, minus thin air on the high route. */
export function hullNow(s: GameState, p = currentPlayer(s)): number {
  return p.hull + s.turn.hullBonus - (onHigh(p.node) ? HIGH_HULL_PENALTY : 0);
}

export interface Tally {
  gust: number;
  gem: number;
  storms: number;
  shields: number;
  lanterns: number;
}

/** What the gondola is worth right now. */
export function tally(dice: Die[]): Tally {
  const t: Tally = { gust: 0, gem: 0, storms: 0, shields: 0, lanterns: 0 };
  for (const d of dice) {
    const fc = faceOf(d.type, d.face);
    switch (fc.kind) {
      case 'gust': t.gust += fc.n; break;
      case 'gem': t.gem += fc.n; break;
      case 'storm': t.storms++; break;
      case 'shield': t.shields++; break;
      case 'lantern': t.lanterns++; break;
      case 'compass': t.gust += Math.floor(dice.length / 3); break;
      case 'anchor': t.gust++; t.gem++; break;
      case 'blank': break;
    }
  }
  return t;
}

/** After a crash you keep half (rounded up) of your gusts or of your gems. */
export function crashSave(dice: Die[]): { gust: number; gem: number } {
  const v = tally(dice);
  return { gust: Math.ceil(v.gust / 2), gem: Math.ceil(v.gem / 2) };
}

/** Storms that count against your hull (after shields). */
export function stormLoad(s: GameState): number {
  const t = tally(s.turn.kept);
  return Math.max(0, t.storms - t.shields);
}

export function rerollsLeft(s: GameState): number {
  return tally(s.turn.kept).lanterns - s.turn.rerollsUsed;
}

export function drawable(p: PlayerState): number {
  return p.bag.length + p.discard.length;
}

export function hullPrice(p: PlayerState): number {
  return HULL_PRICE + p.hullUps * HULL_STEP;
}

export function gemsLeft(s: GameState): number {
  return s.turn.gems - s.turn.spent;
}

export function diceCount(p: PlayerState): number {
  return p.bag.length + p.discard.length;
}

/** Progress for ranking: spaces done (finish counts extra by overshoot). */
export function toGo(p: PlayerState): number {
  return p.finished ? -p.over : distance(p.node, p.route);
}

// ---------- turn flow ----------

function log(s: GameState, line: string) {
  s.log.push(line);
  if (s.log.length > 80) s.log.splice(0, s.log.length - 80);
}

function draw(s: GameState, p: PlayerState, n: number) {
  for (let i = 0; i < n; i++) {
    if (p.bag.length === 0) {
      if (p.discard.length === 0) return;
      p.bag = shuffle(s, p.discard);
      p.discard = [];
      log(s, `${p.name} refills the basket.`);
    }
    const d = p.bag.pop()!;
    if (DICE[d.type].auto) {
      d.face = 0;
      d.locked = true;
      d.rolls++;
      s.turn.kept.push(d);
    } else {
      s.turn.pool.push(d);
    }
  }
}

function rollDie(s: GameState, d: Die) {
  d.face = Math.floor(rand(s) * 6);
  d.rolls++;
}

/** Rolls the pool, locks storms and shields, and checks for a crash. */
function rollPool(s: GameState, dice = s.turn.pool) {
  for (const d of dice) rollDie(s, d);
  lockForced(s);
  checkCrash(s);
}

function lockForced(s: GameState) {
  const t = s.turn;
  for (const d of [...t.pool]) {
    const k = faceOf(d.type, d.face).kind;
    if (k === 'storm' || k === 'shield') {
      t.pool.splice(t.pool.indexOf(d), 1);
      d.locked = true;
      d.fresh = false;
      t.kept.push(d);
    }
  }
}

function checkCrash(s: GameState) {
  if (stormLoad(s) >= hullNow(s)) {
    s.phase = 'crash';
    s.turn.crashed = true;
    const p = currentPlayer(s);
    p.crashes++;
    log(s, `⚡ ${p.name} is caught in the storm and crashes!`);
  }
}

function startTurn(s: GameState) {
  const p = currentPlayer(s);
  s.turn = emptyTurn();
  s.turn.hullBonus = p.patch;
  p.patch = 0;
  s.phase = 'roll';
  draw(s, p, DRAW_START);
  rollPool(s);
}

/** Moves the player step by step, then resolves the space they end on. */
function move(s: GameState, steps: number) {
  const p = currentPlayer(s);
  const from = p.node;
  const path: number[] = [];
  const walk = (n: number) => {
    for (let i = 0; i < n; i++) {
      if (p.node === FINISH) p.over++;
      else p.node = nextNode(p.node, p.route);
      path.push(p.node);
    }
  };
  walk(steps);
  if (steps > 0 && p.node !== FINISH) {
    const kind = node(p.node).kind;
    if (kind === 'current') {
      log(s, `🌀 An air current carries ${p.name} ${CURRENT_BOOST} spaces further.`);
      walk(CURRENT_BOOST);
    } else if (kind === 'gem') {
      s.turn.gems += GEM_SPACE_BONUS;
      log(s, `💎 ${p.name} finds ${GEM_SPACE_BONUS} gems in a cloud.`);
    }
  }
  if (path.length > 0) s.lastMove = { player: p.id, from, path, seq: s.seq };
  if (p.node === FINISH && !p.finished) {
    p.finished = true;
    if (!s.finalRound) {
      s.finalRound = true;
      log(s, `🏁 ${p.name} crosses the finish line! This is the final round.`);
    } else {
      log(s, `🏁 ${p.name} crosses the finish line too!`);
    }
  }
}

function endTurn(s: GameState) {
  const p = currentPlayer(s);
  for (const d of [...s.turn.kept, ...s.turn.pool]) {
    d.locked = false;
    d.fresh = false;
    p.discard.push(d);
  }
  s.turn = emptyTurn();
  const next = (s.current + 1) % s.players.length;
  if (s.finalRound && next === 0) return finishGame(s);
  s.current = next;
  if (next === 0) {
    s.round++;
    log(s, `Round ${s.round}.`);
  }
  startTurn(s);
}

export function rankPlayers(s: GameState): number[] {
  return [...s.players]
    .sort((a, b) => toGo(a) - toGo(b) || diceCount(a) - diceCount(b) || b.id - a.id)
    .map((p) => p.id);
}

function finishGame(s: GameState) {
  s.phase = 'done';
  s.ranking = rankPlayers(s);
  log(s, `🏆 ${s.players[s.ranking[0]].name} wins the race!`);
}

// ---------- actions ----------

export function whyCant(s: GameState, a: Action): string | null {
  const t = s.turn;
  const p = currentPlayer(s);
  if (s.phase === 'done') return 'The race is over.';
  switch (a.type) {
    case 'keep': {
      if (s.phase !== 'roll') return 'You can only keep dice while rolling.';
      if (!t.pool.some((d) => d.uid === a.uid)) return 'That die is not in your roll.';
      return null;
    }
    case 'unkeep': {
      if (s.phase !== 'roll') return 'You can only change your gondola while rolling.';
      const d = t.kept.find((x) => x.uid === a.uid);
      if (!d) return 'That die is not in your gondola.';
      if (d.locked) return 'Storms, shields and anchors stay in the gondola.';
      if (!d.fresh) return 'You kept that die on an earlier roll.';
      return null;
    }
    case 'climb': {
      if (s.phase !== 'roll') return 'You can only climb while rolling.';
      if (t.pool.length > 0 && !t.kept.some((d) => d.fresh)) return 'Keep at least one die from this roll first.';
      if (t.pool.length + drawable(p) === 0) return 'No dice left to roll.';
      return null;
    }
    case 'land':
      return s.phase === 'roll' ? null : 'You can only land while rolling.';
    case 'reroll': {
      if (s.phase !== 'roll') return 'You can only reroll while rolling.';
      if (rerollsLeft(s) <= 0) return 'You need a kept Lantern to reroll.';
      const inPool = t.pool.some((d) => d.uid === a.uid);
      const storm = t.kept.find((d) => d.uid === a.uid && faceOf(d.type, d.face).kind === 'storm');
      if (!inPool && !storm) return 'A Lantern rerolls a die in your roll or a storm in your gondola.';
      return null;
    }
    case 'crashTake':
      return s.phase === 'crash' ? null : 'You did not crash.';
    case 'route': {
      if (s.phase !== 'roll') return 'Choose your route before you land.';
      return null;
    }
    case 'buy': {
      if (s.phase !== 'shop') return 'The Bazaar opens after you land.';
      const def = DICE[a.die];
      if (!def || def.price <= 0) return 'That die is not for sale.';
      if ((s.supply[a.die] ?? 0) <= 0) return `No ${def.name} dice left.`;
      if (gemsLeft(s) < def.price) return `You need ${def.price} gems.`;
      return null;
    }
    case 'buyHull': {
      if (s.phase !== 'shop') return 'The Bazaar opens after you land.';
      if (p.hull >= MAX_HULL) return 'Your hull is as strong as it gets.';
      if (gemsLeft(s) < hullPrice(p)) return `You need ${hullPrice(p)} gems.`;
      return null;
    }
    case 'endTurn':
      return s.phase === 'shop' ? null : s.phase === 'crash' ? 'Choose what to save from the crash first.' : 'Land first.';
  }
}

export function applyAction(state: GameState, a: Action): Result {
  const why = whyCant(state, a);
  if (why) return { ok: false, error: why };
  const s = structuredClone(state);
  s.seq++;
  const t = s.turn;
  const p = currentPlayer(s);
  switch (a.type) {
    case 'keep': {
      const d = t.pool.find((x) => x.uid === a.uid)!;
      t.pool.splice(t.pool.indexOf(d), 1);
      d.fresh = true;
      t.kept.push(d);
      break;
    }
    case 'unkeep': {
      const d = t.kept.find((x) => x.uid === a.uid)!;
      t.kept.splice(t.kept.indexOf(d), 1);
      d.fresh = false;
      t.pool.push(d);
      break;
    }
    case 'climb': {
      for (const d of t.kept) d.fresh = false;
      t.climbs++;
      const before = t.pool.length;
      draw(s, p, DRAW_CLIMB);
      const drawn = t.pool.length - before;
      log(s, `${p.name} climbs higher (${t.pool.length} dice${drawn < DRAW_CLIMB ? ', basket empty' : ''}).`);
      rollPool(s);
      break;
    }
    case 'land': {
      const v = tally(t.kept);
      t.gems += v.gem;
      log(s, `${p.name} lands with ${v.gust} 🍃 and ${v.gem} 💎.`);
      move(s, v.gust);
      s.phase = 'shop';
      break;
    }
    case 'reroll': {
      t.rerollsUsed++;
      let d = t.pool.find((x) => x.uid === a.uid);
      if (!d) {
        d = t.kept.find((x) => x.uid === a.uid)!;
        t.kept.splice(t.kept.indexOf(d), 1);
        d.locked = false;
        t.pool.push(d);
      }
      log(s, `🏮 ${p.name} rerolls a die.`);
      rollPool(s, [d]);
      break;
    }
    case 'crashTake': {
      const v = crashSave(t.kept);
      p.patch = 1;
      if (a.take === 'move') {
        log(s, `${p.name} saves the gusts: ${v.gust} 🍃.`);
        move(s, v.gust);
      } else {
        t.gems += v.gem;
        log(s, `${p.name} saves the gems: ${v.gem} 💎.`);
      }
      s.phase = 'shop';
      break;
    }
    case 'route':
      p.route = a.route;
      break;
    case 'buy': {
      const def = DICE[a.die];
      t.spent += def.price;
      s.supply[a.die]--;
      p.discard.push(newDie(s, a.die));
      log(s, `${p.name} buys a ${def.name}.`);
      break;
    }
    case 'buyHull': {
      t.spent += hullPrice(p);
      p.hull++;
      p.hullUps++;
      log(s, `${p.name} patches the balloon: hull ${p.hull}.`);
      break;
    }
    case 'endTurn':
      endTurn(s);
      break;
  }
  return { ok: true, state: s };
}

/** A short fingerprint of the state, to compare two copies. */
export function stateCheck(s: GameState): string {
  return `${s.seq}:${s.rng}:${s.current}:${s.players.map((p) => `${p.node}.${p.over}.${p.bag.length}`).join(',')}`;
}
