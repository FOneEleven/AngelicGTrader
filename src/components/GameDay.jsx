import React, { useEffect, useMemo, useState } from 'react';
import { Trophy, RefreshCw, Users, CalendarDays } from 'lucide-react';
import SeasonPieceEntry from './SeasonPieceEntry';
import { listSeasonProfiles, readSeasonTrades, updateSeasonProfile, advanceSeasonWeek, confirmedWalletReturns, readInactivePieces, removeInactivePiece, readPlayBox, writePlayBox, archiveInactivePiece } from '../lib/dataModel';
import { readCache as readMarketCache } from '../lib/marketCache';

const FILTERS = [{ id: 'active', label: 'Active' }, { id: 'all', label: 'All' }, { id: 'winners', label: 'Highest winners' }];
const isLoss = (trade) => /^(lost|loss|settled_loss|settled-loss)$/i.test(String(trade.outcome || trade.status || '')) || Number(trade.earnings ?? trade.profit ?? 0) < 0;
const isDashboardExcludedStaleMatch = (trade) => {
  // One-time recovery for the known 7505 Las Vegas–Cleveland contract:
  // Dashboard intentionally omits events whose scheduled start has passed.
  // Game Day uses that same schedule rule as a sanity check so this stale
  // pending marker cannot keep the piece locked after its event leaves Upcoming.
  const ticker = String(trade.ticker || '');
  const eventTime = Date.parse(trade.gameTime || trade.occurrenceTime || trade.eventTime || '');
  return ticker === 'KXNFLTEAMTOTAL-26NOV29LVCLE-LV11' &&
    Number(trade.seasonPieceNonce || trade.nonce || 7505) === 7505 &&
    Number.isFinite(eventTime) && eventTime < Date.now();
};
const isPendingCommittedTrade = (trade) => {
  if (isDashboardExcludedStaleMatch(trade)) return false;
  const status = String(trade.status || '').toLowerCase();
  const resolution = String(trade.resolutionStatus || '').toLowerCase();
  const scoreboardStatus = String(
    trade.scoreboardStatus || trade.scoreboard?.status ||
    trade.resolutionDetails?.scoreboard?.status ||
    trade.finalInterrogation?.scoreboard?.status || ''
  ).trim().toUpperCase().replace(/[ -]+/g, '_');
  const scoreboardFinal = /(^|_)(FINAL|COMPLETED|FULL_TIME|GAME_OVER|STATUS_FINAL)(_|$)/.test(scoreboardStatus);
  const committed = trade.source === 'play-box' || Boolean(trade.orderGroupId) || String(trade.id || '').startsWith('playbox-trade-');
  return committed && !scoreboardFinal &&
    !['unfilled', 'cancelled', 'canceled', 'won', 'lost', 'closed', 'settled'].includes(status) &&
    !['resolved', 'not-applicable'].includes(resolution) &&
    !/^(won|lost)$/i.test(String(trade.outcome || ''));
};

function formatLocalEventTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

function estimatedCashOutDiff(trade) {
  const stake = Number(trade.stake ?? trade.allocation ?? 0);
  const entryPayout = Number(trade.payoutMultiple);
  const currentPayout = Number(trade.buyoutPayoutMultiple);
  if (!(stake > 0) || !(entryPayout > 0) || !(currentPayout > 0)) return null;
  // A shorter current payout multiple means the selected side has become
  // more valuable; estimate the current position value relative to entry.
  return stake * (entryPayout / currentPayout - 1);
}

function money(value) {
  const sign = value < 0 ? '-USD ' : '+USD ';
  return sign + Math.abs(value).toFixed(2);
}

function formatScheduleTimes(record) {
  const eventTime = record?.occurrenceTime || record?.gameTime || record?.eventTime;
  const closeTime = record?.closeTime || record?.expectedExpiration;
  return [
    eventTime ? 'EVENT · ' + formatLocalEventTime(eventTime) : '',
    closeTime ? 'CLOSE · ' + formatLocalEventTime(closeTime) : '',
  ].filter(Boolean);
}
function EarningsGraph({ pieces }) {
  const width = Math.max(560, pieces.length * 150 + 100), height = 300;
  const left = 66, right = 24, top = 22, bottom = 72;
  const plotW = width - left - right, plotH = height - top - bottom;
  const minValue = Math.min(0, ...pieces.map((p) => p.earnings));
  const maxValue = Math.max(10, ...pieces.map((p) => p.earnings));
  const range = Math.max(1, maxValue - minValue);
  const ticks = [0, .25, .5, .75, 1].map((n) => minValue + range * n);
  const slot = pieces.length ? plotW / pieces.length : plotW;
  const barW = Math.min(64, slot * .48);
  const yFor = (value) => top + plotH - ((value - minValue) / range) * plotH;
  const zeroY = yFor(0);
  return <div className="game-day-chart-scroll">
    <svg className="game-day-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Season piece earnings graph">
      {ticks.map((tick, i) => {
        const y = yFor(tick);
        return <g key={i}><line x1={left} x2={width-right} y1={y} y2={y} stroke="#29313d" strokeDasharray="3 5"/><text x={left-12} y={y+4} textAnchor="end" fill="#8992a1" fontSize="10">{'$' + tick.toFixed(0)}</text></g>;
      })}
      <line x1={left} x2={left} y1={top} y2={top+plotH} stroke="#505968"/>
      <line x1={left} x2={width-right} y1={zeroY} y2={zeroY} stroke="#687385"/>
      {pieces.map((piece, i) => {
        const x = left + slot * i + (slot - barW) / 2;
        const valueY = yFor(piece.earnings);
        const barY = Math.min(zeroY, valueY);
        const barH = Math.max(2, Math.abs(zeroY - valueY));
        return <g key={piece.id}>
          <rect x={x} y={barY} width={barW} height={barH} rx="5" fill={piece.baseColor || '#c69d4e'} opacity=".88"/>
          <text x={x+barW/2} y={piece.earnings >= 0 ? Math.max(top+12,barY-8) : Math.min(top+plotH-3,barY+barH+13)} textAnchor="middle" fill="#e6d5a9" fontSize="10">{'$' + piece.earnings.toFixed(2)}</text>
          <text x={x+barW/2} y={top+plotH+19} textAnchor="middle" fill="#cbd0d9" fontSize="10">{piece.pieceType}</text>
          <text x={x+barW/2} y={top+plotH+34} textAnchor="middle" fill="#788394" fontSize="9">{piece.name.length > 18 ? piece.name.slice(0,16)+'…' : piece.name}</text>
        </g>;
      })}
      {!pieces.length && <text x={left+plotW/2} y={top+plotH/2} textAnchor="middle" fill="#8992a1" fontSize="12">No pieces in this view</text>}
      <text x="15" y="15" fill="#8992a1" fontSize="9">EARNINGS ($)</text>
      <text x={left+plotW/2} y={height-10} textAnchor="middle" fill="#8992a1" fontSize="9">SEASON PIECE</text>
    </svg>
  </div>;
}

