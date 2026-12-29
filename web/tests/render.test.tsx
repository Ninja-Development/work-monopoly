import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AuctionPanel } from '../src/Auction';
import { Board } from '../src/Board';
import { Players } from '../src/Players';
import type { GameState, Player } from '../src/types';

const player = (id: string, name: string, token: string, position: number, extra: Partial<Player> = {}): Player => ({
  id, name, token, cash: 1500, position, inJail: false, getOutOfJailCards: 0, bankrupt: false, left: false, ...extra,
});

function game(extra: Partial<GameState> = {}): GameState {
  return {
    id: 'g', phase: 'awaiting_roll', currentPlayerIndex: 0,
    players: [player('a', 'Ann', 'dog', 0), player('b', 'Bob', 'car', 39)],
    properties: [
      { spaceIndex: 1, ownerId: 'a', mortgaged: false, buildings: 3 },
      { spaceIndex: 3, ownerId: 'a', mortgaged: true, buildings: 0 },
      { spaceIndex: 39, ownerId: 'b', mortgaged: false, buildings: 5 },
    ],
    bank: { houses: 29, hotels: 11 }, auction: null, debts: [], trades: [], winnerId: null, placements: [],
    lastRoll: null, freeParkingPot: 0, startsAt: null, eventSeq: 0, ...extra,
  };
}

const render = (state: GameState, shown: Record<string, number> = {}, highlight: number | null = null) =>
  renderToStaticMarkup(<Board state={state} shown={shown} highlight={highlight}>centre</Board>);

describe('Board', () => {
  it('draws all 40 spaces', () => {
    expect(render(game()).match(/class="space /g)).toHaveLength(40);
  });
  it('shows a token where it is drawn, not where the state says it is (so it can walk there)', () => {
    const cells = render(game(), { a: 5 }).split('class="space ').slice(1); // spaces are drawn in board order
    expect(cells).toHaveLength(40);
    expect(cells[5]).toContain('class="token ');
    expect(cells[0]).not.toContain('class="token ');
  });
  it('shows houses, a hotel, owner stripes and mortgages', () => {
    const html = render(game());
    expect(html.match(/class="house"/g)).toHaveLength(3);
    expect(html.match(/class="hotel"/g)).toHaveLength(1);
    expect(html.match(/class="owner"/g)).toHaveLength(3);
    expect(html.match(/space [^"]*mortgaged/g)).toHaveLength(1);
  });
  it('leaves bankrupt players off the board', () => {
    const state = game({ players: [player('a', 'Ann', 'dog', 0), player('b', 'Bob', 'car', 39, { bankrupt: true })] });
    expect(render(state).match(/class="token /g)).toHaveLength(1);
  });
  it('shows the Free Parking pot', () => {
    expect(render(game({ freeParkingPot: 340 }))).toContain('$340');
  });
  it('highlights the space being auctioned', () => {
    expect(render(game(), {}, 39).match(/highlight/g)).toHaveLength(1);
  });
});

describe('Players', () => {
  it('shows cash, whose turn it is, jail and the final places', () => {
    const state = game({
      players: [player('a', 'Ann', 'dog', 10, { inJail: true, getOutOfJailCards: 1, cash: 2345 }), player('b', 'Bob', 'car', 0)],
      phase: 'finished', winnerId: 'a',
      placements: [{ playerId: 'a', name: 'Ann', place: 1, points: 4 }, { playerId: 'b', name: 'Bob', place: 2, points: 0 }],
    });
    const html = renderToStaticMarkup(<Players state={state} />);
    expect(html).toContain('$2,345');
    expect(html).toContain('In jail');
    expect(html).toContain('#1 · 4 pts');
    expect(html).not.toContain('class="badge turn-badge"'); // nobody is "to roll" once the game is over
  });
});

describe('AuctionPanel', () => {
  const auction = { kind: 'property' as const, spaceIndex: 39, bidderOrder: ['a', 'b'], passed: ['b'], currentBidderId: 'a', highBid: 120, highBidderId: 'b', turnEndsAt: null };
  it('shows the lot, the high bid and who is still in', () => {
    const html = renderToStaticMarkup(<AuctionPanel state={game({ phase: 'auction', auction })} />);
    expect(html).toContain('Boardwalk');
    expect(html).toContain('$120');
    expect(html).toContain('Ann to bid');
    expect(html).toMatch(/bidder passed[^>]*>Bob/);
  });
  it('says so when nobody has bid', () => {
    const html = renderToStaticMarkup(<AuctionPanel state={game({ phase: 'auction', auction: { ...auction, highBid: 0, highBidderId: null, passed: [] } })} />);
    expect(html).toContain('No bids yet');
  });
});
