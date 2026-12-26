export type FaceKind = 'gust' | 'gem' | 'storm' | 'blank' | 'shield' | 'lantern' | 'compass' | 'anchor';

export interface Face {
  kind: FaceKind;
  /** Amount for gust/gem faces (1 or 2); ignored for the others. */
  n: number;
}

export type DieType = 'white' | 'tailwind' | 'merchant' | 'ballast' | 'lantern' | 'compass' | 'anchor';

export interface DieDef {
  type: DieType;
  name: string;
  color: string;
  /** Gems to buy it at the Bazaar (0 = not for sale). */
  price: number;
  faces: Face[];
  text: string;
  /** Goes straight to the gondola when drawn, without rolling. */
  auto?: boolean;
}

export interface Die {
  uid: string;
  type: DieType;
  /** Index into the die's faces, -1 = not rolled. */
  face: number;
  /** Counts every roll of this die, so the UI can animate new rolls. */
  rolls: number;
  /** Locked dice (storms, shields, anchors) stay in the gondola and can't be put back. */
  locked?: boolean;
  /** Kept during the current roll: may still be put back. */
  fresh?: boolean;
}

export type Route = 'low' | 'high';

export interface PlayerState {
  id: number;
  name: string;
  color: string;
  bag: Die[];
  discard: Die[];
  node: number;
  /** Steps taken past the finish line. */
  over: number;
  route: Route;
  hull: number;
  hullUps: number;
  /** Hull Patch: +1 hull on your next turn (from a crash). */
  patch: number;
  crashes: number;
  finished: boolean;
}

export type Phase = 'roll' | 'crash' | 'shop' | 'done';

export interface TurnState {
  /** Rolled dice that are not kept. */
  pool: Die[];
  /** The gondola. */
  kept: Die[];
  rerollsUsed: number;
  hullBonus: number;
  gems: number;
  spent: number;
  crashed: boolean;
  climbs: number;
}

export interface MoveRecord {
  player: number;
  from: number;
  path: number[];
  seq: number;
}

export interface GameState {
  rng: number;
  /** Increases with every applied action. */
  seq: number;
  players: PlayerState[];
  current: number;
  round: number;
  phase: Phase;
  turn: TurnState;
  supply: Record<DieType, number>;
  finalRound: boolean;
  log: string[];
  lastMove: MoveRecord | null;
  /** Player ids from first to last, once the game is over. */
  ranking: number[] | null;
  nextUid: number;
}

export type Action =
  | { type: 'keep'; uid: string }
  | { type: 'unkeep'; uid: string }
  | { type: 'climb' }
  | { type: 'land' }
  | { type: 'reroll'; uid: string }
  | { type: 'crashTake'; take: 'move' | 'buy' }
  | { type: 'route'; route: Route }
  | { type: 'buy'; die: DieType }
  | { type: 'buyHull' }
  | { type: 'endTurn' };

export type Result = { ok: true; state: GameState } | { ok: false; error: string };
