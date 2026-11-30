import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTradeSettlementReturn, confirmedWalletReturns } from '../src/lib/settlement.js';

test('paper Play Box winner returns stake divided by entry price in dollars', () => {
  assert.equal(calculateTradeSettlementReturn({
    won: true, paper: true, stake: 25, combinedOrderStake: 25, price: 79,
  }), 31.65);
});

test('shared Play Box order allocates only each piece contribution share', () => {
  assert.equal(calculateTradeSettlementReturn({
    won: true, paper: true, stake: 15, combinedOrderStake: 40, price: 80,
  }), 18.75);
});

test('live settlement returns one dollar per filled contract, allocated by share', () => {
  assert.equal(calculateTradeSettlementReturn({
    won: true, paper: false, stake: 15, combinedOrderStake: 40, fillCount: 20,
  }), 7.5);
});

test('losing settlement returns zero', () => {
  assert.equal(calculateTradeSettlementReturn({
    won: false, paper: true, stake: 25, combinedOrderStake: 25, price: 79,
  }), 0);
});

test('confirmed wallet worth normalizes historical 100x Play Box payout errors', () => {
  const legacyTrade = {
    id: 'playbox-trade-legacy', source: 'play-box', paper: true,
    status: 'closed', resolutionStatus: 'resolved',
    walletReturnConfirmed: true, walletReturnedAmount: 3164.56,
    stake: 25, combinedOrderStake: 25, price: 79,
  };
  assert.equal(confirmedWalletReturns([legacyTrade]), 31.65);
});

test('confirmed wallet worth preserves correctly saved returns and non-Play-Box records', () => {
  const correctPlayBoxTrade = {
    id: 'playbox-trade-correct', source: 'play-box', paper: true,
    status: 'closed', resolutionStatus: 'resolved',
    walletReturnConfirmed: true, walletReturnedAmount: 31.65,
    stake: 25, combinedOrderStake: 25, price: 79,
  };
  const otherTrade = {
    status: 'settled', resolutionStatus: 'resolved',
    walletReturnConfirmed: true, walletReturnedAmount: 12.34,
  };
  assert.equal(confirmedWalletReturns([correctPlayBoxTrade, otherTrade]), 43.99);
});
