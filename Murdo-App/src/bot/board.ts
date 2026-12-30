// The API reports ownership by space index but not the board itself, so the app keeps its own copy.

export type Group =
  | 'brown' | 'light_blue' | 'pink' | 'orange' | 'red' | 'yellow' | 'green' | 'dark_blue'
  | 'railroad' | 'utility';

export interface Space {
  index: number;
  name: string;
  group?: Group;
  price?: number;
  houseCost?: number;
  /** [base, 1 house, 2, 3, 4, hotel], streets only. */
  rents?: number[];
}

const street = (name: string, group: Group, price: number, houseCost: number, rents: number[]) =>
  ({ name, group, price, houseCost, rents });
const rail = (name: string) => ({ name, group: 'railroad' as const, price: 200 });
const utility = (name: string) => ({ name, group: 'utility' as const, price: 150 });
const plain = (name: string) => ({ name });

const spaces: Omit<Space, 'index'>[] = [
  plain('Go'),
  street('Mediterranean Avenue', 'brown', 60, 50, [2, 10, 30, 90, 160, 250]),
  plain('Community Chest'),
  street('Baltic Avenue', 'brown', 60, 50, [4, 20, 60, 180, 320, 450]),
  plain('Income Tax'),
  rail('Reading Railroad'),
  street('Oriental Avenue', 'light_blue', 100, 50, [6, 30, 90, 270, 400, 550]),
  plain('Chance'),
  street('Vermont Avenue', 'light_blue', 100, 50, [6, 30, 90, 270, 400, 550]),
  street('Connecticut Avenue', 'light_blue', 120, 50, [8, 40, 100, 300, 450, 600]),
  plain('Jail'),
  street('St. Charles Place', 'pink', 140, 100, [10, 50, 150, 450, 625, 750]),
  utility('Electric Company'),
  street('States Avenue', 'pink', 140, 100, [10, 50, 150, 450, 625, 750]),
  street('Virginia Avenue', 'pink', 160, 100, [12, 60, 180, 500, 700, 900]),
  rail('Pennsylvania Railroad'),
  street('St. James Place', 'orange', 180, 100, [14, 70, 200, 550, 750, 950]),
  plain('Community Chest'),
  street('Tennessee Avenue', 'orange', 180, 100, [14, 70, 200, 550, 750, 950]),
  street('New York Avenue', 'orange', 200, 100, [16, 80, 220, 600, 800, 1000]),
  plain('Free Parking'),
  street('Kentucky Avenue', 'red', 220, 150, [18, 90, 250, 700, 875, 1050]),
  plain('Chance'),
  street('Indiana Avenue', 'red', 220, 150, [18, 90, 250, 700, 875, 1050]),
  street('Illinois Avenue', 'red', 240, 150, [20, 100, 300, 750, 925, 1100]),
  rail('B&O Railroad'),
  street('Atlantic Avenue', 'yellow', 260, 150, [22, 110, 330, 800, 975, 1150]),
  street('Ventnor Avenue', 'yellow', 260, 150, [22, 110, 330, 800, 975, 1150]),
  utility('Water Works'),
  street('Marvin Gardens', 'yellow', 280, 150, [24, 120, 360, 850, 1025, 1200]),
  plain('Go To Jail'),
  street('Pacific Avenue', 'green', 300, 200, [26, 130, 390, 900, 1100, 1275]),
  street('North Carolina Avenue', 'green', 300, 200, [26, 130, 390, 900, 1100, 1275]),
  plain('Community Chest'),
  street('Pennsylvania Avenue', 'green', 320, 200, [28, 150, 450, 1000, 1200, 1400]),
  rail('Short Line Railroad'),
  plain('Chance'),
  street('Park Place', 'dark_blue', 350, 200, [35, 175, 500, 1100, 1300, 1500]),
  plain('Luxury Tax'),
  street('Boardwalk', 'dark_blue', 400, 200, [50, 200, 600, 1400, 1700, 2000]),
];

export const BOARD: readonly Space[] = spaces.map((s, index) => ({ index, ...s }));

export const spaceName = (index: number): string => BOARD[index]?.name ?? `space ${index}`;

export const groupMembers = (group: Group): number[] =>
  BOARD.filter((s) => s.group === group).map((s) => s.index);
