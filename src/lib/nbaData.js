const BASE = 'https://angelicgtrader-dvhgf4dhc6hahqhs.westus3-01.azurewebsites.net/api/GetKalshiMarkets';

async function request(resource, params = {}) {
  const url = new URL(BASE);
  url.searchParams.set('action', 'espn');
  url.searchParams.set('resource', resource);
  Object.entries(params).forEach(([key, value]) => {
    if (value != null && value !== '') url.searchParams.set(key, String(value));
  });
  const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'ESPN ' + resource + ' request failed (' + response.status + ').');
  return payload;
}

export function nbaDateKey(date) {
  return date.getFullYear() + String(date.getMonth() + 1).padStart(2, '0') + String(date.getDate()).padStart(2, '0');
}

export async function fetchNbaScoreboard(startDate = new Date(), days = 8) {
  const start = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() - 1);
  const end = new Date(start.getTime() + Math.max(1, Math.min(31, days)) * 86400000);
  return request('scoreboard', { dates: nbaDateKey(start) + '-' + nbaDateKey(end), limit: 1000 });
}

export async function fetchNbaInjuries() {
  return request('injuries');
}

export async function searchNbaAthletes() {
  return request('athletes');
}

export async function fetchNbaPlayerGamelog(athleteId, season) {
  if (!/^\d{1,20}$/.test(String(athleteId || ''))) throw new Error('A valid ESPN player ID is required.');
  return request('gamelog', { athlete: athleteId, season });
}

export async function fetchNbaDiscoveryMarkets() {
  const url = new URL(BASE);
  url.searchParams.set('action', 'discovery');
  const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'NBA market discovery failed (' + response.status + ').');
  const rows = (payload.discovered || [])
    .filter((series) => series.league === 'NBA')
    .flatMap((series) => series.markets || []);
  return rows.map((market) => {
    const ticker = String(market.ticker || '');
    const ask = market.yes_ask_dollars ?? (market.yes_ask == null ? null : Number(market.yes_ask) / 100);
    const bid = market.yes_bid_dollars ?? (market.yes_bid == null ? null : Number(market.yes_bid) / 100);
    return {
      ticker,
      eventTicker: market.event_ticker || '',
      title: market.title || market.yes_sub_title || ticker,
      subtitle: market.yes_sub_title || market.subtitle || market.title || ticker,
      status: market.status || 'open',
      closeTime: market.close_time || '',
      expectedExpiration: market.expected_expiration_time || '',
      occurrenceTime: market.occurrence_datetime || market.event_start_time || '',
      yesAsk: ask == null ? null : Number(ask),
      yesBid: bid == null ? null : Number(bid),
      noAsk: market.no_ask_dollars ?? (market.no_ask == null ? null : Number(market.no_ask) / 100),
      noBid: market.no_bid_dollars ?? (market.no_bid == null ? null : Number(market.no_bid) / 100),
      openInterest: Number(market.open_interest_fp ?? market.open_interest ?? 0),
      volume24h: Number(market.volume_24h_fp ?? market.volume_24h ?? 0),
      league: 'NBA',
      marketType: /^KXNBAGAME-/.test(ticker) ? 'moneyline' : /^KXNBAPTS-/.test(ticker) ? 'player-points' : /^KXNBA3PT-/.test(ticker) ? 'player-threes' : 'team-total',
    };
  });
}