export default function GameDay({ dataFolder, refreshKey, onActivity, onStartWeek, onNavigate }) {
  const root = dataFolder?.handle;
  const [profiles, setProfiles] = useState([]);
  const [tradesByPiece, setTradesByPiece] = useState({});
  const [filter, setFilter] = useState('active');
  const [hiddenIds, setHiddenIds] = useState([]);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [inactivePieces, setInactivePieces] = useState([]);

  async function load() {
    if (!root) return;
    setError('');
    try {
      let nextProfiles = await listSeasonProfiles(root);
      setInactivePieces(await readInactivePieces(root));
      const { markets: cachedMarkets } = await readMarketCache(root);
      const marketByTicker = new Map(cachedMarkets.map((market) => [market.ticker, market]));
      const enrichTimes = (record) => {
        const market = marketByTicker.get(record?.ticker);
        if (!market) return record;
        return {
          ...record,
          occurrenceTime: record.occurrenceTime || market.occurrenceTime || '',
          gameTime: record.gameTime || market.occurrenceTime || '',
          closeTime: record.closeTime || market.closeTime || '',
          expectedExpiration: record.expectedExpiration || market.expectedExpiration || '',
        };
      };
      nextProfiles = nextProfiles.map((profile) => ({
        ...profile,
        selectedLines: (profile.selectedLines || []).map(enrichTimes),
      }));
      const entries = await Promise.all(nextProfiles.map(async (profile) => [profile.id, (await readSeasonTrades(root, profile)).map(enrichTimes)]));
      const map = Object.fromEntries(entries);
      const firstWeekProfiles = new Set();
      for (let profile of [...nextProfiles]) {
        const profileTrades = map[profile.id] || [];
        let selectedLine = profile.selectedLines?.[0];
        const pendingTrade = profileTrades.find(isPendingCommittedTrade) || null;
        const currentWeek = profile.nextScheduledWeek || pendingTrade?.week || 'week1';
        const committedTrade = (selectedLine?.ticker
          ? profileTrades.find((trade) =>
              trade.ticker === selectedLine.ticker &&
              trade.week === currentWeek &&
              isPendingCommittedTrade(trade)
            )
          : null) || pendingTrade;
        // A committed match makes the piece unavailable for another selection,
        // but it does not retire the piece. Rebuild the selected line from its
        // authoritative trade row if an earlier load cleared the profile metadata.
        if (committedTrade && (
          profile.status === 'inactive' ||
          !selectedLine?.ticker ||
          selectedLine.playBoxStatus !== 'committed' ||
          selectedLine.placedTradeId !== committedTrade.id ||
          String(profile.selectionResolution?.status || '').toLowerCase() !== 'committed'
        )) {
          const repairedLine = {
            ...(selectedLine || {}),
            ticker: committedTrade.ticker,
            event: committedTrade.event || committedTrade.matchup || selectedLine?.event || '',
            team: committedTrade.team || selectedLine?.team || '',
            opponent: committedTrade.opponent || selectedLine?.opponent || '',
            league: committedTrade.league || selectedLine?.league || '',
            line: committedTrade.line ?? selectedLine?.line ?? null,
            side: committedTrade.side || selectedLine?.side || '',
            gameTime: committedTrade.gameTime || selectedLine?.gameTime || null,
            occurrenceTime: committedTrade.occurrenceTime || selectedLine?.occurrenceTime || null,
            closeTime: committedTrade.closeTime || selectedLine?.closeTime || null,
            expectedExpiration: committedTrade.expectedExpiration || selectedLine?.expectedExpiration || null,
            week: committedTrade.week || currentWeek,
            sourceRecordId: committedTrade.sourceRecordId || selectedLine?.sourceRecordId || null,
            placedTradeId: committedTrade.id,
            playBoxStatus: 'committed',
          };
          const repaired = await updateSeasonProfile(root, profile.id, {
            status: 'active',
            activePlayer: false,
            nextScheduledWeek: committedTrade.week || currentWeek,
            selectedLines: [repairedLine],
            selectionResolution: {
              ...(profile.selectionResolution || {}),
              status: 'committed',
              phase: 'committed-trade-reconciled',
              resolvedAt: committedTrade.timestamp || new Date().toISOString(),
              week: committedTrade.week || currentWeek,
              selectedGames: 1,
              message: 'Committed match restored from its season trade record; awaiting settlement.',
            },
          });
          await removeInactivePiece(root, profile.id);
          nextProfiles = nextProfiles.map((item) => item.id === repaired.id ? repaired : item);
          profile = repaired;
          selectedLine = repairedLine;
        }
        const hasResolvedWin = profileTrades.some((trade) => trade.outcome === 'won' || (trade.resolutionStatus === 'resolved' && trade.walletReturnConfirmed === true));
        if (!pendingTrade && profile.activePlayer !== false && profileTrades.some(isLoss)) {
          const updated = await updateSeasonProfile(root, profile.id, {
            activePlayer: false, status: 'inactive', selectedLines: [],
            currentWorth: confirmedWalletReturns(profileTrades),
            inactiveSince: profile.inactiveSince || new Date().toISOString(),
            inactiveReason: profile.inactiveReason || 'A previously recorded match was a loss.',
          });
          await archiveInactivePiece(root, updated, profileTrades, updated.inactiveReason);
          setInactivePieces(await readInactivePieces(root));
          nextProfiles = nextProfiles.map((p) => p.id === updated.id ? updated : p);
        } else if (!pendingTrade && !committedTrade && !hasResolvedWin && profile.nextScheduledWeek !== 'week1' && profile.status !== 'reserve') {
          const selectedLines = (profile.selectedLines || []).map((line) => ({ ...line, week: 'week1' }));
          const reset = await updateSeasonProfile(root, profile.id, {
            nextScheduledWeek: 'week1',
            selectedLines,
            selectionResolution: { ...(profile.selectionResolution || {}), week: 'week1' },
          });
          nextProfiles = nextProfiles.map((p) => p.id === reset.id ? reset : p);
          firstWeekProfiles.add(profile.id);
        }
      }
      if (firstWeekProfiles.size) {
        const queue = await readPlayBox(root);
        const normalizedQueue = queue.map((item) => firstWeekProfiles.has(item.profileId) ? { ...item, week: 'week1' } : item);
        if (normalizedQueue.some((item, index) => item !== queue[index])) await writePlayBox(root, normalizedQueue);
      }
      // Only explicitly inactive/split pieces belong in the retired archive.
      // activePlayer=false is also used to lock a piece while its committed match
      // is pending, so it must never be treated as a retirement signal.
      for (const profile of nextProfiles.filter((item) => ['inactive', 'split'].includes(String(item.status || '').toLowerCase()))) {
        const profileTrades = map[profile.id] || [];
        const earnedWorth = confirmedWalletReturns(profileTrades);
        const corrected = await updateSeasonProfile(root, profile.id, {
          currentWorth: earnedWorth,
          status: profile.status,
        });
        if (profile.status === 'inactive') {
          await archiveInactivePiece(root, corrected, profileTrades, corrected.inactiveReason || 'Retired after a losing result.');
        }
      }
      setInactivePieces(await readInactivePieces(root));
      setProfiles(nextProfiles);
      setTradesByPiece(map);
    } catch (e) { setError(e.message || 'Could not load Game Day data'); }
  }

  useEffect(() => { load(); }, [root, refreshKey]);
  useEffect(() => {
    if (!root) return undefined;
    let cancelled = false;
    let running = false;
    const refreshMonitoredTrades = async () => {
      if (cancelled || running) return;
      running = true;
      try {
        const latestProfiles = await listSeasonProfiles(root);
        const entries = await Promise.all(latestProfiles.map(async (profile) => [
          profile.id,
          await readSeasonTrades(root, profile),
        ]));
        if (!cancelled) setTradesByPiece(Object.fromEntries(entries));
      } catch (error) {
        console.warn('Game Day cash-out monitor refresh failed:', error);
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(refreshMonitoredTrades, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [root]);


  const activePieces = useMemo(() => profiles.filter((profile) => String(profile.status || 'active').toLowerCase() === 'active').map((profile) => {
    const trades = tradesByPiece[profile.id] || [];
    const walletReturned = confirmedWalletReturns(trades);
    const currentWorth = walletReturned;
    return { ...profile, pendingCommitment: profile.activePlayer === false && profile.selectedLines?.some((line) => line?.ticker && line.playBoxStatus === 'committed'), trades, earnings: currentWorth, walletReturned, currentWorth };
  }), [profiles, tradesByPiece]);

  const reservedPieces = useMemo(() => profiles.filter((profile) => profile.status === 'reserve').map((profile) => {
    const trades = tradesByPiece[profile.id] || [];
    const walletReturned = confirmedWalletReturns(trades);
    return { ...profile, activePlayer: false, trades, earnings: walletReturned, walletReturned, currentWorth: walletReturned };
  }), [profiles, tradesByPiece]);

  const retiredPieces = useMemo(() => inactivePieces.filter((piece) => !profiles.some((profile) => profile.id === piece.id && ['active', 'reserve'].includes(String(profile.status || '').toLowerCase()))).map((piece) => {
    const trades = tradesByPiece[piece.id] || [];
    const earned = confirmedWalletReturns(trades);
    return { ...piece, activePlayer: false, status: 'inactive', currentWorth: earned, earnings: earned, trades };
  }), [inactivePieces, tradesByPiece]);

  const allPieces = useMemo(() => [...activePieces, ...reservedPieces, ...retiredPieces], [activePieces, reservedPieces, retiredPieces]);
  const visiblePieces = useMemo(() => {
    let rows = allPieces.filter((p) => !hiddenIds.includes(p.id));
    if (filter === 'active') rows = rows.filter((p) => ['active'].includes(String(p.status || 'active').toLowerCase()));
    if (filter === 'winners') rows = rows.filter((p) => p.earnings > 0).sort((a,b) => b.earnings - a.earnings).slice(0,5);
    return rows;
  }, [allPieces, filter, hiddenIds]);

  async function updatePiece(profile, patch) {
    setBusyId(profile.id);
    try {
      const updated = await updateSeasonProfile(root, profile.id, patch);
      setProfiles((old) => old.map((p) => p.id === updated.id ? updated : p));
      onActivity?.('SEASON_UPDATE', updated.name + ' updated');
    } catch (e) { setError(e.message || 'Could not update season piece'); }
    finally { setBusyId(''); }
  }

  async function startNextWeek(profile) {
    setBusyId(profile.id);
    try {
      if (onStartWeek) {
        await onStartWeek(profile);
        await load();
      } else {
        const updated = await advanceSeasonWeek(root, profile);
        setProfiles((old) => old.map((p) => p.id === updated.id ? updated : p));
        onActivity?.('WEEK_START', updated.name + ' scheduled for ' + updated.nextScheduledWeek);
      }
    } catch (e) { setError(e.message || 'Could not start next week'); }
    finally { setBusyId(''); }
  }

  if (!root) return <div className="page-shell"><div className="page-heading"><div><div className="eyebrow">WORKSPACE</div><h1>Game Day</h1><p>Season piece earnings and weekly schedules.</p></div></div><div className="empty-state panel"><Trophy size={24}/><b>Connect a data folder</b><span>Game Day reads season pieces and their recorded matches from local storage.</span></div></div>;

  return <div className="page-shell game-day">
    <div className="page-heading"><div><div className="eyebrow">WORKSPACE</div><h1>Game Day</h1><p>Compare earnings, active pieces, and their next scheduled week.</p></div><button className="secondary-btn" onClick={load}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div className="notice error-notice"><b>{error}</b></div>}
    <section className="panel game-day-pieces">
      <div className="panel-heading"><div><h2>Season pieces</h2><p>Active and retired pieces with their current earnings and controls</p></div><div className="game-day-filters">{FILTERS.map((item) => <button key={item.id} className={`seg-btn ${filter === item.id ? 'active' : ''}`} onClick={() => setFilter(item.id)}>{item.label}</button>)}</div></div>
      <div className="game-day-piece-carousel" aria-label="Season pieces carousel">
        {visiblePieces.map((piece) => <SeasonPieceEntry
          key={piece.id}
          profile={piece}
          earnings={piece.currentWorth}
          compact
          busy={busyId === piece.id}
          onUpdate={updatePiece}
          onStartWeek={startNextWeek}
          onNavigate={onNavigate}
          onHide={(item) => setHiddenIds((old) => [...new Set([...old, item.id])])}
        />)}
      </div>
      <div className="game-day-chart-foot"><span>{visiblePieces.length} pieces shown</span><button className="text-btn" onClick={() => { setHiddenIds([]); setFilter('all'); }}>Show all pieces</button></div>
    </section>
    <section className="panel game-day-schedule">
      <div className="panel-heading"><div><h2>Next scheduled week</h2><p>Only committed, unsettled plays linked to their season piece appear here.</p></div><CalendarDays size={18}/></div>
      {visiblePieces.filter((p) => String(p.status || 'active').toLowerCase() === 'active').map((piece) => {
        // Game Day's upcoming schedule is for actual committed exposure only.
        // Uncommitted selections and ordinary open market/prediction records must
        // never appear as scheduled plays for a season piece.
        const matches = piece.trades.filter((trade) => trade.week === (piece.nextScheduledWeek || 'week1') && isPendingCommittedTrade(trade));
        return <div className="game-day-schedule-piece" key={piece.id}><div><b>{piece.name}</b><small>{piece.nextScheduledWeek || 'week1'}</small></div>{matches.length ? matches.map((trade) => <div className="game-day-match" key={trade.id}><b>{trade.matchup}</b><span>{[trade.market, trade.side, trade.status, trade.buyoutArrow ? 'BUYOUT ' + trade.buyoutArrow : '', trade.buyoutSignal ? '! ' + String(trade.buyoutSignal).toUpperCase() + ' · ' + (trade.slowPaceExplanation || 'Pacing review pending') : '', ...formatScheduleTimes(trade)].filter(Boolean).join(' · ')}</span>{estimatedCashOutDiff(trade) != null && <strong className={estimatedCashOutDiff(trade) >= 0 ? 'game-day-cashout-positive' : 'game-day-cashout-negative'}>EST. CASH-OUT DIFF · {money(estimatedCashOutDiff(trade))}</strong>}{Number(trade.buyoutPayoutMultiple) > 0 && <small className="game-day-current-payout">CURRENT LINE · {Number(trade.buyoutPayoutMultiple).toFixed(2)}x</small>}</div>) : <span className="game-day-no-matches">No committed plays assigned to this piece for this week yet.</span>}</div>;
      })}
      {!visiblePieces.some((p) => String(p.status || 'active').toLowerCase() === 'active') && <div className="empty-state"><Users size={22}/><b>No active pieces in this view</b></div>}
    </section>
    <section className="panel game-day-earnings">
      <div className="panel-heading"><div><h2>Earnings</h2><p>Current worth for each season piece, including settled payouts</p></div></div>
      <EarningsGraph pieces={visiblePieces}/>
    </section>
    <div className="game-day-note">Current worth reflects earned returns only. The one-minute monitor checks committed matches while the app is open. Retired pieces remain in the Game Day carousel with their match history.</div>
  </div>;
}
 : '+
  const eventTime = record?.occurrenceTime || record?.gameTime || record?.eventTime;
  const closeTime = record?.closeTime || record?.expectedExpiration;
  return [
    eventTime ? 'EVENT · ' + formatLocalEventTime(eventTime) : '',
    closeTime ? 'CLOSE · ' + formatLocalEventTime(closeTime) : '',
  ].filter(Boolean);
}

function EarningsGraph({ pieces }) {
  const width = Math.max(560, pieces.length * 150 + 100), height = 300;
  const left = 66, right = 24, top = 22, bottom = 72;
  const plotW = width - left - right, plotH = height - top - bottom;
  const minValue = Math.min(0, ...pieces.map((p) => p.earnings));
  const maxValue = Math.max(10, ...pieces.map((p) => p.earnings));
  const range = Math.max(1, maxValue - minValue);
  const ticks = [0, .25, .5, .75, 1].map((n) => minValue + range * n);
  const slot = pieces.length ? plotW / pieces.length : plotW;
  const barW = Math.min(64, slot * .48);
  const yFor = (value) => top + plotH - ((value - minValue) / range) * plotH;
  const zeroY = yFor(0);
  return <div className="game-day-chart-scroll">
    <svg className="game-day-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Season piece earnings graph">
      {ticks.map((tick, i) => {
        const y = yFor(tick);
        return <g key={i}><line x1={left} x2={width-right} y1={y} y2={y} stroke="#29313d" strokeDasharray="3 5"/><text x={left-12} y={y+4} textAnchor="end" fill="#8992a1" fontSize="10">{'$' + tick.toFixed(0)}</text></g>;
      })}
      <line x1={left} x2={left} y1={top} y2={top+plotH} stroke="#505968"/>
      <line x1={left} x2={width-right} y1={zeroY} y2={zeroY} stroke="#687385"/>
      {pieces.map((piece, i) => {
        const x = left + slot * i + (slot - barW) / 2;
        const valueY = yFor(piece.earnings);
        const barY = Math.min(zeroY, valueY);
        const barH = Math.max(2, Math.abs(zeroY - valueY));
        return <g key={piece.id}>
          <rect x={x} y={barY} width={barW} height={barH} rx="5" fill={piece.baseColor || '#c69d4e'} opacity=".88"/>
          <text x={x+barW/2} y={piece.earnings >= 0 ? Math.max(top+12,barY-8) : Math.min(top+plotH-3,barY+barH+13)} textAnchor="middle" fill="#e6d5a9" fontSize="10">{'$' + piece.earnings.toFixed(2)}</text>
          <text x={x+barW/2} y={top+plotH+19} textAnchor="middle" fill="#cbd0d9" fontSize="10">{piece.pieceType}</text>
          <text x={x+barW/2} y={top+plotH+34} textAnchor="middle" fill="#788394" fontSize="9">{piece.name.length > 18 ? piece.name.slice(0,16)+'…' : piece.name}</text>
        </g>;
      })}
      {!pieces.length && <text x={left+plotW/2} y={top+plotH/2} textAnchor="middle" fill="#8992a1" fontSize="12">No pieces in this view</text>}
      <text x="15" y="15" fill="#8992a1" fontSize="9">EARNINGS ($)</text>
      <text x={left+plotW/2} y={height-10} textAnchor="middle" fill="#8992a1" fontSize="9">SEASON PIECE</text>
    </svg>
  </div>;
}

export default function GameDay({ dataFolder, refreshKey, onActivity, onStartWeek, onNavigate }) {
  const root = dataFolder?.handle;
  const [profiles, setProfiles] = useState([]);
  const [tradesByPiece, setTradesByPiece] = useState({});
  const [filter, setFilter] = useState('active');
  const [hiddenIds, setHiddenIds] = useState([]);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [inactivePieces, setInactivePieces] = useState([]);

  async function load() {
    if (!root) return;
    setError('');
    try {
      let nextProfiles = await listSeasonProfiles(root);
      setInactivePieces(await readInactivePieces(root));
      const { markets: cachedMarkets } = await readMarketCache(root);
      const marketByTicker = new Map(cachedMarkets.map((market) => [market.ticker, market]));
      const enrichTimes = (record) => {
        const market = marketByTicker.get(record?.ticker);
        if (!market) return record;
        return {
          ...record,
          occurrenceTime: record.occurrenceTime || market.occurrenceTime || '',
          gameTime: record.gameTime || market.occurrenceTime || '',
          closeTime: record.closeTime || market.closeTime || '',
          expectedExpiration: record.expectedExpiration || market.expectedExpiration || '',
        };
      };
      nextProfiles = nextProfiles.map((profile) => ({
        ...profile,
        selectedLines: (profile.selectedLines || []).map(enrichTimes),
      }));
      const entries = await Promise.all(nextProfiles.map(async (profile) => [profile.id, (await readSeasonTrades(root, profile)).map(enrichTimes)]));
      const map = Object.fromEntries(entries);
      const firstWeekProfiles = new Set();
      for (let profile of [...nextProfiles]) {
        const profileTrades = map[profile.id] || [];
        let selectedLine = profile.selectedLines?.[0];
        const pendingTrade = profileTrades.find(isPendingCommittedTrade) || null;
        const currentWeek = profile.nextScheduledWeek || pendingTrade?.week || 'week1';
        const committedTrade = (selectedLine?.ticker
          ? profileTrades.find((trade) =>
              trade.ticker === selectedLine.ticker &&
              trade.week === currentWeek &&
              isPendingCommittedTrade(trade)
            )
          : null) || pendingTrade;
        // A committed match makes the piece unavailable for another selection,
        // but it does not retire the piece. Rebuild the selected line from its
        // authoritative trade row if an earlier load cleared the profile metadata.
        if (committedTrade && (
          profile.status === 'inactive' ||
          !selectedLine?.ticker ||
          selectedLine.playBoxStatus !== 'committed' ||
          selectedLine.placedTradeId !== committedTrade.id ||
          String(profile.selectionResolution?.status || '').toLowerCase() !== 'committed'
        )) {
          const repairedLine = {
            ...(selectedLine || {}),
            ticker: committedTrade.ticker,
            event: committedTrade.event || committedTrade.matchup || selectedLine?.event || '',
            team: committedTrade.team || selectedLine?.team || '',
            opponent: committedTrade.opponent || selectedLine?.opponent || '',
            league: committedTrade.league || selectedLine?.league || '',
            line: committedTrade.line ?? selectedLine?.line ?? null,
            side: committedTrade.side || selectedLine?.side || '',
            gameTime: committedTrade.gameTime || selectedLine?.gameTime || null,
            occurrenceTime: committedTrade.occurrenceTime || selectedLine?.occurrenceTime || null,
            closeTime: committedTrade.closeTime || selectedLine?.closeTime || null,
            expectedExpiration: committedTrade.expectedExpiration || selectedLine?.expectedExpiration || null,
            week: committedTrade.week || currentWeek,
            sourceRecordId: committedTrade.sourceRecordId || selectedLine?.sourceRecordId || null,
            placedTradeId: committedTrade.id,
            playBoxStatus: 'committed',
          };
          const repaired = await updateSeasonProfile(root, profile.id, {
            status: 'active',
            activePlayer: false,
            nextScheduledWeek: committedTrade.week || currentWeek,
            selectedLines: [repairedLine],
            selectionResolution: {
              ...(profile.selectionResolution || {}),
              status: 'committed',
              phase: 'committed-trade-reconciled',
              resolvedAt: committedTrade.timestamp || new Date().toISOString(),
              week: committedTrade.week || currentWeek,
              selectedGames: 1,
              message: 'Committed match restored from its season trade record; awaiting settlement.',
            },
          });
          await removeInactivePiece(root, profile.id);
          nextProfiles = nextProfiles.map((item) => item.id === repaired.id ? repaired : item);
          profile = repaired;
          selectedLine = repairedLine;
        }
        const hasResolvedWin = profileTrades.some((trade) => trade.outcome === 'won' || (trade.resolutionStatus === 'resolved' && trade.walletReturnConfirmed === true));
        if (!pendingTrade && profile.activePlayer !== false && profileTrades.some(isLoss)) {
          const updated = await updateSeasonProfile(root, profile.id, {
            activePlayer: false, status: 'inactive', selectedLines: [],
            currentWorth: confirmedWalletReturns(profileTrades),
            inactiveSince: profile.inactiveSince || new Date().toISOString(),
            inactiveReason: profile.inactiveReason || 'A previously recorded match was a loss.',
          });
          await archiveInactivePiece(root, updated, profileTrades, updated.inactiveReason);
          setInactivePieces(await readInactivePieces(root));
          nextProfiles = nextProfiles.map((p) => p.id === updated.id ? updated : p);
        } else if (!pendingTrade && !committedTrade && !hasResolvedWin && profile.nextScheduledWeek !== 'week1' && profile.status !== 'reserve') {
          const selectedLines = (profile.selectedLines || []).map((line) => ({ ...line, week: 'week1' }));
          const reset = await updateSeasonProfile(root, profile.id, {
            nextScheduledWeek: 'week1',
            selectedLines,
            selectionResolution: { ...(profile.selectionResolution || {}), week: 'week1' },
          });
          nextProfiles = nextProfiles.map((p) => p.id === reset.id ? reset : p);
          firstWeekProfiles.add(profile.id);
        }
      }
      if (firstWeekProfiles.size) {
        const queue = await readPlayBox(root);
        const normalizedQueue = queue.map((item) => firstWeekProfiles.has(item.profileId) ? { ...item, week: 'week1' } : item);
        if (normalizedQueue.some((item, index) => item !== queue[index])) await writePlayBox(root, normalizedQueue);
      }
      // Only explicitly inactive/split pieces belong in the retired archive.
      // activePlayer=false is also used to lock a piece while its committed match
      // is pending, so it must never be treated as a retirement signal.
      for (const profile of nextProfiles.filter((item) => ['inactive', 'split'].includes(String(item.status || '').toLowerCase()))) {
        const profileTrades = map[profile.id] || [];
        const earnedWorth = confirmedWalletReturns(profileTrades);
        const corrected = await updateSeasonProfile(root, profile.id, {
          currentWorth: earnedWorth,
          status: profile.status,
        });
        if (profile.status === 'inactive') {
          await archiveInactivePiece(root, corrected, profileTrades, corrected.inactiveReason || 'Retired after a losing result.');
        }
      }
      setInactivePieces(await readInactivePieces(root));
      setProfiles(nextProfiles);
      setTradesByPiece(map);
    } catch (e) { setError(e.message || 'Could not load Game Day data'); }
  }

  useEffect(() => { load(); }, [root, refreshKey]);

  const activePieces = useMemo(() => profiles.filter((profile) => String(profile.status || 'active').toLowerCase() === 'active').map((profile) => {
    const trades = tradesByPiece[profile.id] || [];
    const walletReturned = confirmedWalletReturns(trades);
    const currentWorth = walletReturned;
    return { ...profile, pendingCommitment: profile.activePlayer === false && profile.selectedLines?.some((line) => line?.ticker && line.playBoxStatus === 'committed'), trades, earnings: currentWorth, walletReturned, currentWorth };
  }), [profiles, tradesByPiece]);

  const reservedPieces = useMemo(() => profiles.filter((profile) => profile.status === 'reserve').map((profile) => {
    const trades = tradesByPiece[profile.id] || [];
    const walletReturned = confirmedWalletReturns(trades);
    return { ...profile, activePlayer: false, trades, earnings: walletReturned, walletReturned, currentWorth: walletReturned };
  }), [profiles, tradesByPiece]);

  const retiredPieces = useMemo(() => inactivePieces.filter((piece) => !profiles.some((profile) => profile.id === piece.id && ['active', 'reserve'].includes(String(profile.status || '').toLowerCase()))).map((piece) => {
    const trades = tradesByPiece[piece.id] || [];
    const earned = confirmedWalletReturns(trades);
    return { ...piece, activePlayer: false, status: 'inactive', currentWorth: earned, earnings: earned, trades };
  }), [inactivePieces, tradesByPiece]);

  const allPieces = useMemo(() => [...activePieces, ...reservedPieces, ...retiredPieces], [activePieces, reservedPieces, retiredPieces]);
  const visiblePieces = useMemo(() => {
    let rows = allPieces.filter((p) => !hiddenIds.includes(p.id));
    if (filter === 'active') rows = rows.filter((p) => ['active'].includes(String(p.status || 'active').toLowerCase()));
    if (filter === 'winners') rows = rows.filter((p) => p.earnings > 0).sort((a,b) => b.earnings - a.earnings).slice(0,5);
    return rows;
  }, [allPieces, filter, hiddenIds]);

  async function updatePiece(profile, patch) {
    setBusyId(profile.id);
    try {
      const updated = await updateSeasonProfile(root, profile.id, patch);
      setProfiles((old) => old.map((p) => p.id === updated.id ? updated : p));
      onActivity?.('SEASON_UPDATE', updated.name + ' updated');
    } catch (e) { setError(e.message || 'Could not update season piece'); }
    finally { setBusyId(''); }
  }

  async function startNextWeek(profile) {
    setBusyId(profile.id);
    try {
      if (onStartWeek) {
        await onStartWeek(profile);
        await load();
      } else {
        const updated = await advanceSeasonWeek(root, profile);
        setProfiles((old) => old.map((p) => p.id === updated.id ? updated : p));
        onActivity?.('WEEK_START', updated.name + ' scheduled for ' + updated.nextScheduledWeek);
      }
    } catch (e) { setError(e.message || 'Could not start next week'); }
    finally { setBusyId(''); }
  }

  if (!root) return <div className="page-shell"><div className="page-heading"><div><div className="eyebrow">WORKSPACE</div><h1>Game Day</h1><p>Season piece earnings and weekly schedules.</p></div></div><div className="empty-state panel"><Trophy size={24}/><b>Connect a data folder</b><span>Game Day reads season pieces and their recorded matches from local storage.</span></div></div>;

  return <div className="page-shell game-day">
    <div className="page-heading"><div><div className="eyebrow">WORKSPACE</div><h1>Game Day</h1><p>Compare earnings, active pieces, and their next scheduled week.</p></div><button className="secondary-btn" onClick={load}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div className="notice error-notice"><b>{error}</b></div>}
    <section className="panel game-day-pieces">
      <div className="panel-heading"><div><h2>Season pieces</h2><p>Active and retired pieces with their current earnings and controls</p></div><div className="game-day-filters">{FILTERS.map((item) => <button key={item.id} className={`seg-btn ${filter === item.id ? 'active' : ''}`} onClick={() => setFilter(item.id)}>{item.label}</button>)}</div></div>
      <div className="game-day-piece-carousel" aria-label="Season pieces carousel">
        {visiblePieces.map((piece) => <SeasonPieceEntry
          key={piece.id}
          profile={piece}
          earnings={piece.currentWorth}
          compact
          busy={busyId === piece.id}
          onUpdate={updatePiece}
          onStartWeek={startNextWeek}
          onNavigate={onNavigate}
          onHide={(item) => setHiddenIds((old) => [...new Set([...old, item.id])])}
        />)}
      </div>
      <div className="game-day-chart-foot"><span>{visiblePieces.length} pieces shown</span><button className="text-btn" onClick={() => { setHiddenIds([]); setFilter('all'); }}>Show all pieces</button></div>
    </section>
    <section className="panel game-day-schedule">
      <div className="panel-heading"><div><h2>Next scheduled week</h2><p>Only committed, unsettled plays linked to their season piece appear here.</p></div><CalendarDays size={18}/></div>
      {visiblePieces.filter((p) => String(p.status || 'active').toLowerCase() === 'active').map((piece) => {
        // Game Day's upcoming schedule is for actual committed exposure only.
        // Uncommitted selections and ordinary open market/prediction records must
        // never appear as scheduled plays for a season piece.
        const matches = piece.trades.filter((trade) => trade.week === (piece.nextScheduledWeek || 'week1') && isPendingCommittedTrade(trade));
        return <div className="game-day-schedule-piece" key={piece.id}><div><b>{piece.name}</b><small>{piece.nextScheduledWeek || 'week1'}</small></div>{matches.length ? matches.map((trade) => <div className="game-day-match" key={trade.id}><b>{trade.matchup}</b><span>{[trade.market, trade.side, trade.status, trade.buyoutArrow ? 'BUYOUT ' + trade.buyoutArrow : '', trade.buyoutSignal ? '! ' + String(trade.buyoutSignal).toUpperCase() + ' · ' + (trade.slowPaceExplanation || 'Pacing review pending') : '', ...formatScheduleTimes(trade)].filter(Boolean).join(' · ')}</span></div>) : <span className="game-day-no-matches">No committed plays assigned to this piece for this week yet.</span>}</div>;
      })}
      {!visiblePieces.some((p) => String(p.status || 'active').toLowerCase() === 'active') && <div className="empty-state"><Users size={22}/><b>No active pieces in this view</b></div>}
    </section>
    <section className="panel game-day-earnings">
      <div className="panel-heading"><div><h2>Earnings</h2><p>Current worth for each season piece, including settled payouts</p></div></div>
      <EarningsGraph pieces={visiblePieces}/>
    </section>
    <div className="game-day-note">Current worth reflects earned returns only. The one-minute monitor checks committed matches while the app is open. Retired pieces remain in the Game Day carousel with their match history.</div>
  </div>;
}
) + Math.abs(value).toFixed(2);
}

