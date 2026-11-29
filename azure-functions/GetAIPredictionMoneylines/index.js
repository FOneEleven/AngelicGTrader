// Azure Function v4: dedicated game-winner feed for AI Predictions.
// Deliberately separate from GetKalshiMarkets / Live Market Scanner.
const { app } = require('@azure/functions');
const BASE = 'https://api.elections.kalshi.com/trade-api/v2';
const SERIES = ['KXNFLGAME', 'KXNBAGAME', 'KXMLBGAME'];
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Content-Type': 'application/json',
};
async function fetchSeries(series) {
  const url = new URL(BASE + '/markets');
  url.searchParams.set('series_ticker', series);
  url.searchParams.set('status', 'open');
  url.searchParams.set('limit', '1000');
  const response = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(series + ' returned HTTP ' + response.status);
  const data = await response.json();
  return (data.markets || []).map((m) => {
    const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
    const yesSubtitle = m.yes_sub_title || m.subtitle || m.title || m.ticker;
    return {
      ticker: m.ticker,
      eventTicker: m.event_ticker || '',
      title: m.title || yesSubtitle,
      subtitle: yesSubtitle,
      status: m.status || '',
      closeTime: m.close_time || '',
      expectedExpiration: m.expected_expiration_time || '',
      latestExpiration: m.latest_expiration_time || '',
      occurrenceTime: m.occurrence_datetime || '',
      yesAsk: num(m.yes_ask_dollars ?? (m.yes_ask == null ? null : Number(m.yes_ask) / 100)),
      yesBid: num(m.yes_bid_dollars ?? (m.yes_bid == null ? null : Number(m.yes_bid) / 100)),
      noAsk: num(m.no_ask_dollars ?? (m.no_ask == null ? null : Number(m.no_ask) / 100)),
      noBid: num(m.no_bid_dollars ?? (m.no_bid == null ? null : Number(m.no_bid) / 100)),
      openInterest: num(m.open_interest_fp ?? m.open_interest) || 0,
      volume24h: num(m.volume_24h_fp ?? m.volume_24h) || 0,
      league: series.slice(2, -4),
      marketType: 'moneyline',
    };
  });
}
app.http('GetAIPredictionMoneylines', {
  methods: ['GET', 'OPTIONS'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    if (request.method === 'OPTIONS') return { status: 204, headers: CORS };
    try {
      const settled = await Promise.allSettled(SERIES.map(fetchSeries));
      const markets = settled.flatMap((result, index) => {
        if (result.status === 'fulfilled') return result.value;
        context.warn?.('AI moneyline series ' + SERIES[index] + ' failed: ' + result.reason?.message);
        return [];
      });
      return {
        status: 200,
        headers: CORS,
        jsonBody: { fetchedAt: new Date().toISOString(), count: markets.length, markets },
      };
    } catch (error) {
      context.error?.('AI moneyline feed failed: ' + error.message);
      return { status: 502, headers: CORS, jsonBody: { error: error.message || 'AI moneyline feed failed' } };
    }
  },
});
