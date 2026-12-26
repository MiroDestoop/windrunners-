// The sky map: a U-shaped low route (0 → 40) and a high jet stream shortcut from FORK to MERGE.
import type { Route } from './types';

export type NodeKind = 'start' | 'plain' | 'current' | 'gem' | 'finish';

export interface TrackNode {
  id: number;
  x: number;
  y: number;
  kind: NodeKind;
}

export const FINISH = 40;
export const FORK = 12;
export const MERGE = 28;
/** High route nodes: 100 … 100 + HIGH_LEN - 1. */
export const HIGH_START = 100;
export const HIGH_LEN = 9;
const HIGH_END = HIGH_START + HIGH_LEN - 1;

const CURRENTS = new Set([5, 22, 34, 104]);
const GEMS = new Set([3, 9, 19, 25, 30, 38, 102, 107]);

export const BOARD_W = 1100;
export const BOARD_H = 560;

function build(): Map<number, TrackNode> {
  const nodes = new Map<number, TrackNode>();
  const kind = (id: number): NodeKind =>
    id === 0 ? 'start' : id === FINISH ? 'finish' : CURRENTS.has(id) ? 'current' : GEMS.has(id) ? 'gem' : 'plain';
  const add = (id: number, x: number, y: number) => nodes.set(id, { id, x: Math.round(x), y: Math.round(y), kind: kind(id) });
  const step = 54;
  const left = 60;
  const right = left + 17 * step; // 978
  const bottom = 490;
  const top = 90;
  for (let i = 0; i <= 17; i++) add(i, left + i * step, bottom);
  // The turn on the right: half an ellipse.
  for (let k = 1; k <= 5; k++) {
    const a = (Math.PI * k) / 6;
    add(17 + k, right + 100 * Math.sin(a), (bottom + top) / 2 + ((bottom - top) / 2) * Math.cos(a));
  }
  for (let i = 23; i <= FINISH; i++) add(i, right - (i - 23) * step, top);
  // The jet stream: a wavy line straight up from FORK to MERGE.
  const fx = nodes.get(FORK)!.x;
  for (let k = 0; k < HIGH_LEN; k++) {
    const t = (k + 1) / (HIGH_LEN + 1);
    add(HIGH_START + k, fx + 70 * Math.sin(2 * Math.PI * t), bottom - (bottom - top) * t);
  }
  return nodes;
}

export const TRACK = build();

export function node(id: number): TrackNode {
  const n = TRACK.get(id);
  if (!n) throw new Error(`Unknown track node ${id}`);
  return n;
}

export function onHigh(id: number): boolean {
  return id >= HIGH_START;
}

export function nextNode(id: number, route: Route): number {
  if (id === FINISH) return FINISH;
  if (id === FORK && route === 'high') return HIGH_START;
  if (id === HIGH_END) return MERGE;
  return id + 1;
}

/** Spaces left to the finish, following the route. */
export function distance(id: number, route: Route): number {
  let d = 0;
  for (let n = id; n !== FINISH; n = nextNode(n, route)) d++;
  return d;
}

/** The edges to draw, as [from, to]. */
export function edges(): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < FINISH; i++) out.push([i, i + 1]);
  out.push([FORK, HIGH_START]);
  for (let k = HIGH_START; k < HIGH_END; k++) out.push([k, k + 1]);
  out.push([HIGH_END, MERGE]);
  return out;
}
