import { describe, expect, it } from 'vitest';
import { faceOf } from './dice';
import { applyAction, createGame, currentPlayer, hullNow, stormLoad, tally, whyCant } from './engine';
import { BASE_HULL, CURRENT_BOOST, DRAW_START, START_DICE } from './rules';
import { FINISH, FORK, HIGH_START, MERGE, distance, nextNode } from './track';
import type { Action, Die, GameState } from './types';

function act(s: GameState, a: Action): GameState {
  const r = applyAction(s, a);
  if (!r.ok) throw new Error(r.error);
  return r.state;
}

/** Puts a die with a chosen face kind straight into the gondola. */
function rig(s: GameState, kinds: string[]): GameState {
  const c = structuredClone(s);
  c.turn.pool = [];
  c.turn.kept = kinds.map((k, i): Die => {
    const type = k === 'shield' ? 'ballast' : 'white';
    const face = [0, 1, 2, 3, 4, 5].find((f) => faceOf(type, f).kind === k)!;
    return { uid: `r${i}`, type, face, rolls: 1, locked: k === 'storm' || k === 'shield' };
  });
  c.phase = 'roll';
  return c;
}

describe('setup', () => {
  it('deals a bag and starts the first turn', () => {
    const s = createGame(['A', 'B', 'C'], 1);
    expect(s.players).toHaveLength(3);
    const p = currentPlayer(s);
    expect(p.bag.length + s.turn.pool.length + s.turn.kept.length).toBe(START_DICE);
    expect(s.turn.pool.length + s.turn.kept.length).toBe(DRAW_START);
    expect(s.players[1].bag).toHaveLength(START_DICE);
  });

  it('is reproducible from the seed', () => {
    expect(createGame(['A', 'B'], 42)).toEqual(createGame(['A', 'B'], 42));
  });

  it('refuses too few or too many players', () => {
    expect(() => createGame(['A'], 1)).toThrow();
    expect(() => createGame(['A', 'B', 'C', 'D', 'E', 'F'], 1)).toThrow();
  });
});

describe('rolling', () => {
  it('locks storms in the gondola right away', () => {
    for (let seed = 1; seed < 40; seed++) {
      const s = createGame(['A', 'B'], seed);
      expect(s.turn.pool.some((d) => faceOf(d.type, d.face).kind === 'storm')).toBe(false);
    }
  });

  it('needs a kept die from this roll before climbing', () => {
    let s = createGame(['A', 'B'], 3);
    if (s.turn.pool.length === 0 || s.phase !== 'roll') return;
    expect(whyCant(s, { type: 'climb' })).toMatch(/Keep/);
    s = act(s, { type: 'keep', uid: s.turn.pool[0].uid });
    expect(whyCant(s, { type: 'climb' })).toBeNull();
  });

  it('lets you put back a die kept this roll, not a storm', () => {
    let s = createGame(['A', 'B'], 5);
    const uid = s.turn.pool[0].uid;
    s = act(s, { type: 'keep', uid });
    s = act(s, { type: 'unkeep', uid });
    expect(s.turn.pool.some((d) => d.uid === uid)).toBe(true);
    const r = rig(s, ['storm']);
    expect(whyCant(r, { type: 'unkeep', uid: 'r0' })).toMatch(/stay/);
  });

  it('crashes when storms reach the hull, and shields cancel storms', () => {
    const s = createGame(['A', 'B'], 7);
    const two = rig(s, ['storm', 'storm', 'gust']);
    expect(stormLoad(two)).toBe(2);
    expect(hullNow(two)).toBe(BASE_HULL);
    const shielded = rig(s, ['storm', 'storm', 'shield']);
    expect(stormLoad(shielded)).toBe(1);
  });

  it('climbing draws more dice and eventually crashes or runs out', () => {
    let s = createGame(['A', 'B'], 11);
    for (let i = 0; i < 20 && s.phase === 'roll'; i++) {
      for (const d of [...s.turn.pool]) s = act(s, { type: 'keep', uid: d.uid });
      if (whyCant(s, { type: 'climb' })) break;
      s = act(s, { type: 'climb' });
    }
    expect(['roll', 'crash']).toContain(s.phase);
  });
});

