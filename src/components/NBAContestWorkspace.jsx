import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { fetchNbaDiscoveryMarkets, fetchNbaInjuries, fetchNbaPlayerGamelog, fetchNbaScoreboard, searchNbaAthletes } from '../lib/nbaData';

function teamOf(competitor) {
  const team = competitor?.team || {};
  return {
    id: String(team.id || ''),
    name: team.displayName || team.name || team.shortDisplayName || 'Team',
    abbreviation: String(team.abbreviation || '').toUpperCase(),
    score: competitor?.score ?? null,
    homeAway: competitor?.homeAway || '',
  };
}
function eventParts(event) {
  const competition = event?.competitions?.[0] || {};
  const competitors = competition.competitors || [];
  const away = competitors.find((item) => item.homeAway === 'away') || competitors[0] || {};
  const home = competitors.find((item) => item.homeAway === 'home') || competitors[1] || {};
  const status = event.status || competition.status || {};
  const state = String(status.type?.state || '').toLowerCase();
  const completed = status.type?.completed === true || state === 'post';
  const live = state === 'in';
  return {
    id: String(event.id || ''),
    date: event.date || '',
    away: teamOf(away),
    home: teamOf(home),
    status: completed ? 'FINAL' : live ? 'LIVE' : 'UPCOMING',
    statusText: status.type?.shortDetail || status.type?.description || 'Scheduled',
    name: event.name || event.shortName || '',
  };
}
function gameCode(game) {
  const date = new Date(game.date);
  if (!Number.isFinite(date.getTime())) return game.id;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: '2-digit', month: 'short', day: '2-digit' }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return get('year') + get('month').toUpperCase() + get('day') + (game.away.abbreviation || 'AWY') + (game.home.abbreviation || 'HME');
}
function parsePlayerMarket(market) {
  const label = String(market.subtitle || market.title || '');
  const lineMatch = label.match(/:\s*([\d.]+)\s*\+/) || label.match(/(?:over|at least)\s*([\d.]+)/i) || String(market.ticker || '').match(/-(\d+(?:\.\d+)?)$/);
  const player = (label.match(/^(.+?):\s*[\d.]+\s*\+/)?.[1] || label
    .replace(/^Will\s+/i, '')
    .replace(/\s+(?:score|make|record)\s+(?:over|at least)\s+[\d.]+.*$/i, '')
    .replace(/\s+over\s+[\d.]+.*$/i, '')
    .replace(/\s+(?:points|three-pointers|3-pointers|3pt)\s*$/i, '')).trim();
  const type = /^KXNBA3PT-/.test(market.ticker || '') ? 'threes' : /^KXNBAPTS-/.test(market.ticker || '') ? 'points' : '';
  if (!type || !player) return null;
  return { ...market, player, type, line: lineMatch ? Number(lineMatch[1]) : null, athleteId: market.athleteId || market.playerId || market.athlete_id || null };
}
function extractGamelogRows(payload) {
  const rows = [];
  const names = payload?.names || payload?.labels || [];
  const eventValues = Array.isArray(payload?.events) ? payload.events : Object.values(payload?.events || {});
  const statIndex = (pattern) => names.findIndex((name) => pattern.test(String(name || '')));
  const pointsIndex = statIndex(/^(points|pts)$/i);
  const threesIndex = statIndex(/three.?point.*made|3pt|3pm/i);
  for (const event of eventValues) {
    const stats = event.stats || event.statistics || [];
    const valueAt = (index) => {
      if (index < 0) return NaN;
      const raw = Array.isArray(stats) ? stats[index] : stats?.[names[index]];
      const match = String(raw ?? '').match(/^-?\\d+(?:\\.\\d+)?/);
      return match ? Number(match[0]) : NaN;
    };
    const points = Number(event.points ?? event.PTS ?? event.pts ?? valueAt(pointsIndex));
    const threes = Number(event.threePointFieldGoalsMade ?? event.threePointersMade ?? event['3PM'] ?? valueAt(threesIndex));
    const date = event.date || event.gameDate || event.eventDate || event.competition?.date || '';
    const opponent = event.opponent?.displayName || event.opponent?.name || event.opponent?.abbreviation ||
      event.opponent?.shortDisplayName || event.competitor?.displayName || event.opponentName || '';
    if (date && (Number.isFinite(points) || Number.isFinite(threes))) {
      rows.push({ date, opponent, points: Number.isFinite(points) ? points : null, threes: Number.isFinite(threes) ? threes : null, result: event.result || event.gameResult || '' });
    }
  }
  const unique = new Map();
  rows.forEach((row) => {
    const key = [row.date, row.opponent, row.points, row.threes].join('|');
    if (!unique.has(key)) unique.set(key, row);
  });
  return [...unique.values()].sort((a, b) => Date.parse(b.date || '') - Date.parse(a.date || '')).slice(0, 10);
}
function injuryRows(payload) {
  const teams = Array.isArray(payload) ? payload : payload?.injuries || payload?.teams || [];
  const result = [];
  teams.forEach((entry) => {
    const team = entry.team || entry;
    (entry.injuries || []).forEach((injury) => {
      const athlete = injury.athlete || injury.player || {};
      result.push({
        team: team.displayName || team.name || team.abbreviation || 'NBA',
        player: athlete.displayName || athlete.fullName || athlete.name || 'Unknown player',
        status: injury.status || injury.type?.description || 'Status unavailable',
        detail: injury.details?.detail || injury.details?.type || injury.shortComment || injury.longComment || injury.comment || injury.type?.description || '',
        date: injury.date || injury.lastUpdated || '',
      });
    });
  });
  return result;
}

