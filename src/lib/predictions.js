// AngelicGTrader — two-pass team-total strategy.
//   Pass 1 (cliff): walk up from the 50% anchor; first step >= strongDelta wins.
//   Pass 2 (midpoint): for ladders with no cliff, back off `midBackOff` lines
//                      from the midpoint of the ladder.
// Event start is occurrenceTime only. Kalshi expectedExpiration/closeTime are
// market expiry/close timestamps, NOT reliable substitutes for game kickoff.

const TEAM_TOTAL = /^KX([A-Z0-9]+?)TEAMTOTAL-/;

export const DEFAULTS = {
  anchorTarget: 0.50,
  weakDelta: 0.10,
  strongDelta: 0.16,
  backOffSteps: 5,
  midBackOff: 3,
  minMidLadder: 6,
  maxHoursToClose: 48,
};

function leagueOf(ticker = '') {
  const m = ticker.match(TEAM_TOTAL);
  return m ? m[1] : null;
}
function teamName(subtitle = '') {
  const cleaned = String(subtitle || '').replace(/^Will\s+(?:the\s+)?/i, '').replace(/\s+score\s+over\s+/i, ' over ');
  const m = cleaned.match(/^(.+?)\s+over\s+/i);
  return m ? m[1].trim() : cleaned;
}
function parseLine(subtitle = '') {
  const m = subtitle.match(/over\s+([\d.]+)/i);
  return m ? Number(m[1]) : null;
}

// Only occurrence_datetime is accepted as the actual event start.
function resolveGameTime(m) {
  // Fail closed when the provider has no explicit event occurrence timestamp.
  return m.occurrenceTime || '';
}