describe('landing and moving', () => {
  it('moves one space per gust and opens the Bazaar', () => {
    const s = rig(createGame(['A', 'B'], 2), ['gust', 'gust', 'gem']);
    const after = act(s, { type: 'land' });
    expect(after.phase).toBe('shop');
    const p = after.players[0];
    // Space 2 is plain, so no bonus.
    expect(p.node).toBe(2);
    expect(after.turn.gems).toBe(1);
  });

  it('a crash saves either the gusts or the gems and gives a hull patch', () => {
    const s = rig(createGame(['A', 'B'], 2), ['gust', 'gust', 'gust', 'gem', 'gem', 'gem']);
    s.phase = 'crash';
    const moved = act(s, { type: 'crashTake', take: 'move' });
    expect(moved.players[0].node).toBe(2); // half of 3, rounded up
    expect(moved.turn.gems).toBe(0);
    const paid = act(s, { type: 'crashTake', take: 'buy' });
    expect(paid.players[0].node).toBe(0);
    expect(paid.turn.gems).toBe(2);
    expect(paid.players[0].patch).toBe(1);
  });

  it('air currents push you further and gem clouds give gems', () => {
    const s = rig(createGame(['A', 'B'], 2), ['gust', 'gust', 'gust', 'gust', 'gust']);
    const after = act(s, { type: 'land' });
    expect(after.players[0].node).toBe(5 + CURRENT_BOOST); // 5 is a current
    const g = rig(createGame(['A', 'B'], 2), ['gust', 'gust', 'gust']);
    expect(act(g, { type: 'land' }).turn.gems).toBe(2); // 3 is a gem cloud
  });

  it('the jet stream is a shortcut', () => {
    expect(nextNode(FORK, 'high')).toBe(HIGH_START);
    expect(nextNode(FORK, 'low')).toBe(FORK + 1);
    expect(distance(FORK, 'high')).toBeLessThan(distance(FORK, 'low'));
    expect(distance(FORK, 'low') - distance(MERGE, 'low')).toBe(16);
    expect(distance(FORK, 'high') - distance(MERGE, 'high')).toBe(10);
  });

  it('thin air lowers the hull on the high route', () => {
    const s = createGame(['A', 'B'], 2);
    s.players[0].node = HIGH_START + 2;
    expect(hullNow(s)).toBe(BASE_HULL - 1);
  });
});

describe('the Bazaar and the end', () => {
  it('buys a die into the discard pile', () => {
    let s = rig(createGame(['A', 'B'], 2), ['gem', 'gem', 'gem']);
    s = act(s, { type: 'land' });
    expect(whyCant(s, { type: 'buy', die: 'anchor' })).toMatch(/gems/);
    s = act(s, { type: 'buy', die: 'tailwind' });
    expect(s.players[0].discard.some((d) => d.type === 'tailwind')).toBe(true);
    expect(whyCant(s, { type: 'buy', die: 'merchant' })).toMatch(/gems/);
  });

  it('finishing starts the final round; the game ends after the last player', () => {
    let s = rig(createGame(['A', 'B'], 2), ['gust', 'gust', 'gust']);
    s.players[0].node = FINISH - 1;
    s = act(s, { type: 'land' });
    expect(s.players[0].finished).toBe(true);
    expect(s.players[0].over).toBe(2);
    expect(s.finalRound).toBe(true);
    s = act(s, { type: 'endTurn' });
    expect(s.current).toBe(1);
    s = rig(s, ['gem']);
    s = act(act(s, { type: 'land' }), { type: 'endTurn' });
    expect(s.phase).toBe('done');
    expect(s.ranking![0]).toBe(0);
  });

  it('dice return to the discard pile at the end of a turn', () => {
    let s = createGame(['A', 'B'], 9);
    s = act(s, { type: 'land' });
    s = act(s, { type: 'endTurn' });
    const a = s.players[0];
    expect(a.bag.length + a.discard.length).toBe(START_DICE);
    expect(tally([]).gust).toBe(0);
  });
});
