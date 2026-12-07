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
  const start = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  const end = new Date(start.getTime() + (Math.max(1, Math.min(31, days)) - 1) * 86400000);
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
