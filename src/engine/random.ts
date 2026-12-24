/** Injectable randomness so tests can seed dice and card shuffles. */
export interface RandomSource {
  /** Returns an integer in [min, max] inclusive. */
  int(min: number, max: number): number;
  shuffle<T>(items: readonly T[]): T[];
}

export const systemRandom: RandomSource = {
  int: (min, max) => min + Math.floor(Math.random() * (max - min + 1)),
  shuffle(items) {
    const a = [...items];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  },
};

/** Deterministic source (mulberry32) for tests and simulations. */
export function seededRandom(seed: number): RandomSource {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    shuffle(items) {
      const a = [...items];
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      return a;
    },
  };
}
