import { describe, expect, it } from 'vitest';
import { describeEvent, describeTrade, statusLine } from '../src/describe';

const nameOf = (id: string) => ({ a: 'Ann', b: 'Bob' })[id] ?? id;

describe('describeEvent', () => {
  it('says what a roll was', () => {
    expect(describeEvent({ type: 'dice_rolled', playerId: 'a', dice: [3, 3], isDouble: true }, nameOf)).toBe('Ann rolled 3 + 3 = 6 (doubles).');
  });
  it('names the space and the money', () => {
    expect(describeEvent({ type: 'property_bought', playerId: 'a', spaceIndex: 39, price: 400 }, nameOf)).toBe('Ann bought Boardwalk for $400.');
    expect(describeEvent({ type: 'rent_paid', fromId: 'a', toId: 'b', spaceIndex: 1, amount: 2 }, nameOf)).toBe('Ann paid $2 rent to Bob for Mediterranean Avenue.');
  });
  it('quotes the card', () => {
    expect(describeEvent({ type: 'card_drawn', playerId: 'b', deck: 'chance', cardId: 'x', text: 'Advance to Go' }, nameOf)).toContain('Bob drew Chance: “Advance to Go”');
  });
  it('calls the bank the bank', () => {
    expect(describeEvent({ type: 'player_bankrupt', playerId: 'a', creditorId: null, propertiesTransferred: [], cashTransferred: 0 }, nameOf)).toBe('Ann is bankrupt; everything goes to the bank.');
  });
  it('leaves out timer bookkeeping and end-of-turn noise', () => {
    for (const type of ['turn_timer_started', 'auction_turn_started', 'countdown_changed', 'turn_ended']) expect(describeEvent({ type }, nameOf)).toBeNull();
  });
  it('still says something for an event it does not know', () => {
    expect(describeEvent({ type: 'something_new' }, nameOf)).toBe('something new');
  });
});

describe('describeTrade', () => {
  it('lists both sides', () => {
    const none = { cash: 0, properties: [], jailCards: [] };
    expect(describeTrade({ fromId: 'a', toId: 'b', give: { cash: 200, properties: [39], jailCards: [] }, receive: { ...none, properties: [37] } }, nameOf))
      .toBe('Ann offers $200 + Boardwalk to Bob for Park Place');
  });
});

describe('statusLine', () => {
  it('says who the table is waiting for', () => {
    expect(statusLine('awaiting_roll', 'Ann', [])).toBe('Ann to roll');
    expect(statusLine('resolving_debt', 'Ann', ['Bob'])).toBe('Bob must raise cash');
  });
});