function formatScheduleTimes(record) {
  const eventTime = record?.occurrenceTime || record?.gameTime || record?.eventTime;
  const closeTime = record?.closeTime || record?.expectedExpiration;
  return [
    eventTime ? 'EVENT · ' + formatLocalEventTime(eventTime) : '',
    closeTime ? 'CLOSE · ' + formatLocalEventTime(closeTime) : '',
  ].filter(Boolean);
}

function EarningsGraph({ pieces }) {
  const width = Math.max(560, pieces.length * 150 + 100), height = 300;
  const left = 66, right = 24, top = 22, bottom = 72;
  const plotW = width - left - right, plotH = height - top - bottom;
  const minValue = Math.min(0, ...pieces.map((p) => p.earnings));
  const maxValue = Math.max(10, ...pieces.map((p) => p.earnings));
  const range = Math.max(1, maxValue - minValue);
  const ticks = [0, .25, .5, .75, 1].map((n) => minValue + range * n);
  const slot = pieces.length ? plotW / pieces.length : plotW;
  const barW = Math.min(64, slot * .48);
  const yFor = (value) => top + plotH - ((value - minValue) / range) * plotH;
  const zeroY = yFor(0);
  return <div className="game-day-chart-scroll">
    <svg className="game-day-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Season piece earnings graph">
      {ticks.map((tick, i) => {
        const y = yFor(tick);
        return <g key={i}><line x1={left} x2={width-right} y1={y} y2={y} stroke="#29313d" strokeDasharray="3 5"/><text x={left-12} y={y+4} textAnchor="end" fill="#8992a1" fontSize="10">{'$' + tick.toFixed(0)}</text></g>;
      })}
      <line x1={left} x2={left} y1={top} y2={top+plotH} stroke="#505968"/>
      <line x1={left} x2={width-right} y1={zeroY} y2={zeroY} stroke="#687385"/>
      {pieces.map((piece, i) => {
        const x = left + slot * i + (slot - barW) / 2;
        const valueY = yFor(piece.earnings);
        const barY = Math.min(zeroY, valueY);
        const barH = Math.max(2, Math.abs(zeroY - valueY));
        return <g key={piece.id}>
          <rect x={x} y={barY} width={barW} height={barH} rx="5" fill={piece.baseColor || '#c69d4e'} opacity=".88"/>
          <text x={x+barW/2} y={piece.earnings >= 0 ? Math.max(top+12,barY-8) : Math.min(top+plotH-3,barY+barH+13)} textAnchor="middle" fill="#e6d5a9" fontSize="10">{'$' + piece.earnings.toFixed(2)}</text>
          <text x={x+barW/2} y={top+plotH+19} textAnchor="middle" fill="#cbd0d9" fontSize="10">{piece.pieceType}</text>
          <text x={x+barW/2} y={top+plotH+34} textAnchor="middle" fill="#788394" fontSize="9">{piece.name.length > 18 ? piece.name.slice(0,16)+'…' : piece.name}</text>
        </g>;
      })}
      {!pieces.length && <text x={left+plotW/2} y={top+plotH/2} textAnchor="middle" fill="#8992a1" fontSize="12">No pieces in this view</text>}
      <text x="15" y="15" fill="#8992a1" fontSize="9">EARNINGS ($)</text>
      <text x={left+plotW/2} y={height-10} textAnchor="middle" fill="#8992a1" fontSize="9">SEASON PIECE</text>
    </svg>
  </div>;
}

