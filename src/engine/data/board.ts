// Data-only: standard 40-space US board. Names are plain data and easy to swap.

export type ColorGroup = 'brown' | 'light_blue' | 'pink' | 'orange' | 'red' | 'yellow' | 'green' | 'dark_blue';

interface Base {
  index: number;
  name: string;
}
export type Space =
  | (Base & { kind: 'go' | 'jail' | 'free_parking' | 'go_to_jail' | 'chance' | 'community_chest' })
  | (Base & { kind: 'tax'; amount: number })
  | (Base & {
      kind: 'street';
      group: ColorGroup;
      price: number;
      houseCost: number;
      /** [base, 1 house, 2, 3, 4, hotel] */
      rents: readonly [number, number, number, number, number, number];
    })
  | (Base & { kind: 'railroad'; price: number })
  | (Base & { kind: 'utility'; price: number });

export type OwnableSpace = Extract<Space, { kind: 'street' | 'railroad' | 'utility' }>;

type Rents = readonly [number, number, number, number, number, number];
type Street = [number, string, ColorGroup, number, number, Rents];

const streets: Street[] = [
  [1, 'Mediterranean Avenue', 'brown', 60, 50, [2, 10, 30, 90, 160, 250]],
  [3, 'Baltic Avenue', 'brown', 60, 50, [4, 20, 60, 180, 320, 450]],
  [6, 'Oriental Avenue', 'light_blue', 100, 50, [6, 30, 90, 270, 400, 550]],
  [8, 'Vermont Avenue', 'light_blue', 100, 50, [6, 30, 90, 270, 400, 550]],
  [9, 'Connecticut Avenue', 'light_blue', 120, 50, [8, 40, 100, 300, 450, 600]],
  [11, 'St. Charles Place', 'pink', 140, 100, [10, 50, 150, 450, 625, 750]],
  [13, 'States Avenue', 'pink', 140, 100, [10, 50, 150, 450, 625, 750]],
  [14, 'Virginia Avenue', 'pink', 160, 100, [12, 60, 180, 500, 700, 900]],
  [16, 'St. James Place', 'orange', 180, 100, [14, 70, 200, 550, 750, 950]],
  [18, 'Tennessee Avenue', 'orange', 180, 100, [14, 70, 200, 550, 750, 950]],
  [19, 'New York Avenue', 'orange', 200, 100, [16, 80, 220, 600, 800, 1000]],
  [21, 'Kentucky Avenue', 'red', 220, 150, [18, 90, 250, 700, 875, 1050]],
  [23, 'Indiana Avenue', 'red', 220, 150, [18, 90, 250, 700, 875, 1050]],
  [24, 'Illinois Avenue', 'red', 240, 150, [20, 100, 300, 750, 925, 1100]],
  [26, 'Atlantic Avenue', 'yellow', 260, 150, [22, 110, 330, 800, 975, 1150]],
  [27, 'Ventnor Avenue', 'yellow', 260, 150, [22, 110, 330, 800, 975, 1150]],
  [29, 'Marvin Gardens', 'yellow', 280, 150, [24, 120, 360, 850, 1025, 1200]],
  [31, 'Pacific Avenue', 'green', 300, 200, [26, 130, 390, 900, 1100, 1275]],
  [32, 'North Carolina Avenue', 'green', 300, 200, [26, 130, 390, 900, 1100, 1275]],
  [34, 'Pennsylvania Avenue', 'green', 320, 200, [28, 150, 450, 1000, 1200, 1400]],
  [37, 'Park Place', 'dark_blue', 350, 200, [35, 175, 500, 1100, 1300, 1500]],
  [39, 'Boardwalk', 'dark_blue', 400, 200, [50, 200, 600, 1400, 1700, 2000]],
];

const fixed: Space[] = [
  { index: 0, kind: 'go', name: 'Go' },
  { index: 2, kind: 'community_chest', name: 'Community Chest' },
  { index: 4, kind: 'tax', name: 'Income Tax', amount: 200 },
  { index: 5, kind: 'railroad', name: 'Reading Railroad', price: 200 },
  { index: 7, kind: 'chance', name: 'Chance' },
  { index: 10, kind: 'jail', name: 'Jail / Just Visiting' },
  { index: 12, kind: 'utility', name: 'Electric Company', price: 150 },
  { index: 15, kind: 'railroad', name: 'Pennsylvania Railroad', price: 200 },
  { index: 17, kind: 'community_chest', name: 'Community Chest' },
  { index: 20, kind: 'free_parking', name: 'Free Parking' },
  { index: 22, kind: 'chance', name: 'Chance' },
  { index: 25, kind: 'railroad', name: 'B&O Railroad', price: 200 },
  { index: 28, kind: 'utility', name: 'Water Works', price: 150 },
  { index: 30, kind: 'go_to_jail', name: 'Go To Jail' },
  { index: 33, kind: 'community_chest', name: 'Community Chest' },
  { index: 35, kind: 'railroad', name: 'Short Line Railroad', price: 200 },
  { index: 36, kind: 'chance', name: 'Chance' },
  { index: 38, kind: 'tax', name: 'Luxury Tax', amount: 100 },
];

export const BOARD: readonly Space[] = [
  ...fixed,
  ...streets.map(
    ([index, name, group, price, houseCost, rents]): Space => ({ index, kind: 'street', name, group, price, houseCost, rents }),
  ),
].sort((a, b) => a.index - b.index);

export function isOwnable(space: Space): space is OwnableSpace {
  return space.kind === 'street' || space.kind === 'railroad' || space.kind === 'utility';
}

export function mortgageValue(space: OwnableSpace): number {
  return space.price / 2;
}

export function spacesInGroup(group: ColorGroup): Extract<Space, { kind: 'street' }>[] {
  return BOARD.filter((s): s is Extract<Space, { kind: 'street' }> => s.kind === 'street' && s.group === group);
}