export default function NBAContestWorkspace({ markets = [] }) {
  const [games, setGames] = useState([]);
  const [injuries, setInjuries] = useState([]);
  const [nbaMarkets, setNbaMarkets] = useState(markets);
  const [marketError, setMarketError] = useState('');
  const [loading, setLoading] = useState(false);
  const [injuryError, setInjuryError] = useState('');
  const [scheduleError, setScheduleError] = useState('');
  const [selectedGameId, setSelectedGameId] = useState('');
  const [contest, setContest] = useState('winner');
  const [athletes, setAthletes] = useState([]);
  const [athleteError, setAthleteError] = useState('');
  const [selectedLadder, setSelectedLadder] = useState(0);
  const [sliderValues, setSliderValues] = useState({});
  const [gamelogs, setGamelogs] = useState({});
  const [gamelogLoading, setGamelogLoading] = useState({});
  const [showInjuries, setShowInjuries] = useState(true);

  const refresh = async () => {
    setLoading(true);
    setScheduleError('');
    setInjuryError('');
    setMarketError('');
    const [scheduleResult, injuryResult, marketResult] = await Promise.allSettled([
      fetchNbaScoreboard(new Date(), 8), fetchNbaInjuries(), fetchNbaDiscoveryMarkets(),
    ]);
    if (scheduleResult.status === 'fulfilled') {
      const rows = (scheduleResult.value.events || []).map(eventParts)
        .filter((game) => game.date && game.status !== 'FINAL' && (game.status === 'LIVE' || Date.parse(game.date) > Date.now()))
        .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      setGames(rows);
      setSelectedGameId((old) => rows.some((game) => game.id === old) ? old : rows[0]?.id || '');
    } else setScheduleError(scheduleResult.reason?.message || 'Could not load the NBA schedule.');
    if (injuryResult.status === 'fulfilled') setInjuries(injuryRows(injuryResult.value));
    else setInjuryError(injuryResult.reason?.message || 'Could not load NBA injury reports.');
    if (marketResult.status === 'fulfilled') setNbaMarkets(marketResult.value);
    else setMarketError(marketResult.reason?.message || 'Could not refresh NBA player and game markets.');
    setLoading(false);
  };

  useEffect(() => { refresh(); }, []);

  const selectedGame = games.find((game) => game.id === selectedGameId) || null;
  const eventMarkets = useMemo(() => {
    if (!selectedGame) return [];
    const code = gameCode(selectedGame).toUpperCase();
    return [...markets, ...nbaMarkets].filter((market, index, all) => all.findIndex((item) => item.ticker === market.ticker) === index).filter((market) => {
      const ticker = String(market.ticker || '').toUpperCase();
      const eventTicker = String(market.eventTicker || '').toUpperCase();
      return ticker.includes(code) || eventTicker.includes(code) || ticker.includes(selectedGame.id);
    });
  }, [markets, nbaMarkets, selectedGame]);
  const playerLadders = useMemo(() => {
    const grouped = new Map();
    eventMarkets.map(parsePlayerMarket).filter(Boolean).forEach((market) => {
      const key = market.type + '|' + market.player;
      if (!grouped.has(key)) grouped.set(key, { key, player: market.player, type: market.type, markets: [], athleteId: market.athleteId });
      const ladder = grouped.get(key);
      if (!ladder.markets.some((row) => row.ticker === market.ticker)) ladder.markets.push(market);
      ladder.athleteId = ladder.athleteId || market.athleteId;
    });
    const sorted = [...grouped.values()].map((ladder) => ({ ...ladder, markets: ladder.markets.sort((a,b) => (a.line ?? 0) - (b.line ?? 0)) }))
      .sort((a,b) => Math.max(...b.markets.map((market) => Number(market.volume24h) || 0)) - Math.max(...a.markets.map((market) => Number(market.volume24h) || 0)) || a.player.localeCompare(b.player));
    const selected = [...sorted.filter((ladder) => ladder.type === 'points').slice(0, 3), ...sorted.filter((ladder) => ladder.type === 'threes').slice(0, 3)];
    const selectedKeys = new Set(selected.map((ladder) => ladder.key));
    return [...selected, ...sorted.filter((ladder) => !selectedKeys.has(ladder.key)).slice(0, Math.max(0, 6 - selected.length))];
  }, [eventMarkets]);
  const activeLadder = playerLadders[selectedLadder] || null;

  useEffect(() => {
    if (!['points', 'threes'].includes(contest) || !playerLadders.length) return undefined;
    let cancelled = false;
    const loadAll = async () => {
      const pending = playerLadders.filter((ladder) => !gamelogs[ladder.key] && !gamelogLoading[ladder.key]);
      if (!pending.length) return;
      setGamelogLoading((old) => ({ ...old, ...Object.fromEntries(pending.map((ladder) => [ladder.key, true])) }));
      try {
        let list = athletes;
        if (pending.some((ladder) => !ladder.athleteId) && !list.length) {
          const response = await searchNbaAthletes();
          list = response.athletes || response.items || response.sports?.[0]?.leagues?.[0]?.athletes || [];
          if (!cancelled) setAthletes(list);
        }
        const season = new Date().getMonth() >= 9 ? new Date().getFullYear() + 1 : new Date().getFullYear();
        for (let index = 0; index < pending.length; index += 1) {
          const ladder = pending[index];
          if (index > 0) await new Promise((resolve) => setTimeout(resolve, 800));
          if (cancelled) return;
          try {
            let athleteId = ladder.athleteId;
            if (!athleteId) {
              const match = list.find((item) => {
                const athlete = item.athlete || item;
                const name = String(athlete.displayName || athlete.fullName || athlete.name || '').toLowerCase();
                return name === ladder.player.toLowerCase();
              });
              athleteId = (match?.athlete || match)?.id;
            }
            if (!athleteId) throw new Error('ESPN player ID was not found for ' + ladder.player + '.');
            const payload = await fetchNbaPlayerGamelog(athleteId, season);
            const rows = extractGamelogRows(payload);
            if (!cancelled) setGamelogs((old) => ({ ...old, [ladder.key]: { rows, athleteId } }));
          } catch (error) {
            if (!cancelled) setGamelogs((old) => ({ ...old, [ladder.key]: { rows: [], error: error.message } }));
          } finally {
            if (!cancelled) setGamelogLoading((old) => ({ ...old, [ladder.key]: false }));
          }
        }
      } catch (error) {
        if (!cancelled) {
          setGamelogs((old) => ({ ...old, ...Object.fromEntries(pending.map((ladder) => [ladder.key, { rows: [], error: error.message }])) }));
          setGamelogLoading((old) => ({ ...old, ...Object.fromEntries(pending.map((ladder) => [ladder.key, false])) }));
        }
      }
    };
    loadAll();
    return () => { cancelled = true; };
  }, [contest, selectedGameId, playerLadders.map((ladder) => ladder.key).join('|')]);

  const contestMarkets = useMemo(() => {
    const prefixes = { winner: /^KXNBAGAME-/, team: /^KXNBATEAMTOTAL-/, points: /^KXNBAPTS-/, threes: /^KXNBA3PT-/ };
    return eventMarkets.filter((market) => prefixes[contest].test(String(market.ticker || '')));
  }, [eventMarkets, contest]);
  const selectedLog = activeLadder ? gamelogs[activeLadder.key] : null;
  const recentRows = selectedLog?.rows || [];
  const ladderIndex = activeLadder ? (sliderValues[activeLadder.key] ?? Math.max(0, activeLadder.markets.length - 1)) : 0;
  const selectedMarket = activeLadder?.markets[ladderIndex] || null;
  const formatGameDate = (value) => value ? new Date(value).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Time unavailable';

  return (
    <section className="panel nba-contest-workspace" style={{ marginTop: 18 }}>
      <div className="panel-heading" style={{ alignItems: 'center' }}>
        <div><div className="eyebrow">GAME DATA · NBA</div><h2>Upcoming games & player markets</h2><p>Choose a matchup to open its winner, team total, player points, and three-pointers contests.</p></div>
        <button type="button" className="secondary-btn" onClick={refresh} disabled={loading}><RefreshCw size={14} className={loading ? 'spin' : ''}/> Refresh NBA data</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 1fr) minmax(280px, 1fr)', gap: 14 }}>
        <div>
          <div className="eyebrow" style={{ marginBottom: 8 }}><CalendarDays size={13}/> UPCOMING GAMES</div>
          {scheduleError && <div className="notice error-notice">{scheduleError}</div>}
          {marketError && <div className="notice error-notice">{marketError}</div>}
          {!games.length && !scheduleError && <div className="empty-state">{loading ? 'Loading upcoming NBA games…' : 'No upcoming NBA games found in the next eight days.'}</div>}
          <div style={{ display: 'grid', gap: 6 }}>
            {games.map((game) => (
              <div key={game.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', alignItems: 'center', gap: 8, padding: '9px 10px', border: '1px solid var(--border, #333)', borderRadius: 9, background: selectedGameId === game.id ? 'var(--panel-raised, rgba(255,255,255,.05))' : 'transparent' }}>
                <div style={{ minWidth: 0 }}><b>{game.away.name} at {game.home.name}</b><small style={{ display: 'block', opacity: .72, marginTop: 3 }}>{formatGameDate(game.date)} · {game.statusText}</small></div>
                <button type="button" className="secondary-btn" onClick={() => { setSelectedGameId(game.id); setSelectedLadder(0); setContest('winner'); }} aria-label={'Open ' + game.away.name + ' at ' + game.home.name}>NBA · {gameCode(game)}</button>
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="eyebrow" style={{ marginBottom: 8 }}><AlertTriangle size={13}/> CURRENT INJURY REPORT</div>
          <button type="button" className="secondary-btn" onClick={() => setShowInjuries((value) => !value)} style={{ marginBottom: 8 }}>{showInjuries ? 'Hide' : 'Show'} injury list ({injuries.length}) <ChevronDown size={14}/></button>
          {injuryError && <div className="notice error-notice">{injuryError}</div>}
          {showInjuries && <div style={{ maxHeight: 390, overflowY: 'auto', display: 'grid', gap: 6 }}>
            {injuries.map((injury, index) => <div key={injury.player + injury.team + index} style={{ padding: '8px 10px', border: '1px solid var(--border, #333)', borderRadius: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><b>{injury.player}</b><span className="status-pill">{injury.status}</span></div>
              <small style={{ display: 'block', opacity: .75 }}>{injury.team}{injury.detail ? ' · ' + injury.detail : ''}</small>
            </div>)}
            {!injuries.length && !injuryError && <div className="empty-state">{loading ? 'Loading injury report…' : 'ESPN reports no current NBA injuries.'}</div>}
          </div>}
        </div>
      </div>

      <div style={{ borderTop: '1px solid var(--border, #333)', marginTop: 16, paddingTop: 14 }}>
        <div className="panel-heading"><div><h3>{selectedGame ? selectedGame.away.name + ' at ' + selectedGame.home.name : 'Select a matchup'}</h3><p>{selectedGame ? formatGameDate(selectedGame.date) + ' · ' + selectedGame.statusText : 'Choose an upcoming game above to load its contests.'}</p></div></div>
        {selectedGame && <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginBottom: 12 }}>
          {[['winner','Winner'],['team','Team points over'],['points','Individual points over'],['threes','Individual 3PT over']].map(([key,label]) => <button key={key} type="button" className={contest === key ? 'primary-btn' : 'secondary-btn'} onClick={() => setContest(key)}>{label}</button>)}
        </div>}
        {selectedGame && <div className="notice" style={{ display: 'block', marginBottom: 12 }}>
          <b>{selectedGame.away.name} {selectedGame.away.score ?? '—'} · {selectedGame.home.score ?? '—'} {selectedGame.home.name}</b>
          <small style={{ display: 'block', marginTop: 4 }}>Contest markets found: {contestMarkets.length}</small>
          {contestMarkets.length > 0 && <div style={{ display: 'grid', gap: 5, marginTop: 8 }}>
            {contestMarkets.slice(0, 20).map((market) => <div key={market.ticker} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{market.subtitle || market.title || market.ticker}</span><span>{market.yesAsk == null ? '—' : Math.round(Number(market.yesAsk) * 100) + '¢'}</span></div>)}
          </div>}
          {!contestMarkets.length && <small>No matching open Kalshi markets were found in the current market cache for this matchup.</small>}
        </div>}
        {selectedGame && ['points','threes'].includes(contest) && <div>
          <div className="eyebrow" style={{ marginBottom: 8 }}>PLAYER LADDERS · LAST 10 GAMES</div>
          {playerLadders.length === 0 ? <div className="empty-state">No individual points or 3PT ladders were matched to this game in the current market cache.</div> : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
            {playerLadders.map((ladder) => {
              const log = gamelogs[ladder.key];
              const lineIndex = sliderValues[ladder.key] ?? Math.max(0, ladder.markets.length - 1);
              const chosenLine = ladder.markets[lineIndex];
              const metric = ladder.type === 'points' ? 'points' : 'threes';
              return <div key={ladder.key} style={{ minWidth: 0, padding: 10, border: '1px solid var(--border, #333)', borderRadius: 9 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <b>{ladder.player}</b><span className="status-pill">{ladder.type === 'points' ? 'PTS' : '3PT'}</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '38px minmax(0,1fr)', gap: 10, marginTop: 8 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 }}>
                    <input aria-label={ladder.player + ' market line'} type="range" min="0" max={Math.max(0, ladder.markets.length - 1)} step="1" value={lineIndex} onChange={(event) => setSliderValues((old) => ({ ...old, [ladder.key]: Number(event.target.value) }))} style={{ writingMode: 'vertical-lr', direction: 'rtl', height: 138, width: 26 }} />
                    <b>{chosenLine?.line ?? '—'}</b>
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <small style={{ display: 'block', marginBottom: 5, opacity: .75 }}>LAST 10 · VS OPPONENT</small>
                    {gamelogLoading[ladder.key] && <small>Loading ESPN game log…</small>}
                    {log?.error && <small className="negative">{log.error}</small>}
                    {log?.rows?.length > 0 && <div style={{ maxHeight: 190, overflowY: 'auto' }}>
                      {log.rows.map((row, index) => <div key={row.date + row.opponent + index} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 6, padding: '4px 0', borderBottom: '1px solid var(--border, #333)', fontSize: 11 }}>
                        <span>{row.opponent || (row.date ? new Date(row.date).toLocaleDateString() : 'Opponent unavailable')}</span>
                        <b>{row[metric] ?? '—'}</b>
                      </div>)}
                    </div>}
                    {!gamelogLoading[ladder.key] && !log?.rows?.length && !log?.error && <small>Waiting for player log…</small>}
                  </div>
                </div>
                <small style={{ display: 'block', opacity: .7, marginTop: 5 }}>{ladder.markets.length} market lines · selected {chosenLine?.line ?? '—'}</small>
              </div>;
            })}
          </div>}
        </div>}
      </div>
    </section>
  );
}
