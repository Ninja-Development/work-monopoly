// The official rules, written out again here on purpose. Nothing is imported from the engine:
// if the engine's data or logic is wrong, these tables disagree with it and the run says so.

export type Kind = 'street' | 'railroad' | 'utility';
export interface Property { index: number; kind: Kind; group: string; price: number; houseCost: number; rents: number[] }

const street = (index: number, group: string, price: number, houseCost: number, rents: number[]): Property => ({ index, kind: 'street', group, price, houseCost, rents });
const railroad = (index: number): Property => ({ index, kind: 'railroad', group: 'railroad', price: 200, houseCost: 0, rents: [25, 50, 100, 200] });
const utility = (index: number): Property => ({ index, kind: 'utility', group: 'utility', price: 150, houseCost: 0, rents: [] });

export const PROPERTIES: Property[] = [
  street(1, 'brown', 60, 50, [2, 10, 30, 90, 160, 250]), street(3, 'brown', 60, 50, [4, 20, 60, 180, 320, 450]),
  railroad(5),
  street(6, 'light_blue', 100, 50, [6, 30, 90, 270, 400, 550]), street(8, 'light_blue', 100, 50, [6, 30, 90, 270, 400, 550]), street(9, 'light_blue', 120, 50, [8, 40, 100, 300, 450, 600]),
  street(11, 'pink', 140, 100, [10, 50, 150, 450, 625, 750]), utility(12), street(13, 'pink', 140, 100, [10, 50, 150, 450, 625, 750]), street(14, 'pink', 160, 100, [12, 60, 180, 500, 700, 900]),
  railroad(15),
  street(16, 'orange', 180, 100, [14, 70, 200, 550, 750, 950]), street(18, 'orange', 180, 100, [14, 70, 200, 550, 750, 950]), street(19, 'orange', 200, 100, [16, 80, 220, 600, 800, 1000]),
  street(21, 'red', 220, 150, [18, 90, 250, 700, 875, 1050]), street(23, 'red', 220, 150, [18, 90, 250, 700, 875, 1050]), street(24, 'red', 240, 150, [20, 100, 300, 750, 925, 1100]),
  railroad(25),
  street(26, 'yellow', 260, 150, [22, 110, 330, 800, 975, 1150]), street(27, 'yellow', 260, 150, [22, 110, 330, 800, 975, 1150]), utility(28), street(29, 'yellow', 280, 150, [24, 120, 360, 850, 1025, 1200]),
  street(31, 'green', 300, 200, [26, 130, 390, 900, 1100, 1275]), street(32, 'green', 300, 200, [26, 130, 390, 900, 1100, 1275]), street(34, 'green', 320, 200, [28, 150, 450, 1000, 1200, 1400]),
  railroad(35),
  street(37, 'dark_blue', 350, 200, [35, 175, 500, 1100, 1300, 1500]), street(39, 'dark_blue', 400, 200, [50, 200, 600, 1400, 1700, 2000]),
];

export const propertyAt = (index: number) => PROPERTIES.find((p) => p.index === index);
export const groupOf = (p: Property) => PROPERTIES.filter((q) => q.group === p.group);
export const TAXES: Record<number, number> = { 4: 200, 38: 100 };
export const GO_TO_JAIL = 30;
export const JAIL = 10;
export const HOUSES = 32;
export const HOTELS = 12;
export const mortgageValue = (p: Property) => p.price / 2;
export const liftCost = (p: Property) => Math.ceil((mortgageValue(p) * 110) / 100);
