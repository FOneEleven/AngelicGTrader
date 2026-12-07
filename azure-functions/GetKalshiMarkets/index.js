// Azure Function (v4 model): Kalshi proxy for AngelicGTrader
// Team-total markets, NFL first, MLB early-run markets included.

const { app } = require('@azure/functions');

const KALSHI_BASE = 'https://api.elections.kalshi.com/trade-api/v2';


const DISCOVERY_SERIES = [
  { type: 'team-v-team', league: 'NFL', ticker: 'KXNFLGAME', title: 'NFL Team vs Team', ladder: false },
  { type: 'team-v-team', league: 'NBA', ticker: 'KXNBAGAME', title: 'NBA Team vs Team', ladder: false },
  { type: 'team-total', league: 'NFL', ticker: 'KXNFLTEAMTOTAL', title: 'NFL Team Total Points', ladder: true },
  { type: 'team-total', league: 'NBA', ticker: 'KXNBATEAMTOTAL', title: 'NBA Team Total Points', ladder: true },
  { type: 'player-points', league: 'NBA', ticker: 'KXNBAPTS', title: 'NBA Individual Over Points', ladder: true },
  { type: 'player-threes', league: 'NBA', ticker: 'KXNBA3PT', title: 'NBA Individual 3-Pointers Made', ladder: true },
];

async function fetchDiscoveryMarkets() {
  const discovered = await Promise.all(DISCOVERY_SERIES.map(async (definition) => {
    const markets = await fetchSeries(definition.ticker);
    return {
      type: definition.type,
      typeLabel: definition.title,
      league: definition.league,
      seriesTicker: definition.ticker,
      seriesTitle: definition.title,
      ladder: definition.ladder,
      markets: markets.filter((market) => ['open', 'active'].includes(String(market.status || '').toLowerCase())),
    };
  }));

  // Attach verified ESPN fixture start times to moneyline markets before the
  // discovery payload reaches the browser. Kalshi occurrence/expiration
  // timestamps are not substitutes for a scheduled game start.
  await enrichDiscoveryMoneylineTimes(discovered);
  return discovered;
}