export default function GameDay({ dataFolder, refreshKey, onActivity, onStartWeek, onNavigate }) {
  const root = dataFolder?.handle;
  const [profiles, setProfiles] = useState([]);
  const [tradesByPiece, setTradesByPiece] = useState({});
  const [filter, setFilter] = useState('active');
  const [hiddenIds, setHiddenIds] = useState([]);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [inactivePieces, setInactivePieces] = useState([]);

  async function load() {
    if (!root) return;
    setError('');
    try {
      let nextProfiles = await listSeasonProfiles(root);
      setInactivePieces(await readInactivePieces(root));
      const { markets: cachedMarkets } = await readMarketCache(root);
      const marketByTicker = new Map(cachedMarkets.map((market) => [market.ticker, market]));
      const enrichTimes = (record) => {
        const market = marketByTicker.get(record?.ticker);
        if (!market) return record;
        return {
          ...record,
          occurrenceTime: record.occurrenceTime || market.occurrenceTime || '',
          gameTime: record.gameTime || market.occurrenceTime || '',
          closeTime: record.closeTime || market.closeTime || '',
          expectedExpiration: record.expectedExpiration || market.expectedExpiration || '',
        };
      };
      nextProfiles = nextProfiles.map((profile) => ({
        ...profile,
        selectedLines: (profile.selectedLines || []).map(enrichTimes),
      }));
      const entries = await Promise.all(nextProfiles.map(async (profile) => [profile.id, (await readSeasonTrades(root, profile)).map(enrichTimes)]));
      const map = Object.fromEntries(entries);
      const firstWeekProfiles = new Set();
      for (let profile of [...nextProfiles]) {
        const profileTrades = map[profile.id] || [];
        let selectedLine = profile.selectedLines?.[0];
        const pendingTrade = profileTrades.find(isPendingCommittedTrade) || null;
        const currentWeek = profile.nextScheduledWeek || pendingTrade?.week || 'week1';
        const committedTrade = (selectedLine?.ticker
          ? profileTrades.find((trade) =>
              trade.ticker === selectedLine.ticker &&
              trade.week === currentWeek &&
              isPendingCommittedTrade(trade)
            )
          : null) || pendingTrade;
        // A committed match makes the piece unavailable for another selection,
        // but it does not retire the piece. Rebuild the selected line from its
        // authoritative trade row if an earlier load cleared the profile metadata.
        if (committedTrade && (
          profile.status === 'inactive' ||
          !selectedLine?.ticker ||
          selectedLine.playBoxStatus !== 'committed' ||
          selectedLine.placedTradeId !== committedTrade.id ||
          String(profile.selectionResolution?.status || '').toLowerCase() !== 'committed'
        )) {
          const repairedLine = {
            ...(selectedLine || {}),
            ticker: committedTrade.ticker,
            event: committedTrade.event || committedTrade.matchup || selectedLine?.event || '',
            team: committedTrade.team || selectedLine?.team || '',
            opponent: committedTrade.opponent || selectedLine?.opponent || '',
            league: committedTrade.league || selectedLine?.league || '',
            line: committedTrade.line ?? selectedLine?.line ?? null,
            side: committedTrade.side || selectedLine?.side || '',
            gameTime: committedTrade.gameTime || selectedLine?.gameTime || null,
            occurrenceTime: committedTrade.occurrenceTime || selectedLine?.occurrenceTime || null,
            closeTime: committedTrade.closeTime || selectedLine?.closeTime || null,
            expectedExpiration: committedTrade.expectedExpiration || selectedLine?.expectedExpiration || null,
            week: committedTrade.week || currentWeek,
            sourceRecordId: committedTrade.sourceRecordId || selectedLine?.sourceRecordId || null,
            placedTradeId: committedTrade.id,
            playBoxStatus: 'committed',
          };
          const repaired = await updateSeasonProfile(root, profile.id, {
            status: 'active',
            activePlayer: false,
            nextScheduledWeek: committedTrade.week || currentWeek,
            selectedLines: [repairedLine],
            selectionResolution: {
              ...(profile.selectionResolution || {}),
              status: 'committed',
              phase: 'committed-trade-reconciled',
              resolvedAt: committedTrade.timestamp || new Date().toISOString(),
              week: committedTrade.week || currentWeek,
              selectedGames: 1,
              message: 'Committed match restored from its season trade record; awaiting settlement.',
            },
          });
          await removeInactivePiece(root, profile.id);
          nextProfiles = nextProfiles.map((item) => item.id === repaired.id ? repaired : item);
          profile = repaired;
          selectedLine = repairedLine;
        }
        const hasResolvedWin = profileTrades.some((trade) => trade.outcome === 'won' || (trade.resolutionStatus === 'resolved' && trade.walletReturnConfirmed === true));
        if (!pendingTrade && profile.activePlayer !== false && profileTrades.some(isLoss)) {
          const updated = await updateSeasonProfile(root, profile.id, {
            activePlayer: false, status: 'inactive', selectedLines: [],
            currentWorth: confirmedWalletReturns(profileTrades),
            inactiveSince: profile.inactiveSince || new Date().toISOString(),
            inactiveReason: profile.inactiveReason || 'A previously recorded match was a loss.',
          });
          await archiveInactivePiece(root, updated, profileTrades, updated.inactiveReason);
          setInactivePieces(await readInactivePieces(root));
          nextProfiles = nextProfiles.map((p) => p.id === updated.id ? updated : p);
        } else if (!pendingTrade && !committedTrade && !hasResolvedWin && profile.nextScheduledWeek !== 'week1' && profile.status !== 'reserve') {
          const selectedLines = (profile.selectedLines || []).map((line) => ({ ...line, week: 'week1' }));
          const reset = await updateSeasonProfile(root, profile.id, {
            nextScheduledWeek: 'week1',
            selectedLines,
            selectionResolution: { ...(profile.selectionResolution || {}), week: 'week1' },
          });
          nextProfiles = nextProfiles.map((p) => p.id === reset.id ? reset : p);
          firstWeekProfiles.add(profile.id);
        }
      }
      if (firstWeekProfiles.size) {
        const queue = await readPlayBox(root);
        const normalizedQueue = queue.map((item) => firstWeekProfiles.has(item.profileId) ? { ...item, week: 'week1' } : item);
        if (normalizedQueue.some((item, index) => item !== queue[index])) await writePlayBox(root, normalizedQueue);
      }
      // Only explicitly inactive/split pieces belong in the retired archive.
      // activePlayer=false is also used to lock a piece while its committed match
      // is pending, so it must never be treated as a retirement signal.
      for (const profile of nextProfiles.filter((item) => ['inactive', 'split'].includes(String(item.status || '').toLowerCase()))) {
        const profileTrades = map[profile.id] || [];
        const earnedWorth = confirmedWalletReturns(profileTrades);
        const corrected = await updateSeasonProfile(root, profile.id, {
          currentWorth: earnedWorth,
          status: profile.status,
        });
        if (profile.status === 'inactive') {
          await archiveInactivePiece(root, corrected, profileTrades, corrected.inactiveReason || 'Retired after a losing result.');
        }
      }
      setInactivePieces(await readInactivePieces(root));
      setProfiles(nextProfiles);
      setTradesByPiece(map);
    } catch (e) { setError(e.message || 'Could not load Game Day data'); }
  }

  useEffect(() => { load(); }, [root, refreshKey]);

  const activePieces = useMemo(() => profiles.filter((profile) => String(profile.status || 'active').toLowerCase() === 'active').map((profile) => {
    const trades = tradesByPiece[profile.id] || [];
    const walletReturned = confirmedWalletReturns(trades);
    const currentWorth = walletReturned;
    return { ...profile, pendingCommitment: profile.activePlayer === false && profile.selectedLines?.some((line) => line?.ticker && line.playBoxStatus === 'committed'), trades, earnings: currentWorth, walletReturned, currentWorth };
  }), [profiles, tradesByPiece]);

  const reservedPieces = useMemo(() => profiles.filter((profile) => profile.status === 'reserve').map((profile) => {
    const trades = tradesByPiece[profile.id] || [];
    const walletReturned = confirmedWalletReturns(trades);
    return { ...profile, activePlayer: false, trades, earnings: walletReturned, walletReturned, currentWorth: walletReturned };
  }), [profiles, tradesByPiece]);

  const retiredPieces = useMemo(() => inactivePieces.filter((piece) => !profiles.some((profile) => profile.id === piece.id && ['active', 'reserve'].includes(String(profile.status || '').toLowerCase()))).map((piece) => {
    const trades = tradesByPiece[piece.id] || [];
    const earned = confirmedWalletReturns(trades);
    return { ...piece, activePlayer: false, status: 'inactive', currentWorth: earned, earnings: earned, trades };
  }), [inactivePieces, tradesByPiece]);

  const allPieces = useMemo(() => [...activePieces, ...reservedPieces, ...retiredPieces], [activePieces, reservedPieces, retiredPieces]);
  const visiblePieces = useMemo(() => {
    let rows = allPieces.filter((p) => !hiddenIds.includes(p.id));
    if (filter === 'active') rows = rows.filter((p) => ['active'].includes(String(p.status || 'active').toLowerCase()));
    if (filter === 'winners') rows = rows.filter((p) => p.earnings > 0).sort((a,b) => b.earnings - a.earnings).slice(0,5);
    return rows;
  }, [allPieces, filter, hiddenIds]);

  async function updatePiece(profile, patch) {
    setBusyId(profile.id);
    try {
      const updated = await updateSeasonProfile(root, profile.id, patch);
      setProfiles((old) => old.map((p) => p.id === updated.id ? updated : p));
      onActivity?.('SEASON_UPDATE', updated.name + ' updated');
    } catch (e) { setError(e.message || 'Could not update season piece'); }
    finally { setBusyId(''); }
  }

  async function startNextWeek(profile) {
    setBusyId(profile.id);
    try {
      if (onStartWeek) {
        await onStartWeek(profile);
        await load();
      } else {
        const updated = await advanceSeasonWeek(root, profile);
        setProfiles((old) => old.map((p) => p.id === updated.id ? updated : p));
        onActivity?.('WEEK_START', updated.name + ' scheduled for ' + updated.nextScheduledWeek);
      }
    } catch (e) { setError(e.message || 'Could not start next week'); }
    finally { setBusyId(''); }
  }

  if (!root) return <div className="page-shell"><div className="page-heading"><div><div className="eyebrow">WORKSPACE</div><h1>Game Day</h1><p>Season piece earnings and weekly schedules.</p></div></div><div className="empty-state panel"><Trophy size={24}/><b>Connect a data folder</b><span>Game Day reads season pieces and their recorded matches from local storage.</span></div></div>;

  return <div className="page-shell game-day">
    <div className="page-heading"><div><div className="eyebrow">WORKSPACE</div><h1>Game Day</h1><p>Compare earnings, active pieces, and their next scheduled week.</p></div><button className="secondary-btn" onClick={load}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div className="notice error-notice"><b>{error}</b></div>}
    <section className="panel game-day-pieces">
      <div className="panel-heading"><div><h2>Season pieces</h2><p>Active and retired pieces with their current earnings and controls</p></div><div className="game-day-filters">{FILTERS.map((item) => <button key={item.id} className={`seg-btn ${filter === item.id ? 'active' : ''}`} onClick={() => setFilter(item.id)}>{item.label}</button>)}</div></div>
      <div className="game-day-piece-carousel" aria-label="Season pieces carousel">
        {visiblePieces.map((piece) => <SeasonPieceEntry
          key={piece.id}
          profile={piece}
          earnings={piece.currentWorth}
          compact
          busy={busyId === piece.id}
          onUpdate={updatePiece}
          onStartWeek={startNextWeek}
          onNavigate={onNavigate}
          onHide={(item) => setHiddenIds((old) => [...new Set([...old, item.id])])}
        />)}
      </div>
      <div className="game-day-chart-foot"><span>{visiblePieces.length} pieces shown</span><button className="text-btn" onClick={() => { setHiddenIds([]); setFilter('all'); }}>Show all pieces</button></div>
    </section>
    <section className="panel game-day-schedule">
      <div className="panel-heading"><div><h2>Next scheduled week</h2><p>Only committed, unsettled plays linked to their season piece appear here.</p></div><CalendarDays size={18}/></div>
      {visiblePieces.filter((p) => String(p.status || 'active').toLowerCase() === 'active').map((piece) => {
        // Game Day's upcoming schedule is for actual committed exposure only.
        // Uncommitted selections and ordinary open market/prediction records must
        // never appear as scheduled plays for a season piece.
        const matches = piece.trades.filter((trade) => trade.week === (piece.nextScheduledWeek || 'week1') && isPendingCommittedTrade(trade));
        return <div className="game-day-schedule-piece" key={piece.id}><div><b>{piece.name}</b><small>{piece.nextScheduledWeek || 'week1'}</small></div>{matches.length ? matches.map((trade) => <div className="game-day-match" key={trade.id}><b>{trade.matchup}</b><span>{[trade.market, trade.side, trade.status, trade.buyoutArrow ? 'BUYOUT ' + trade.buyoutArrow : '', trade.buyoutSignal ? '! ' + String(trade.buyoutSignal).toUpperCase() + ' · ' + (trade.slowPaceExplanation || 'Pacing review pending') : '', ...formatScheduleTimes(trade)].filter(Boolean).join(' · ')}</span></div>) : <span className="game-day-no-matches">No committed plays assigned to this piece for this week yet.</span>}</div>;
      })}
      {!visiblePieces.some((p) => String(p.status || 'active').toLowerCase() === 'active') && <div className="empty-state"><Users size={22}/><b>No active pieces in this view</b></div>}
    </section>
    <section className="panel game-day-earnings">
      <div className="panel-heading"><div><h2>Earnings</h2><p>Current worth for each season piece, including settled payouts</p></div></div>
      <EarningsGraph pieces={visiblePieces}/>
    </section>
    <div className="game-day-note">Current worth reflects earned returns only. The one-minute monitor checks committed matches while the app is open. Retired pieces remain in the Game Day carousel with their match history.</div>
  </div>;
}
