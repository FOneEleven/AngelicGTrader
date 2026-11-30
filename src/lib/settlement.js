// A winning Kalshi contract pays $1 per contract. Prices in trade records are
// stored in cents; the returned amount is therefore already dollars (not cents).
function rawTradeSettlementReturn({ paper, price, marketProbability, stake, combinedOrderStake, fillCount }) {
  const contributionStake = Math.max(0, Number(stake) || 0);
  const combinedStake = Math.max(0, Number(combinedOrderStake) || contributionStake);
  const contributionShare = combinedStake > 0
    ? Math.max(0, Math.min(1, contributionStake / combinedStake))
    : 1;
  if (paper) {
    const priceCents = Number(price) || Number(marketProbability) * 100;
    if (!(combinedStake > 0 && priceCents > 0)) return null;
    const totalContracts = combinedStake / (priceCents / 100);
    return totalContracts * contributionShare;
  }
  const contractsFilled = Math.max(0, Number(fillCount) || 0);
  return contractsFilled > 0 ? contractsFilled * contributionShare : null;
}

export function calculateTradeSettlementReturn({ won, ...trade }) {
  if (!won) return 0;
  const rawReturn = rawTradeSettlementReturn(trade);
  return rawReturn == null ? 0 : Math.round(rawReturn * 100) / 100;
}

// Correct legacy Play Box settlements written by the old 100x calculation.
// Only normalize when the saved amount matches that exact historical error;
// otherwise preserve the explicitly saved wallet return.
function confirmedTradeReturnAmount(trade) {
  const amount = Number(trade.walletReturnedAmount);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const isPlayBoxTrade = trade.source === 'play-box' || String(trade.id || '').startsWith('playbox-trade-');
  if (isPlayBoxTrade) {
    const rawExpected = rawTradeSettlementReturn(trade);
    if (rawExpected != null && Math.abs(amount - rawExpected * 100) <= 0.02) {
      return Math.round(rawExpected * 100) / 100;
    }
  }
  return amount;
}

// Only confirmed cash returns count toward piece worth. Legacy Play Box records
// whose payout is exactly 100x too large are normalized from their saved stake,
// entry price, and verified fill count.
export function confirmedWalletReturns(trades = []) {
  const total = trades.reduce((sum, trade) => {
    const closed = /^(closed|settled|resolved)$/i.test(String(trade.status || ''));
    const resolved = String(trade.resolutionStatus || '').toLowerCase() === 'resolved';
    const confirmed = trade.walletReturnConfirmed === true && closed && resolved;
    return sum + (confirmed ? confirmedTradeReturnAmount(trade) : 0);
  }, 0);
  return Math.round(total * 100) / 100;
}

