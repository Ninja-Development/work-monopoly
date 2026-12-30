const spaces = [
    ['brown', 60, [1, 3]],
    ['light_blue', 100, [6, 8]],
    ['light_blue', 120, [9]],
    ['pink', 140, [11, 13]],
    ['pink', 160, [14]],
    ['orange', 180, [16, 18]],
    ['orange', 200, [19]],
    ['red', 220, [21, 23]],
    ['red', 240, [24]],
    ['yellow', 260, [26, 27]],
    ['yellow', 280, [29]],
    ['green', 300, [31, 32]],
    ['green', 320, [34]],
    ['dark_blue', 350, [37]],
    ['dark_blue', 400, [39]],
    ['railroad', 200, [5, 15, 25, 35]],
    ['utility', 150, [12, 28]],
];
/** Space index -> its group and list price. Spaces that cannot be owned (Go, taxes, cards ...) are absent. */
export const PROPERTIES = Object.fromEntries(spaces.flatMap(([group, price, indices]) => indices.map((index) => [index, { group, price }])));
/** Group -> the space indices in it. A player owns a set when they own all of them. */
export const GROUPS = spaces.reduce((groups, [group, , indices]) => ({ ...groups, [group]: [...(groups[group] ?? []), ...indices] }), {});