const MONEYLINE_TICKER_DATE = /-(\d{2})(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(\d{2})([a-z]{3})([a-z]{3})/i;
const MONEYLINE_TEAM_ALIASES = {
  NBA: { GS: 'GSW', GSW: 'GSW', NO: 'NO', NOP: 'NO', NY: 'NYK', NYK: 'NYK', SA: 'SA', SAS: 'SA', WSH: 'WAS', WAS: 'WAS' },
  NFL: { WSH: 'WAS', WAS: 'WAS', JAC: 'JAX', JAX: 'JAX', LA: 'LAR', LAR: 'LAR' },
};
function canonicalScheduleAbbreviation(league, abbreviation) {
  const value = String(abbreviation || '').toUpperCase();
  return (MONEYLINE_TEAM_ALIASES[league] || {})[value] || value;
}
async function enrichDiscoveryMoneylineTimes(discovered) {
  const months = { jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12' };
  const groups = new Map();

  for (const series of discovered) {
    if (series.type !== 'team-v-team' || !['KXNFLGAME', 'KXNBAGAME'].includes(series.seriesTicker)) continue;
    for (const market of series.markets || []) {
      const eventTicker = String(market.event_ticker || market.ticker || '');
      const match = eventTicker.match(MONEYLINE_TICKER_DATE);
      if (!match) continue;
      const date = '20' + match[1] + months[match[2].toLowerCase()] + match[3];
      const key = series.league + '|' + date;
      if (!groups.has(key)) groups.set(key, { league: series.league, date, markets: [] });
      groups.get(key).markets.push({
        market,
        away: canonicalScheduleAbbreviation(series.league, match[4]),
        home: canonicalScheduleAbbreviation(series.league, match[5]),
      });
    }
  }

  await Promise.all([...groups.values()].map(async ({ league, date, markets }) => {
    try {
      const sport = league === 'NBA' ? 'basketball/nba' : 'football/nfl';
      const url = new URL(ESPN_BASE + '/' + sport + '/scoreboard');
      url.searchParams.set('dates', date);
      url.searchParams.set('limit', '1000');
      const response = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('ESPN ' + league + ' schedule HTTP ' + response.status);
      const data = await response.json();
      const events = (data.events || []).map((event) => scoreboardEvent(event, league));

      for (const entry of markets) {
        const matches = events.filter((event) => {
          const away = event.awayTeam.map((name) => canonicalScheduleAbbreviation(league, name)).map((name) => name.toUpperCase());
          const home = event.homeTeam.map((name) => canonicalScheduleAbbreviation(league, name)).map((name) => name.toUpperCase());
          return away.includes(entry.away) && home.includes(entry.home);
        });
        if (matches.length !== 1) continue;
        const event = matches[0];
        const timestamp = String(event.eventStartTime || '');
        // ESPN's ISO-8601 schedule timestamp must carry an explicit timezone.
        if (!/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) || !Number.isFinite(Date.parse(timestamp))) continue;
        entry.market.event_start_time = timestamp;
        entry.market.event_start_time_source = 'ESPN';
        entry.market.event_start_time_verified = true;
        entry.market.espn_event_id = event.eventId || null;
        entry.market.event_status = event.status || 'UNKNOWN';
      }
    } catch (error) {
      // A failed league/date lookup must not abort discovery for other dates.
      console.warn('ESPN moneyline schedule enrichment failed:', league, date, error.message);
    }
  }));
}

const PRIORITY_SERIES = [
  'KXNFLTEAMTOTAL',
  'KXMLBTEAMTOTAL',
  'KXNBATEAMTOTAL',
  'KXNBAPTS',
  'KXNBA3PT',
  'KXNCAMBT',
  'KXNFLGAME',
  'KXNBAGAME',
  'KXMLBGAME',
];

async function fetchSeries(seriesTicker) {
  const marketsByTicker = new Map();
  const seenCursors = new Set();
  let cursor = '';

  // Kalshi can have many thousands of open contracts in a series. Keep
  // paging well beyond the first 25,000 rows so later event dates are not
  // silently omitted from the scanner's shared market cache.
  for (let page = 0; page < 100; page++) {
    const url = new URL(`${KALSHI_BASE}/markets`);
    url.searchParams.set('series_ticker', seriesTicker);
    url.searchParams.set('status', 'open');
    url.searchParams.set('limit', '1000');
    if (cursor) url.searchParams.set('cursor', cursor);

    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      if (page === 0) return [];
      throw new Error(`Kalshi ${seriesTicker} pagination failed with HTTP ${res.status}`);
    }

    const data = await res.json();
    for (const market of Array.isArray(data.markets) ? data.markets : []) {
      if (market?.ticker) marketsByTicker.set(market.ticker, market);
    }

    const nextCursor = String(data.cursor || '').trim();
    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return [...marketsByTicker.values()];
}

function leagueOf(ticker = '') {
  const m = ticker.match(/^KX(NBA)(?:PTS|3PT)-/) || ticker.match(/^KX([A-Z0-9]+?)(?:TEAMTOTAL|GAME)-/);
  return m ? m[1] : 'OTHER';
}

function normalizeMarket(m) {
  const num = (v) => {
    if (v == null) return 0;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  const title = m.title || m.yes_sub_title || m.ticker;
  const subtitleCandidate = m.yes_sub_title || m.subtitle || m.no_sub_title || '';
  const subtitle = /.+\s+over\s+[\d.]+/i.test(subtitleCandidate) ? subtitleCandidate : title;

  return {
    ticker: m.ticker,
    eventTicker: m.event_ticker || '',
    title,
    // Keep a team-and-threshold label when present; otherwise parse the full market title.
    subtitle,
    status: m.status || '',
    closeTime: m.close_time || '',
    expectedExpiration: m.expected_expiration_time || '',
    occurrenceTime: m.occurrence_datetime || '',
    latestExpiration: m.latest_expiration_time || '',
    openInterest: num(m.open_interest_fp ?? m.open_interest),
    volume24h: num(m.volume_24h_fp ?? m.volume_24h),
    volume: num(m.volume_fp ?? m.volume),
    yesBid: num(m.yes_bid_dollars ?? m.yes_bid),
    yesAsk: num(m.yes_ask_dollars ?? m.yes_ask),
    noBid: num(m.no_bid_dollars ?? m.no_bid),
    noAsk: num(m.no_ask_dollars ?? m.no_ask),
    lastPrice: num(m.last_price_dollars ?? m.last_price),
    floorStrike: m.floor_strike ?? null,
    league: leagueOf(m.ticker || ''),
    marketType: /^KX[A-Z0-9]+GAME-/.test(String(m.ticker || '')) ? 'moneyline'
      : /^KXNBA(?:PTS|3PT)-/.test(String(m.ticker || '')) ? (/^KXNBA3PT-/.test(String(m.ticker || '')) ? 'player-threes' : 'player-points')
      : 'team-total',
  };
}


const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const MLB_SCHEDULE = 'https://statsapi.mlb.com/api/v1/schedule';
const normTeam = (value) => String(value || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const teamMatches = (names, target) => {
  const wanted = normTeam(target);
  return !!wanted && (names || []).some((name) => {
    const candidate = normTeam(name);
    return candidate && (candidate === wanted || candidate.includes(wanted) || wanted.includes(candidate));
  });
};

function marketTeamLabel(market = {}) {
  const label = String(market.subtitle || market.title || '').replace(/^Will\s+(?:the\s+)?/i, '').replace(/\s+score\s+over\s+/i, ' over ');
  return label.match(/^(.+?)\s+over\s+[\d.]+/i)?.[1]?.trim() || '';
}

async function enrichScheduledOccurrences(markets = []) {
  const pending = markets.filter((market) =>
    !market.occurrenceTime && /^KX(NFL|NBA)TEAMTOTAL-/.test(String(market.ticker || ''))
  );
  const groups = new Map();
  for (const market of pending) {
    const date = tickerScoreboardDate(market);
    const league = String(market.league || '').toUpperCase();
    if (!date || !['NBA', 'NFL'].includes(league)) continue;
    const key = league + '|' + date;
    if (!groups.has(key)) groups.set(key, { league, date, markets: [] });
    groups.get(key).markets.push(market);
  }

  await Promise.all([...groups.values()].map(async ({ league, date, markets: dayMarkets }) => {
    const path = league === 'NBA' ? 'basketball/nba' : 'football/nfl';
    const url = new URL(ESPN_BASE + '/' + path + '/scoreboard');
    url.searchParams.set('dates', date);
    url.searchParams.set('limit', '1000');
    const response = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('ESPN ' + league + ' schedule HTTP ' + response.status);
    const data = await response.json();
    const events = (data.events || []).map((event) => scoreboardEvent(event, league));
    for (const market of dayMarkets) {
      const team = marketTeamLabel(market);
      if (!team) continue;
      const matches = events.filter((event) =>
        teamMatches(event.homeTeam, team) || teamMatches(event.awayTeam, team)
      );
      if (matches.length === 1 && matches[0].eventStartTime) {
        market.occurrenceTime = matches[0].eventStartTime;
      }
    }
  }));
}
function scoreboardEvent(event, league) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];
  const home = competitors.find((item) => item.homeAway === 'home') || competitors[0];
  const away = competitors.find((item) => item.homeAway === 'away') || competitors[1];
  const status = event.status || competition?.status || {};
  const state = String(status.type?.state || '').toLowerCase();
  const statusName = String(status.type?.name || status.type?.description || '').toLowerCase();
  const final = status.type?.completed === true || state === 'post' || statusName.includes('final');
  const live = state === 'in' || statusName.includes('progress') || statusName.includes('halftime');
  const names = (item) => [item?.team?.displayName,item?.team?.shortDisplayName,item?.team?.name,item?.team?.abbreviation,item?.team?.location,item?.team?.nickname].filter(Boolean);
  return { league, eventId: event.id || null, eventName: event.name || event.shortName || '', eventStartTime: event.date || null,
    status: final ? 'FINAL' : live ? 'LIVE' : state === 'pre' ? 'PRE' : 'UNKNOWN',
    homeTeam: names(home), awayTeam: names(away), homeScore: home?.score == null ? null : Number(home.score),
    awayScore: away?.score == null ? null : Number(away.score) };
}
function tickerScoreboardDate(game) {
  const match = String(game?.ticker || '').match(/TEAMTOTAL-([0-9]{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)([0-9]{2})/i);
  if (!match) return '';
  const months = { JAN:'01', FEB:'02', MAR:'03', APR:'04', MAY:'05', JUN:'06', JUL:'07', AUG:'08', SEP:'09', OCT:'10', NOV:'11', DEC:'12' };
  return '20' + match[1] + months[match[2].toUpperCase()] + match[3];
}
async function fetchScoreEvents(game) {
  const league = String(game.league || '').toUpperCase();
  const tickerDate = tickerScoreboardDate(game);
  const tickerDateMs = tickerDate ? Date.UTC(Number(tickerDate.slice(0,4)), Number(tickerDate.slice(4,6))-1, Number(tickerDate.slice(6,8)), 12) : NaN;
  const start = Date.parse(game.gameTime || game.eventStartTime || '') || tickerDateMs;
  const dates = new Set();
  // Kalshi ticker dates are the market's local event date. Always query that
  // date as well as the occurrence-time neighborhood so timezone drift in a
  // stored gameTime cannot hide a completed event from the scoreboard lookup.
  if (tickerDate) dates.add(tickerDate);
  for (const offset of [-1,0,1]) {
    const date = new Date((Number.isFinite(start) ? start : Date.now()) + offset * 86400000);
    dates.add(date.toISOString().slice(0,10).replace(/-/g,''));
  }
  if (league === 'MLB') {
    const dayDates = [...dates].map((d) => d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6,8));
    const responses = await Promise.all(dayDates.map(async (date) => {
      const url = new URL(MLB_SCHEDULE); url.searchParams.set('sportId','1'); url.searchParams.set('date',date); url.searchParams.set('hydrate','linescore');
      const response = await fetch(url.toString(), { headers:{Accept:'application/json'} });
      if (!response.ok) throw new Error('MLB scoreboard HTTP '+response.status);
      const data = await response.json();
      return (data.dates || []).flatMap((day) => (day.games || []).map((game) => ({
        _scoreboardDate: date.replace(/-/g,''), league, eventId:String(game.gamePk || ''), eventName:(game.teams?.away?.team?.name || '')+' at '+(game.teams?.home?.team?.name || ''),
        eventStartTime:game.gameDate || null,
        status:/final|completed/i.test(String(game.status?.detailedState || game.status?.abstractGameState || '')) ? 'FINAL' : /live|progress/i.test(String(game.status?.abstractGameState || game.status?.detailedState || '')) ? 'LIVE' : 'PRE',
        homeTeam:[game.teams?.home?.team?.name,game.teams?.home?.team?.clubName,game.teams?.home?.team?.teamName].filter(Boolean),
        awayTeam:[game.teams?.away?.team?.name,game.teams?.away?.team?.clubName,game.teams?.away?.team?.teamName].filter(Boolean),
        homeScore:game.teams?.home?.score == null ? null : Number(game.teams.home.score),
        awayScore:game.teams?.away?.score == null ? null : Number(game.teams.away.score),
      })));
    }));
    return responses.flat();
  }
  const path = league === 'NBA' ? 'basketball/nba' : league === 'NFL' ? 'football/nfl' : null;
  if (!path) throw new Error('Scoreboard league is unsupported: '+league);
  const responses = await Promise.all([...dates].map(async (date) => {
    const url = new URL(ESPN_BASE+'/'+path+'/scoreboard'); url.searchParams.set('dates',date); url.searchParams.set('limit','1000');
    const response = await fetch(url.toString(), { headers:{Accept:'application/json'} });
    if (!response.ok) throw new Error('ESPN scoreboard HTTP '+response.status);
    const data = await response.json();
    return (data.events || []).map((event) => ({ ...scoreboardEvent(event,league), _scoreboardDate: date }));
  }));
  return responses.flat();
}
async function resolveGameScore(game) {
  const team = String(game.team || '').trim(), opponent = String(game.opponent || '').trim();
  const isMoneyline = String(game.marketType || '').toLowerCase() === 'moneyline-record' || String(game.marketType || '').toLowerCase() === 'moneyline';
  const line = game.line == null || game.line === '' ? NaN : Number(game.line);
  const side = String(game.side || 'YES').toUpperCase();
  if (!team || (!isMoneyline && !Number.isFinite(line)) || !['YES','NO'].includes(side))
    return { ticker:game.ticker, verified:false, status:'UNKNOWN', error:'Missing team, numeric line for team-total, or YES/NO side.' };
  const events = await fetchScoreEvents(game);
  const tickerDate = tickerScoreboardDate(game);
  const matches = events.filter((event) => {
    const teamIsHome = teamMatches(event.homeTeam,team);
    const teamIsAway = teamMatches(event.awayTeam,team);
    if (!teamIsHome && !teamIsAway) return false;
    if (opponent) return (teamIsHome && teamMatches(event.awayTeam,opponent)) || (teamIsAway && teamMatches(event.homeTeam,opponent));
    // If the persisted opponent is missing, require the selected team and
    // the ticker/occurrence date to identify a unique scoreboard event.
    const occurrenceDate = Date.parse(game.gameTime || game.eventStartTime || '');
    const utcGameDate = Number.isFinite(occurrenceDate)
      ? new Date(occurrenceDate).toISOString().slice(0, 10).replace(/-/g, '')
      : '';
    return !!event._scoreboardDate &&
      (event._scoreboardDate === tickerDate || event._scoreboardDate === utcGameDate);
  });
  // A stored opponent label can differ from ESPN's canonical team name.
  // If the exact matchup failed, allow only one selected-team event on the
  // exact Kalshi ticker date; never choose between multiple candidates.
  const exactMatches = matches;
  const fallbackMatches = !exactMatches.length && tickerDate
    ? events.filter((event) =>
        event._scoreboardDate === tickerDate &&
        (teamMatches(event.homeTeam, team) || teamMatches(event.awayTeam, team))
      )
    : [];
  const resolvedMatches = exactMatches.length ? exactMatches : fallbackMatches;
  if (resolvedMatches.length !== 1) return { ticker:game.ticker, verified:false, status:'UNKNOWN', error:resolvedMatches.length ? 'Multiple scoreboard events matched this matchup.' : 'No exact matchup found on the league scoreboard.', matchesFound:resolvedMatches.length };
  const event = resolvedMatches[0], teamIsHome = teamMatches(event.homeTeam,team);
  const teamScore = teamIsHome ? event.homeScore : event.awayScore;
  const opponentScore = teamIsHome ? event.awayScore : event.homeScore;
  if (event.status !== 'FINAL' || !Number.isFinite(teamScore))
    return { ticker:game.ticker, verified:true, status:event.status, event, teamScore, opponentScore, line, side, resolved:false };
  if (isMoneyline) {
    const actualYes = teamScore > opponentScore;
    const won = side === 'YES' ? actualYes : teamScore < opponentScore;
    return { ticker:game.ticker, verified:true, status:'FINAL', event, team, opponent, teamScore, opponentScore, line:null, side, actualYes, won, resolved:true,
      comparison:teamScore+' '+(actualYes ? '>' : '<')+' '+opponentScore+'; '+side+' '+(won ? 'WON' : 'LOST') };
  }
  const actualYes = teamScore > line, won = side === 'YES' ? actualYes : !actualYes;
  return { ticker:game.ticker, verified:true, status:'FINAL', event, team, opponent, teamScore, opponentScore, line, side, actualYes, won, resolved:true,
    comparison:teamScore+' '+(actualYes ? '>' : '<=')+' '+line+'; '+side+' '+(won ? 'WON' : 'LOST') };
}

// Separate ESPN proxy handler, hosted by the existing GetKalshiMarkets endpoint.
// The action dispatch keeps this independent from Kalshi market discovery while
// avoiding a second Azure Function registration or route.
async function getEspnDataHandler(requestUrl, corsHeaders, context) {
  const resource = String(requestUrl.searchParams.get('resource') || '').toLowerCase();
  if (!['scoreboard', 'summary', 'injuries', 'athletes', 'gamelog'].includes(resource)) {
    return { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Unsupported ESPN resource.' }) };
  }

  let endpoint;
  if (resource === 'gamelog') {
    const athlete = String(requestUrl.searchParams.get('athlete') || '').trim();
    const season = String(requestUrl.searchParams.get('season') || '').trim();
    if (!/^\d{1,20}$/.test(athlete) || !/^\d{4}$/.test(season)) {
      return { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Supply a valid ESPN athlete ID and four-digit season.' }) };
    }
    endpoint = new URL('https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/' + athlete + '/gamelog');
    endpoint.searchParams.set('season', season);
  } else {
    endpoint = new URL(ESPN_BASE + '/basketball/nba/' + (resource === 'athletes' ? 'players' : resource));
    if (resource === 'athletes') endpoint.searchParams.set('limit', '1000');
  }
  if (resource === 'scoreboard') {
    const dates = String(requestUrl.searchParams.get('dates') || '').trim();
    if (!/^\d{8}(?:-\d{8})?$/.test(dates)) {
      return { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Supply dates as YYYYMMDD or YYYYMMDD-YYYYMMDD.' }) };
    }

    const dateParts = dates.split('-');
    const parseDate = (value) => {
      const year = Number(value.slice(0, 4));
      const month = Number(value.slice(4, 6));
      const day = Number(value.slice(6, 8));
      const date = new Date(Date.UTC(year, month - 1, day));
      if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
      return date;
    };
    const firstDate = parseDate(dateParts[0]);
    const lastDate = parseDate(dateParts[1] || dateParts[0]);
    if (!firstDate || !lastDate || lastDate < firstDate) {
      return { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Invalid ESPN date range. Use real dates in YYYYMMDD-YYYYMMDD order.' }) };
    }

    const dayCount = Math.floor((lastDate.getTime() - firstDate.getTime()) / 86400000) + 1;
    if (dayCount > 31) {
      return { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'ESPN scoreboard ranges are limited to 31 days per request.' }) };
    }

    const requestedLimit = Number(requestUrl.searchParams.get('limit') || 500);
    const limit = Math.max(1, Math.min(1000, Number.isFinite(requestedLimit) ? requestedLimit : 500));
    const dateList = Array.from({ length: dayCount }, (_, index) => {
      const date = new Date(firstDate.getTime() + index * 86400000);
      return date.toISOString().slice(0, 10).replace(/-/g, '');
    });

    // ESPN scoreboard accepts one YYYYMMDD date per request. Split ranges
    // into daily requests, then merge the returned events for the caller.
    const dailyResults = await Promise.all(dateList.map(async (date) => {
      const dailyEndpoint = new URL(endpoint.toString());
      dailyEndpoint.searchParams.set('dates', date);
      dailyEndpoint.searchParams.set('limit', String(limit));
      const response = await fetch(dailyEndpoint.toString(), { headers: { Accept: 'application/json' } });
      const body = await response.text();
      if (!response.ok) {
        let upstreamResponse = body;
        try { upstreamResponse = JSON.parse(body); } catch {}
        const error = new Error('ESPN scoreboard request failed for ' + date + ' with HTTP ' + response.status);
        error.diagnostic = {
          error: 'ESPN rejected a daily scoreboard request.',
          source: 'ESPN upstream',
          upstreamStatus: response.status,
          upstreamStatusText: response.statusText || '',
          requestUrl: dailyEndpoint.toString(),
          requestedRange: dates,
          failedDate: date,
          upstreamResponse,
        };
        throw error;
      }
      let data;
      try { data = JSON.parse(body); }
      catch { throw new Error('ESPN returned invalid JSON for scoreboard date ' + date); }
      return { date, data };
    }));

    const eventsById = new Map();
    const otherEvents = [];
    for (const { data } of dailyResults) {
      for (const event of Array.isArray(data.events) ? data.events : []) {
        const id = event?.id == null ? '' : String(event.id);
        if (id) eventsById.set(id, event);
        else otherEvents.push(event);
      }
    }

    const firstPayload = dailyResults[0]?.data || {};
    const merged = {
      ...firstPayload,
      events: [...eventsById.values(), ...otherEvents],
      count: eventsById.size + otherEvents.length,
      requestedDates: dateList,
      requestedRange: dates,
    };
    return {
      status: 200,
      headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      body: JSON.stringify(merged),
    };
  }

  if (['injuries', 'athletes', 'gamelog'].includes(resource)) {
    let response;
    let body;
    try {
      response = await fetch(endpoint.toString(), { headers: { Accept: 'application/json' } });
      body = await response.text();
    } catch (error) {
      const diagnostic = { error: 'ESPN request could not be completed.', source: 'ESPN upstream', requestUrl: endpoint.toString(), cause: error.message || String(error) };
      context?.log?.error('ESPN upstream request failed:', JSON.stringify(diagnostic));
      return { status: 502, headers: { ...corsHeaders, 'Cache-Control': 'no-store' }, body: JSON.stringify(diagnostic) };
    }
    if (!response.ok) {
      let upstreamResponse = body;
      try { upstreamResponse = JSON.parse(body); } catch {}
      const diagnostic = { error: 'ESPN rejected the upstream request.', source: 'ESPN upstream', upstreamStatus: response.status, upstreamStatusText: response.statusText || '', requestUrl: endpoint.toString(), upstreamResponse };
      context?.log?.error('ESPN upstream HTTP error:', JSON.stringify(diagnostic));
      return { status: 502, headers: { ...corsHeaders, 'Cache-Control': 'no-store' }, body: JSON.stringify(diagnostic) };
    }
    return { status: 200, headers: { ...corsHeaders, 'Cache-Control': 'no-store' }, body };
  }

  const event = String(requestUrl.searchParams.get('event') || '').trim();
  if (!/^\d{1,20}$/.test(event)) {
    return { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Supply a valid ESPN event ID.' }) };
  }
  endpoint.searchParams.set('event', event);

  let response;
  let body;
  try {
    response = await fetch(endpoint.toString(), { headers: { Accept: 'application/json' } });
    body = await response.text();
  } catch (error) {
    const diagnostic = {
      error: 'ESPN request could not be completed.',
      source: 'ESPN upstream',
      requestUrl: endpoint.toString(),
      cause: error.message || String(error),
    };
    context?.log?.error('ESPN upstream request failed:', JSON.stringify(diagnostic));
    return {
      status: 502,
      headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      body: JSON.stringify(diagnostic),
    };
  }

  if (!response.ok) {
    let upstreamBody = body;
    try { upstreamBody = JSON.parse(body); } catch {}
    const diagnostic = {
      error: 'ESPN rejected the upstream request.',
      source: 'ESPN upstream',
      upstreamStatus: response.status,
      upstreamStatusText: response.statusText || '',
      requestUrl: endpoint.toString(),
      upstreamResponse: upstreamBody,
    };
    context?.log?.error('ESPN upstream HTTP error:', JSON.stringify(diagnostic));
    return {
      status: 502,
      headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
      body: JSON.stringify(diagnostic),
    };
  }

  return {
    status: 200,
    headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
    body,
  };
}
async function getKalshiMarketsHandler(context, req) {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json',
  };

  if (req.method === 'OPTIONS') {
    context.res = { status: 204, headers: corsHeaders, body: '' };
    return;
  }

  try {
    const requestUrl = new URL(req.url || 'https://localhost/api/GetKalshiMarkets');
    if (requestUrl.searchParams.get('action') === 'espn') {
      context.res = await getEspnDataHandler(requestUrl, corsHeaders, context);
      return;
    }
    if (requestUrl.searchParams.get('action') === 'discovery') {
      const discovered = await fetchDiscoveryMarkets();
      context.res = {
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({ discovered, fetchedAt: new Date().toISOString() }),
      };
      return;
    }
    if (requestUrl.searchParams.get('action') === 'quotes') {
      const tickers = [...new Set((requestUrl.searchParams.get('tickers') || '').split(',').map((value) => value.trim()).filter((value) => /^[A-Z0-9-]{3,128}$/.test(value)))].slice(0, 100);
      if (!tickers.length) { context.res = { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Supply one or more market tickers.' }) }; return; }
      const url = new URL(KALSHI_BASE + '/markets');
      url.searchParams.set('tickers', tickers.join(',')); url.searchParams.set('limit', String(tickers.length));
      const response = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Kalshi quote refresh returned HTTP ' + response.status);
      const payload = await response.json();
      const markets = (Array.isArray(payload.markets) ? payload.markets : []).map((market) => ({
        ticker: market.ticker, status: market.status || '',
        yesAsk: market.yes_ask_dollars ?? (market.yes_ask == null ? null : Number(market.yes_ask) / 100),
        lastPrice: market.last_price_dollars ?? (market.last_price == null ? null : Number(market.last_price) / 100),
        volume24h: market.volume_24h_fp ?? market.volume_24h ?? 0,
      }));
      context.res = { status: 200, headers: corsHeaders, body: JSON.stringify({ markets, fetchedAt: new Date().toISOString() }) }; return;
    }
    if (requestUrl.searchParams.get('action') === 'quotes') {
      const tickers = [...new Set((requestUrl.searchParams.get('tickers') || '').split(',').map((value) => value.trim()).filter((value) => /^[A-Z0-9-]{3,128}$/.test(value)))].slice(0, 100);
      if (!tickers.length) { context.res = { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Supply one or more market tickers.' }) }; return; }
      const url = new URL(KALSHI_BASE + '/markets');
      url.searchParams.set('tickers', tickers.join(','));
      url.searchParams.set('limit', String(tickers.length));
      const response = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Kalshi quote refresh returned HTTP ' + response.status);
      const payload = await response.json();
      const markets = (Array.isArray(payload.markets) ? payload.markets : []).map((market) => ({
        ticker: market.ticker, status: market.status || '',
        yesAsk: market.yes_ask_dollars ?? (market.yes_ask == null ? null : Number(market.yes_ask) / 100),
        lastPrice: market.last_price_dollars ?? (market.last_price == null ? null : Number(market.last_price) / 100),
        volume24h: market.volume_24h_fp ?? market.volume_24h ?? 0,
      }));
      context.res = { status: 200, headers: corsHeaders, body: JSON.stringify({ markets, fetchedAt: new Date().toISOString() }) };
      return;
    }
    if (requestUrl.searchParams.get('action') === 'score-resolve') {
      let games = [];
      try { games = JSON.parse(requestUrl.searchParams.get('games') || '[]'); } catch {}
      if (!Array.isArray(games) || !games.length) {
        context.res = { status:400, headers:corsHeaders, body:JSON.stringify({error:'Supply game score metadata.'}) };
        return;
      }
      const results = await Promise.all(games.slice(0,50).map(async (game) => {
        try { return await resolveGameScore(game); }
        catch (error) { return { ticker:game?.ticker, verified:false, status:'UNKNOWN', error:error.message || 'Scoreboard lookup failed.' }; }
      }));
      context.res = { status:200, headers:corsHeaders, body:JSON.stringify({results,fetchedAt:new Date().toISOString()}) };
      return;
    }
    if (requestUrl.searchParams.get('action') === 'resolve') {
      const tickers = [...new Set((requestUrl.searchParams.get('tickers') || '').split(',').map((value) => value.trim()).filter(Boolean))].slice(0, 50);
      if (!tickers.length) {
        context.res = { status: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Supply one or more market tickers.' }) };
        return;
      }
      const markets = await Promise.all(tickers.map(async (ticker) => {
        if (!/^[A-Z0-9-]{3,128}$/.test(ticker)) return { ticker, error: 'Invalid ticker.' };
        const response = await fetch(KALSHI_BASE + '/markets/' + encodeURIComponent(ticker), { headers: { Accept: 'application/json' } });
        if (!response.ok) return { ticker, error: 'Market lookup returned HTTP ' + response.status };
        const payload = await response.json();
        const market = payload.market || payload;
        return {
          ticker,
          status: String(market.status || '').toLowerCase(),
          result: String(market.result || '').toLowerCase(),
          settlementValue: market.settlement_value_dollars ?? market.settlement_value ?? null,
          closeTime: market.close_time || '',
          expirationTime: market.expected_expiration_time || '',
          yesAsk: market.yes_ask_dollars ?? (market.yes_ask == null ? null : Number(market.yes_ask) / 100),
          yesBid: market.yes_bid_dollars ?? (market.yes_bid == null ? null : Number(market.yes_bid) / 100),
          noAsk: market.no_ask_dollars ?? (market.no_ask == null ? null : Number(market.no_ask) / 100),
          noBid: market.no_bid_dollars ?? (market.no_bid == null ? null : Number(market.no_bid) / 100),
          lastPrice: market.last_price_dollars ?? (market.last_price == null ? null : Number(market.last_price) / 100),
          volume24h: market.volume_24h_fp ?? market.volume_24h ?? 0,
        };
      }));
      context.res = { status: 200, headers: corsHeaders, body: JSON.stringify({ markets, fetchedAt: new Date().toISOString() }) };
      return;
    }
    const started = Date.now();
    const raw = [];

    // Fetch each supported series concurrently. Each series still follows its
    // own cursor chain in order, while one large league cannot delay all the
    // other leagues from being included in this scan.
    const seriesResults = await Promise.all(PRIORITY_SERIES.map(async (series) => {
      try {
        const markets = await fetchSeries(series);
        return markets.map((m) => ({ m, _series: series }));
      } catch (e) {
        context.log.warn(`Series ${series} failed: ${e.message}`);
        return [];
      }
    }));
    for (const markets of seriesResults) raw.push(...markets);

    const normalized = raw.map(({ m, _series }) => {
      const market = normalizeMarket(m);
      const priority = {
        KXNFLTEAMTOTAL: 0, KXMLBTEAMTOTAL: 1, KXNBATEAMTOTAL: 2, KXNCAMBT: 3,
        KXNFLGAME: 4, KXNBAGAME: 5, KXMLBGAME: 6, KXNBAPTS: 7, KXNBA3PT: 8,
      };
      market.priority = priority[_series] ?? 99;
      return market;
    });

    // Kalshi's market occurrence_datetime is not consistently populated.
    // Recover the actual scheduled kickoff/tip from ESPN by ticker date and
    // selected team, rather than excluding otherwise valid future ladders.
    try {
      await enrichScheduledOccurrences(normalized);
    } catch (error) {
      context.log.warn('Scheduled occurrence enrichment failed: ' + error.message);
    }

    normalized.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return b.openInterest - a.openInterest;
    });

    context.res = {
      status: 200,
      headers: corsHeaders,
      body: JSON.stringify({
        nonce: Math.floor(Math.random() * 1e9),
        fetchedAt: new Date().toISOString(),
        durationMs: Date.now() - started,
        count: normalized.length,
        byLeague: normalized.reduce((acc, market) => {
          acc[market.league] = (acc[market.league] || 0) + 1;
          return acc;
        }, {}),
        markets: normalized,
      }),
    };
  } catch (e) {
    context.log.error('Kalshi proxy failed:', e.message);
    context.res = {
      status: 502,
      headers: corsHeaders,
      body: JSON.stringify({ error: e.message || 'Kalshi fetch failed' }),
    };
  }
}

app.http('GetKalshiMarkets', {
  methods: ['GET', 'OPTIONS'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const legacyLog = (...args) => context.log(...args);
    legacyLog.warn = (...args) => context.warn(...args);
    legacyLog.error = (...args) => context.error(...args);

    const legacyContext = { log: legacyLog, res: null };
    await getKalshiMarketsHandler(legacyContext, { method: request.method, url: request.url });
    const result = legacyContext.res;

    if (!result) {
      return {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Function completed without an HTTP response.' }),
      };
    }

    return { status: result.status, headers: result.headers, body: result.body };
  },
});
