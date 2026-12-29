const PIPS: Record<number, number[]> = {
  1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8],
};

function Die({ value }: { value: number }) {
  return (
    <div className="die" aria-label={`die showing ${value}`}>
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} className={PIPS[value]?.includes(i) ? 'pip' : ''} />
      ))}
    </div>
  );
}

/** The last roll. `rollKey` changes with every roll so the dice tumble again, even for the same numbers. */
export function Dice({ roll, rollKey }: { roll: [number, number] | null; rollKey: number }) {
  if (!roll) return <div className="dice empty" />;
  return (
    <div className="dice" key={rollKey}>
      <Die value={roll[0]} />
      <Die value={roll[1]} />
    </div>
  );
}