export function computePredictions(markets, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const now = Date.now();
  const closeCutoff = now + cfg.maxHoursToClose * 3_600_000;

  const moneylines = markets.filter((m) => {
    if (!/^KX(NFL|NBA|MLB)GAME-/.test(m.ticker || '')) return false;
    const status = String(m.status || '').toLowerCase();
    if ((status && !['open', 'active'].includes(status)) || m.isClosed === true) return false;
    const eventStart = resolveGameTime(m);
    const eventStartMs = eventStart ? Date.parse(eventStart) : NaN;
    if (!Number.isFinite(eventStartMs) || eventStartMs <= now) return false;
    const marketClose = m.closeTime ? Date.parse(m.closeTime) : NaN;
    if (Number.isFinite(marketClose) && marketClose <= now) return false;
    const asks = [Number(m.yesAsk), Number(m.noAsk)];
    return asks.some((ask) => Number.isFinite(ask) && ask > 0 && ask < 1 && (1 / ask) >= 1.03 && (1 / ask) <= 1.20);
  }).map((m) => ({ ...m, marketType: 'moneyline', league: String(m.ticker).match(/^KX(NFL|NBA|MLB)GAME-/)?.[1] || null }));

  const omittedByLadder = new Map();
  const teamTotals = [];
  const seenTeamTotalTickers = new Set();
  for (const m of markets) {
    if (!TEAM_TOTAL.test(m.ticker || '')) continue;
    const line = parseLine(m.subtitle || m.title || '');
    const team = teamName(m.subtitle || m.title || '');
    const event = m.eventTicker || m.ticker;
    const key = `${event}::${team || 'UNKNOWN TEAM'}`;
    if (!omittedByLadder.has(key)) omittedByLadder.set(key, {
      key, event, team: team || 'UNKNOWN TEAM', league: leagueOf(m.ticker),
      omitted: [], eligible: [], ladderReason: '',
    });
    const group = omittedByLadder.get(key);
    const status = String(m.status || '').toLowerCase();
    const eventStart = resolveGameTime(m);
    const eventStartMs = eventStart ? Date.parse(eventStart) : NaN;
    const marketClose = m.closeTime ? Date.parse(m.closeTime) : NaN;
    let reason = '';
    if (seenTeamTotalTickers.has(m.ticker)) reason = 'duplicate ticker';
    else if (line == null) reason = 'could not parse team-total line';
    else if ((status && !['open', 'active', 'unopened'].includes(status)) || m.isClosed === true) reason = 'market status is not eligible: ' + (status || (m.isClosed ? 'closed' : 'unknown'));
    else if (!Number.isFinite(eventStartMs)) reason = 'missing or invalid occurrenceTime';
    else if (eventStartMs <= now) reason = 'game already started';
    else if (Number.isFinite(marketClose) && marketClose <= now) reason = 'market closeTime has passed';
    if (m.ticker) seenTeamTotalTickers.add(m.ticker);
    const entry = { ticker: m.ticker || '', line, status: status || '(blank)', occurrenceTime: eventStart || '', closeTime: m.closeTime || '', reason };
    if (reason) group.omitted.push(entry);
    else {
      group.eligible.push(entry);
      teamTotals.push(m);
    }
  }

  const ladders = new Map();
  for (const m of teamTotals) {
    const line = parseLine(m.subtitle || m.title || '');
    if (line == null) continue;
    const team = teamName(m.subtitle || m.title || '');
    const event = m.eventTicker || m.ticker;
    const key = `${event}::${team}`;
    if (!ladders.has(key)) {
      ladders.set(key, {
        key, event, team,
        league: leagueOf(m.ticker),
        status: m.status || '',
        closeTime: m.closeTime,
        expectedExpiration: m.expectedExpiration,
        occurrenceTime: m.occurrenceTime || '',
        gameTime: resolveGameTime(m),
        lines: [],
      });
    }
    const ladderLines = ladders.get(key).lines;
    // Market feeds/cache can contain the same ticker more than once. Keep one
    // row per contract so the scanner cannot evaluate or log duplicate rungs.
    if (!ladderLines.some((existing) => existing.ticker === m.ticker)) {
      ladderLines.push({
        ticker: m.ticker,
        line,
        yesAsk: m.yesAsk,
        yesBid: m.yesBid,
        noAsk: m.noAsk ?? (m.yesBid == null ? null : 1 - m.yesBid),
        noBid: m.noBid ?? (m.yesAsk == null ? null : 1 - m.yesAsk),
        openInterest: m.openInterest,
        volume24h: m.volume24h,
      });
    }
  }

  const cliffRows = [];
  const midRows = [];
  const diagnostics = [];

  for (const ladder of ladders.values()) {
    ladder.lines.sort((a, b) => a.line - b.line);
    const lines = ladder.lines;

    if (lines.length < 2) {
      diagnostics.push({ ...ladder, reason: 'ladder too short', steps: [], anchorIdx: 0 });
      continue;
    }

    let anchorIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < lines.length; i++) {
      const p = lines[i].yesAsk;
      if (p == null) continue;
      const d = Math.abs(p - cfg.anchorTarget);
      if (d < bestDist) { bestDist = d; anchorIdx = i; }
    }

    const steps = [];
    let strongIdx = -1;
    let strongDelta = null;
    for (let i = anchorIdx; i < lines.length - 1; i++) {
      const a = lines[i].yesAsk;
      const b = lines[i + 1].yesAsk;
      if (a == null || b == null) continue;
      const delta = a - b;
      steps.push({ from: i, to: i + 1, delta });
      if (delta >= cfg.strongDelta) { strongIdx = i + 1; strongDelta = delta; break; }
    }

    const gtMs = ladder.occurrenceTime ? Date.parse(ladder.occurrenceTime) : NaN;
    const withinWindow = Number.isFinite(gtMs) && gtMs > now && gtMs <= closeCutoff;

    if (strongIdx !== -1) {
      const targetIdx = Math.max(0, strongIdx - cfg.backOffSteps);
      const target = lines[targetIdx];
      if (target && target.yesAsk != null) {
        const payout = 1 / target.yesAsk;
        cliffRows.push({
          ...ladder,
          strategy: 'cliff',
          anchorIdx, strongIdx, targetIdx,
          anchor: lines[anchorIdx],
          strong: lines[strongIdx],
          recommended: target,
          strongDelta,
          backOffSteps: cfg.backOffSteps,
          payout,
          withinWindow,
          flags: withinWindow ? [] : ['outside close window'],
          steps,
        });
        continue;
      }
    }

    if (lines.length < cfg.minMidLadder) {
      diagnostics.push({ ...ladder, reason: `no cliff · ladder < ${cfg.minMidLadder} for midpoint`, steps, anchorIdx });
      continue;
    }

    const midIdx = Math.floor((lines.length - 1) / 2);
    const targetIdx = Math.max(0, midIdx - cfg.midBackOff);
    const target = lines[targetIdx];
    if (!target || target.yesAsk == null) {
      diagnostics.push({ ...ladder, reason: 'midpoint target unpriceable', steps, anchorIdx });
      continue;
    }

    const payout = 1 / target.yesAsk;
    midRows.push({
      ...ladder,
      strategy: 'midpoint',
      anchorIdx, midIdx, targetIdx,
      anchor: lines[anchorIdx],
      mid: lines[midIdx],
      recommended: target,
      midBackOff: cfg.midBackOff,
      payout,
      withinWindow,
      flags: withinWindow ? [] : ['outside close window'],
      steps,
    });
  }

  const sortWithin = (rows) => rows.sort((a, b) => {
    const priority = (league) => league === 'NFL' ? 0 : league === 'MLB' ? 1 : league === 'NBA' ? 2 : 3;
    const aNfl = priority(a.league), bNfl = priority(b.league);
    if (aNfl !== bNfl) return aNfl - bNfl;
    return b.payout - a.payout;
  });
  sortWithin(cliffRows);
  sortWithin(midRows);

  return {
    predictions: [...cliffRows, ...midRows],
    moneylines,
    cliffCount: cliffRows.length,
    midCount: midRows.length,
    diagnostics,
    ladderReport: [...omittedByLadder.values()].map((group) => {
      const key = group.key;
      const included = [...cliffRows, ...midRows].find((item) => item.key === key);
      const failed = diagnostics.find((item) => item.key === key);
      const allEntries = [...group.eligible, ...group.omitted];
      const occurrenceTime = allEntries.find((item) => item.occurrenceTime)?.occurrenceTime || '';
      const lines = allEntries.map((item) => item.line).filter((line) => line != null).sort((a, b) => a - b);
      const omittedCount = group.omitted.length + (failed ? group.eligible.length : 0);
      return {
        key, event: group.event, team: group.team, league: group.league,
        occurrenceTime, marketCount: allEntries.length,
        eligibleCount: failed ? 0 : group.eligible.length,
        omittedCount,
        lineRange: lines.length ? String(lines[0]) + '–' + String(lines[lines.length - 1]) : 'unparsed',
        result: included ? 'INCLUDED · ' + included.strategy
          : failed ? 'NOT INCLUDED · ' + failed.reason
          : group.eligible.length ? 'NOT INCLUDED · filtered after ladder evaluation'
          : 'NOT INCLUDED · no eligible rungs',
      };
    }).sort((a, b) => {
      const at = Date.parse(a.occurrenceTime || '') || Infinity;
      const bt = Date.parse(b.occurrenceTime || '') || Infinity;
      return at - bt || String(a.event).localeCompare(String(b.event)) || String(a.team).localeCompare(String(b.team));
    }),
    omittedLadders: [...omittedByLadder.values()].map((group) => {
      const failed = diagnostics.find((item) => item.key === group.key);
      const ladderReason = failed?.reason || '';
      const omitted = failed
        ? [...group.omitted, ...group.eligible.map((item) => ({ ...item, reason: 'ladder excluded: ' + ladderReason }))]
        : group.omitted;
      return { ...group, omitted, ladderReason, omittedCount: omitted.length };
    }).filter((group) => group.omitted.length),
  };
}