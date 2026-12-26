import type { DieDef, DieType, Face, FaceKind } from './types';

const f = (kind: FaceKind, n = 1): Face => ({ kind, n });
const GUST = f('gust');
const GUST2 = f('gust', 2);
const GEM = f('gem');
const GEM2 = f('gem', 2);
const STORM = f('storm');
const BLANK = f('blank');

export const DICE: Record<DieType, DieDef> = {
  white: {
    type: 'white', name: 'Breeze', color: '#f4f1ea', price: 0,
    faces: [GUST, GUST, GEM, GEM, STORM, STORM],
    text: 'Your starting wind.',
  },
  tailwind: {
    type: 'tailwind', name: 'Tailwind', color: '#7cc7ff', price: 3,
    faces: [GUST2, GUST2, GUST, GEM, STORM, BLANK],
    text: 'Fast: two faces move you 2.',
  },
  merchant: {
    type: 'merchant', name: 'Merchant', color: '#ffd166', price: 3,
    faces: [GEM2, GEM2, GEM, GUST, STORM, BLANK],
    text: 'Rich: two faces give 2 gems.',
  },
  ballast: {
    type: 'ballast', name: 'Ballast', color: '#b8a58a', price: 4,
    faces: [f('shield'), f('shield'), GUST, GEM, GEM, BLANK],
    text: 'Shield cancels one storm. No storm faces.',
  },
  lantern: {
    type: 'lantern', name: 'Lantern', color: '#ff9f6b', price: 4,
    faces: [f('lantern'), f('lantern'), GUST, GEM2, STORM, BLANK],
    text: 'Lantern (kept): reroll one die this turn, even a storm.',
  },
  compass: {
    type: 'compass', name: 'Compass', color: '#9be3b4', price: 6,
    faces: [f('compass'), f('compass'), GUST2, GEM, STORM, BLANK],
    text: 'Compass: +1 gust for every 3 dice in your gondola.',
  },
  anchor: {
    type: 'anchor', name: 'Cloud Anchor', color: '#c9b6ff', price: 7,
    faces: Array.from({ length: 6 }, () => f('anchor')),
    text: 'Never rolled: goes straight to the gondola for 1 gust + 1 gem.',
    auto: true,
  },
};

export const BAZAAR: DieType[] = ['tailwind', 'merchant', 'ballast', 'lantern', 'compass', 'anchor'];

export const FACE_ICON: Record<FaceKind, string> = {
  gust: '🍃', gem: '💎', storm: '⚡', blank: '', shield: '🛡️', lantern: '🏮', compass: '🧭', anchor: '⚓',
};

export const FACE_TEXT: Record<FaceKind, string> = {
  gust: 'Gust: move 1 space',
  gem: 'Gem: 1 gem to spend at the Bazaar',
  storm: 'Storm: locked in your gondola. Too many and you crash',
  blank: 'Nothing',
  shield: 'Shield: cancels one storm (locked)',
  lantern: 'Lantern: reroll one die this turn, even a locked storm',
  compass: 'Compass: +1 gust for every 3 dice in your gondola',
  anchor: 'Anchor: 1 gust + 1 gem, never rolled',
};

export function faceOf(type: DieType, face: number): Face {
  return DICE[type].faces[face] ?? BLANK;
}
