import React, { useEffect, useMemo, useState } from 'react';
import { Trophy, RefreshCw, Users, CalendarDays } from 'lucide-react';
import SeasonPieceEntry from './SeasonPieceEntry';
import { listSeasonProfiles, readSeasonTrades, updateSeasonProfile, advanceSeasonWeek, confirmedWalletReturns, readInactivePieces, removeInactivePiece, readPlayBox, writePlayBox, archiveInactivePiece } from '../lib/dataModel';
import { readCache as readMarketCache, upsertCacheMarkets } from '../lib/marketCache';
import { fetchMarketResolutions, fetchGameScoreResolutions, fetchKalshiPositions } from '../lib/kalshi';

const FILTERS = [{ id: 'active', label: 'Active' }, { id: 'all', label: 'All' }, { id: 'winners', label: 'Highest winners' }];
const isLoss = (trade) => /^(lost|loss|settled_loss|settled-loss)$/i.test(String(trade.outcome || trade.status || '')) || Number(trade.earnings ?? trade.profit ?? 0) < 0;
const isPendingCommittedTrade = (trade, marketByTicker = new Map()) => {
  const status = String(trade.status || '').toLowerCase();
  const resolution = String(trade.resolutionStatus || '').toLowerCase();
  const scoreboardStatus = String(
    trade.scoreboardStatus || trade.scoreboard?.status ||
    trade.resolutionDetails?.scoreboard?.status ||
    trade.finalInterrogation?.scoreboard?.status || ''
  ).trim().toUpperCase().replace(/[ -]+/g, '_');
  const scoreboardFinal = /(^|_)(FINAL|COMPLETED|FULL_TIME|GAME_OVER|STATUS_FINAL)(_|$)/.test(scoreboardStatus);
  const ticker = String(trade.ticker || '');
  const market = marketByTicker instanceof Map ? marketByTicker.get(ticker) : (marketByTicker && typeof marketByTicker === 'object' ? marketByTicker[ticker] : null);
  const marketStatus = String(market?.status || '').toLowerCase();
  const marketSettled = ['resolved', 'settled', 'final', 'determined'].includes(marketStatus) || ['yes', 'no'].includes(String(market?.result || '').toLowerCase());
  const committed = trade.source === 'play-box' || Boolean(trade.orderGroupId) || String(trade.id || '').startsWith('playbox-trade-');
  return committed && !scoreboardFinal && !marketSettled &&
    !['unfilled', 'cancelled', 'canceled', 'won', 'lost', 'closed', 'settled', 'final', 'determined'].includes(status) &&
    !['resolved', 'not-applicable', 'final'].includes(resolution) &&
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
function getPortfolioTicker(position) {
  return String(position?.ticker || position?.market_ticker || position?.marketTicker || '').trim();
}
function getPortfolioContracts(position) {
  const raw = position?.position_fp ?? position?.position ?? position?.net_position_fp ?? position?.net_position;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}
function getPortfolioSide(position) {
  const contracts = getPortfolioContracts(position);
  return contracts > 0 ? 'YES' : contracts < 0 ? 'NO' : '';
}
function portfolioMoney(dollarsValue, centsValue) {
  if (dollarsValue != null && dollarsValue !== '') {
    const value = Number(dollarsValue);
    return Number.isFinite(value) ? value : null;
  }
  if (centsValue != null && centsValue !== '') {
    const value = Number(centsValue);
    return Number.isFinite(value) ? value / 100 : null;
  }
  return null;
}
function moneyText(value) {
  return value == null || !Number.isFinite(Number(value)) ? '—' : '

function getPiecePositionValue(trades, marketByTicker = new Map(), walletPositionsByTicker = new Map(), allocationByTradeId = new Map()) {
  const committed = trades.filter((trade) => isPendingCommittedTrade(trade, marketByTicker));
  if (!committed.length) return null;
  let total = 0;
  for (const trade of committed) {
    const ticker = String(trade.ticker || '');
    const market = marketByTicker instanceof Map ? marketByTicker.get(ticker) : (marketByTicker && typeof marketByTicker === 'object' ? marketByTicker[ticker] : null);
    const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
    const rawBid = side === 'NO' ? market?.noBid : market?.yesBid;
    const bid = rawBid == null || rawBid === '' ? NaN : Number(rawBid);
    if (!Number.isFinite(bid) || bid < 0 || bid > 1) return null;
    const walletPosition = walletPositionsByTicker instanceof Map ? walletPositionsByTicker.get(ticker) : null;
    const walletContracts = Number(walletPosition?.position_fp ?? walletPosition?.position ?? 0);
    const walletSide = walletContracts < 0 ? 'NO' : walletContracts > 0 ? 'YES' : '';
    const paperTrade = trade.paper === true || trade.paperMode === true;
    const walletMatch = paperTrade && walletSide === side && walletContracts !== 0;
    if (walletMatch) {
      const allocationRatio = Number(allocationByTradeId.get(String(trade.id)) || 0);
      if (!(allocationRatio > 0)) return null;
      total += Math.abs(walletContracts) * bid * allocationRatio;
    } else if (paperTrade) {
      const stake = Math.max(0, Number(trade.stake ?? trade.allocation ?? 0));
      const entryPrice = Number(trade.price ?? (Number(trade.marketProbability) * 100)) / 100;
      if (!(stake > 0 && entryPrice > 0)) return null;
      total += (stake / entryPrice) * bid;
    } else {
      const contracts = Number(trade.buyoutMaxPayout);
      if (!(Number.isFinite(contracts) && contracts > 0)) return null;
      total += contracts * bid;
    }
  }
  return Math.round(total * 100) / 100;
}
function getPieceMaxPayout(trades, marketByTicker = new Map()) {
  return trades.filter((trade) => isPendingCommittedTrade(trade, marketByTicker)).reduce((sum, trade) => {
    const value = Number(trade.buyoutMaxPayout);
    return sum + (Number.isFinite(value) && value >= 0 ? value : 0);
  }, 0);
}

function formatCashOutDiff(value) {
  const sign = value < 0 ? '−' : '+';
  return sign + String.fromCharCode(36) + Math.abs(value).toFixed(2);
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
  const [marketsByTicker, setMarketsByTicker] = useState({});
  const [walletPositionsByTicker, setWalletPositionsByTicker] = useState({});
  const [walletAllocationByTradeId, setWalletAllocationByTradeId] = useState({});
  const [portfolioUpdatedAt, setPortfolioUpdatedAt] = useState('');
  const [portfolioError, setPortfolioError] = useState('');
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
      setMarketsByTicker(Object.fromEntries(marketByTicker));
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
      let entries = await Promise.all(nextProfiles.map(async (profile) => [profile.id, (await readSeasonTrades(root, profile)).map(enrichTimes)]));
      const scoreGames = entries.flatMap(([, trades]) => trades.filter((trade) =>
        trade.source === 'play-box' || Boolean(trade.orderGroupId) || String(trade.id || '').startsWith('playbox-trade-')
      ).map((trade) => {
        const marketTeam = String(trade.market || '').match(/^(.+?)\s+(?:over|under)\s+[\d.]+/i)?.[1]?.trim() || '';
        const marketLine = String(trade.market || '').match(/(?:over|under)\s+([\d.]+)/i)?.[1];
        return {
          ticker: trade.ticker,
          league: trade.league || String(trade.ticker || '').match(/^KX(NFL|NBA|MLB)/i)?.[1] || '',
          team: trade.team || marketTeam,
          opponent: trade.opponent || (() => { const team = trade.team || marketTeam; return String(trade.matchup || trade.event || '').split(/\s+(?:vs\.?|at|@)\s+/i).map((name) => name.trim()).find((name) => name && name.toLowerCase() !== String(team).toLowerCase()) || ''; })(),
          line: trade.line ?? (marketLine ? Number(marketLine) : null),
          side: trade.side,
          gameTime: trade.gameTime || trade.occurrenceTime || trade.eventTime || trade.resolutionDetails?.scoreboard?.eventStartTime || null,
        };
      }).filter((game) => game.ticker && game.team && game.opponent && game.league));
      let scoreByTicker = new Map();
      try {
        const scores = await fetchGameScoreResolutions(scoreGames);
        scores.forEach((score) => scoreByTicker.set(score.ticker, score));
      } catch (scoreError) {
        console.warn('Game Day scoreboard refresh failed:', scoreError);
      }
      entries = entries.map(([profileId, trades]) => [profileId, trades.map((trade) => {
        const score = scoreByTicker.get(trade.ticker);
        return score?.verified && (score.resolved === true || /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(score.status || '')))
          ? { ...trade, scoreboardStatus: score.status || 'FINAL', resolutionStatus: score.resolved ? 'resolved' : trade.resolutionStatus, resolutionDetails: { ...(trade.resolutionDetails || {}), scoreboard: score } }
          : trade;
      })]);
      const map = Object.fromEntries(entries);
      const committedTickers = [...new Set(entries.flatMap(([, trades]) =>
        trades.filter((trade) => isPendingCommittedTrade(trade)).map((trade) => trade.ticker).filter(Boolean)
      ))];
      let walletPositions = [];
      try {
        walletPositions = await fetchKalshiPositions(root);
        setPortfolioError('');
        setPortfolioUpdatedAt(new Date().toISOString());
      } catch (walletError) {
        setPortfolioError(walletError.message || 'Could not load Kalshi portfolio positions.');
        console.warn('Game Day portfolio position refresh failed:', walletError);
      }
      const portfolioTickers = walletPositions.map(getPortfolioTicker).filter(Boolean);
      const quoteTickers = [...new Set([...committedTickers, ...portfolioTickers])];
      let freshMarkets = [];
      try {
        freshMarkets = await fetchMarketResolutions(quoteTickers);
        const validFreshMarkets = freshMarkets.filter((market) => market?.ticker && !market.error);
        if (validFreshMarkets.length) await upsertCacheMarkets(root, validFreshMarkets);
      } catch (quoteError) {
        console.warn('Game Day committed/portfolio quote refresh failed:', quoteError);
      }
      const currentMarketByTicker = new Map(marketByTicker);
      quoteTickers.forEach((ticker) => currentMarketByTicker.delete(ticker));
      freshMarkets.filter((market) => market?.ticker && !market.error).forEach((market) => currentMarketByTicker.set(market.ticker, market));
      setMarketsByTicker(Object.fromEntries(currentMarketByTicker));
      const currentWalletByTicker = new Map(walletPositions.map((position) => [getPortfolioTicker(position), position]).filter(([ticker]) => ticker));
      const groupStakeByKey = new Map();
      for (const [, trades] of entries) for (const trade of trades) {
        if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
        const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
        if (!(trade.paper === true || trade.paperMode === true)) continue;
        const key = String(trade.ticker || '') + '|' + side;
        groupStakeByKey.set(key, (groupStakeByKey.get(key) || 0) + Math.max(0, Number(trade.stake ?? trade.allocation ?? 0)));
      }
      const allocationByTradeId = new Map();
      for (const [, trades] of entries) for (const trade of trades) {
        if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
        const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
        if (!(trade.paper === true || trade.paperMode === true)) continue;
        const key = String(trade.ticker || '') + '|' + side;
        const groupStake = Number(groupStakeByKey.get(key) || 0);
        const stake = Math.max(0, Number(trade.stake ?? trade.allocation ?? 0));
        allocationByTradeId.set(String(trade.id), groupStake > 0 ? stake / groupStake : 0);
      }
      setWalletPositionsByTicker(Object.fromEntries(currentWalletByTicker));
      setWalletAllocationByTradeId(Object.fromEntries(allocationByTradeId));
      const firstWeekProfiles = new Set();
      for (let profile of [...nextProfiles]) {
        const profileTrades = map[profile.id] || [];
        let selectedLine = profile.selectedLines?.[0];
        const pendingTrade = profileTrades.find((trade) => isPendingCommittedTrade(trade, currentMarketByTicker)) || null;
        const currentWeek = profile.nextScheduledWeek || pendingTrade?.week || 'week1';
        const committedTrade = (selectedLine?.ticker
          ? profileTrades.find((trade) =>
              trade.ticker === selectedLine.ticker &&
              trade.week === currentWeek &&
              isPendingCommittedTrade(trade, currentMarketByTicker)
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
            status: String(profile.status || '').toLowerCase() === 'reserve' ? 'reserve' : 'active',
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
          if (String(profile.status || '').toLowerCase() !== 'reserve') await removeInactivePiece(root, profile.id);
          nextProfiles = nextProfiles.map((item) => item.id === repaired.id ? repaired : item);
          profile = repaired;
          selectedLine = repairedLine;
        }
        const hasResolvedMatch = profileTrades.some((trade) => /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(trade.scoreboardStatus || trade.resolutionDetails?.scoreboard?.status || '')) || ['resolved', 'settled', 'final', 'determined'].includes(String(trade.resolutionStatus || trade.status || '').toLowerCase()));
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
        } else if (!pendingTrade && hasResolvedMatch && profile.selectedLines?.some((line) => line?.ticker && line.playBoxStatus === 'committed')) {
          const resolvedProfile = await updateSeasonProfile(root, profile.id, {
            status: profile.status || 'active',
            activePlayer: !['inactive', 'split', 'reserve'].includes(String(profile.status || 'active').toLowerCase()),
            selectedLines: [],
            selectionResolution: {
              ...(profile.selectionResolution || {}),
              status: 'resolved',
              phase: 'committed-match-resolved',
              resolvedAt: new Date().toISOString(),
              week: profile.nextScheduledWeek || profile.selectedLines?.[0]?.week || 'week1',
              selectedGames: 0,
              message: 'The committed match is complete. The piece is no longer pending.',
            },
          });
          nextProfiles = nextProfiles.map((p) => p.id === resolvedProfile.id ? resolvedProfile : p);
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
        const [entries, marketCache] = await Promise.all([
          Promise.all(latestProfiles.map(async (profile) => [
            profile.id, await readSeasonTrades(root, profile),
          ])),
          readMarketCache(root),
        ]);
        const scoreGames = entries.flatMap(([, trades]) => trades.filter((trade) =>
          trade.source === 'play-box' || Boolean(trade.orderGroupId) || String(trade.id || '').startsWith('playbox-trade-')
        ).map((trade) => {
          const marketTeam = String(trade.market || '').match(/^(.+?)\s+(?:over|under)\s+[\d.]+/i)?.[1]?.trim() || '';
          const marketLine = String(trade.market || '').match(/(?:over|under)\s+([\d.]+)/i)?.[1];
          const matchup = String(trade.matchup || trade.event || '');
          const team = trade.team || marketTeam;
          const opponent = trade.opponent || matchup.split(/\s+(?:vs\.?|at|@)\s+/i).map((name) => name.trim()).find((name) => name && name.toLowerCase() !== String(team).toLowerCase()) || '';
          return { ticker: trade.ticker, league: trade.league || String(trade.ticker || '').match(/^KX(NFL|NBA|MLB)/i)?.[1] || '', team: trade.team || marketTeam, opponent, line: trade.line ?? (marketLine ? Number(marketLine) : null), side: trade.side, gameTime: trade.gameTime || trade.occurrenceTime || trade.eventTime || trade.resolutionDetails?.scoreboard?.eventStartTime || null };
        }).filter((game) => game.ticker && game.team && game.opponent && game.league));
        let scoreByTicker = new Map();
        try {
          const scores = await fetchGameScoreResolutions(scoreGames);
          scores.forEach((score) => scoreByTicker.set(score.ticker, score));
        } catch (scoreError) {
          console.warn('Game Day scoreboard monitor failed:', scoreError);
        }
        const refreshedEntries = entries.map(([profileId, trades]) => [profileId, trades.map((trade) => {
          const score = scoreByTicker.get(trade.ticker);
          return score?.verified && (score.resolved === true || /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(score.status || '')))
            ? { ...trade, scoreboardStatus: score.status || 'FINAL', resolutionStatus: score.resolved ? 'resolved' : trade.resolutionStatus, resolutionDetails: { ...(trade.resolutionDetails || {}), scoreboard: score } }
            : trade;
        })]);
        const committedTickers = [...new Set(refreshedEntries.flatMap(([, trades]) =>
          trades.filter((trade) => isPendingCommittedTrade(trade)).map((trade) => trade.ticker).filter(Boolean)
        ))];
        let walletPositions = [];
        try {
          walletPositions = await fetchKalshiPositions(root);
          if (!cancelled) {
            setPortfolioError('');
            setPortfolioUpdatedAt(new Date().toISOString());
          }
        } catch (walletError) {
          if (!cancelled) setPortfolioError(walletError.message || 'Could not load Kalshi portfolio positions.');
          console.warn('Game Day portfolio position monitor failed:', walletError);
        }
        const portfolioTickers = walletPositions.map(getPortfolioTicker).filter(Boolean);
        const quoteTickers = [...new Set([...committedTickers, ...portfolioTickers])];
        let freshMarkets = [];
        try {
          freshMarkets = await fetchMarketResolutions(quoteTickers);
          const validFreshMarkets = freshMarkets.filter((market) => market?.ticker && !market.error);
          if (validFreshMarkets.length) await upsertCacheMarkets(root, validFreshMarkets);
        } catch (quoteError) {
          console.warn('Game Day committed/portfolio quote monitor failed:', quoteError);
        }
        const currentMarketByTicker = new Map((marketCache.markets || []).map((market) => [market.ticker, market]));
        quoteTickers.forEach((ticker) => currentMarketByTicker.delete(ticker));
        freshMarkets.filter((market) => market?.ticker && !market.error).forEach((market) => currentMarketByTicker.set(market.ticker, market));
        const currentWalletByTicker = new Map(walletPositions.map((position) => [getPortfolioTicker(position), position]).filter(([ticker]) => ticker));
        const groupStakeByKey = new Map();
        for (const [, trades] of refreshedEntries) for (const trade of trades) {
          if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
          const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
          const mode = trade.paper === true || trade.paperMode === true ? 'paper' : 'live';
          const key = String(trade.ticker || '') + '|' + side + '|' + mode;
          groupStakeByKey.set(key, (groupStakeByKey.get(key) || 0) + Math.max(0, Number(trade.stake ?? trade.allocation ?? 0)));
        }
        const allocationByTradeId = new Map();
        for (const [, trades] of refreshedEntries) for (const trade of trades) {
          if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
          const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
          const mode = trade.paper === true || trade.paperMode === true ? 'paper' : 'live';
          const key = String(trade.ticker || '') + '|' + side + '|' + mode;
          const groupStake = Number(groupStakeByKey.get(key) || 0);
          const stake = Math.max(0, Number(trade.stake ?? trade.allocation ?? 0));
          allocationByTradeId.set(String(trade.id), groupStake > 0 ? stake / groupStake : 0);
        }
        if (!cancelled) {
          setWalletPositionsByTicker(Object.fromEntries(currentWalletByTicker));
          setWalletAllocationByTradeId(Object.fromEntries(allocationByTradeId));
          setMarketsByTicker(Object.fromEntries(currentMarketByTicker));
        }
        const resolvedProfileUpdates = [];
        for (const profile of latestProfiles) {
          const profileTrades = refreshedEntries.find(([profileId]) => profileId === profile.id)?.[1] || [];
          const hasPending = profileTrades.some((trade) => isPendingCommittedTrade(trade, currentMarketByTicker));
          const hasResolvedMatch = profileTrades.some((trade) =>
            /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(trade.scoreboardStatus || trade.resolutionDetails?.scoreboard?.status || '')) ||
            ['resolved', 'settled', 'final', 'determined'].includes(String(trade.resolutionStatus || trade.status || '').toLowerCase())
          );
          if (!hasPending && hasResolvedMatch && profile.selectedLines?.some((line) => line?.ticker && line.playBoxStatus === 'committed')) {
            const updated = await updateSeasonProfile(root, profile.id, {
              status: profile.status || 'active',
              activePlayer: !['inactive', 'split', 'reserve'].includes(String(profile.status || 'active').toLowerCase()),
              selectedLines: [],
              selectionResolution: {
                ...(profile.selectionResolution || {}),
                status: 'resolved',
                phase: 'committed-match-resolved',
                resolvedAt: new Date().toISOString(),
                week: profile.nextScheduledWeek || profile.selectedLines?.[0]?.week || 'week1',
                selectedGames: 0,
                message: 'The committed match is complete. The piece is no longer pending.',
              },
            });
            resolvedProfileUpdates.push(updated);
          }
        }
        if (!cancelled) {
          setTradesByPiece(Object.fromEntries(refreshedEntries));
          setMarketsByTicker(Object.fromEntries(currentMarketByTicker));
          if (resolvedProfileUpdates.length) {
            const updatedById = new Map(resolvedProfileUpdates.map((profile) => [profile.id, profile]));
            setProfiles((current) => current.map((profile) => updatedById.get(profile.id) || profile));
          }
        }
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
  const portfolioRows = useMemo(() => Object.values(walletPositionsByTicker || {}).map((position) => {
    const ticker = getPortfolioTicker(position);
    const side = getPortfolioSide(position);
    const contracts = Math.abs(getPortfolioContracts(position));
    const market = marketsByTicker[ticker] || null;
    const bidRaw = side === 'NO' ? market?.noBid : market?.yesBid;
    const bid = bidRaw == null || bidRaw === '' ? null : Number(bidRaw);
    const currentValue = bid != null && Number.isFinite(bid) && bid >= 0 && bid <= 1 ? contracts * bid : null;
    const exposure = portfolioMoney(position.market_exposure_dollars, position.market_exposure);
    const realizedPnl = portfolioMoney(position.realized_pnl_dollars, position.realized_pnl);
    const fees = portfolioMoney(position.fees_paid_dollars, position.fees_paid);
    const matchedTrades = allPieces.flatMap((piece) => (piece.trades || [])
      .filter((trade) => (trade.paper === true || trade.paperMode === true) &&
        isPendingCommittedTrade(trade, new Map(Object.entries(marketsByTicker))) &&
        String(trade.ticker || '') === ticker &&
        String(trade.side || 'YES').toUpperCase() === side)
      .map((trade) => ({ piece, trade })));
    const matchup = matchedTrades.find(({ trade }) => trade.matchup || trade.event)?.trade;
    return {
      ticker, side, contracts, bid, currentValue, exposure, realizedPnl, fees,
      restingOrders: Number(position.resting_orders_count ?? position.resting_orders ?? 0),
      matchup: matchup?.matchup || matchup?.event || matchup?.market || ticker,
      marketLabel: matchup?.market || '',
      matchedPieces: [...new Map(matchedTrades.map(({ piece }) => [piece.id, piece])).values()],
      raw: position,
    };
  }).filter((position) => position.ticker).sort((a,b) => (b.currentValue ?? b.exposure ?? 0) - (a.currentValue ?? a.exposure ?? 0)), [walletPositionsByTicker, marketsByTicker, allPieces]);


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
          positionValue={getPiecePositionValue(piece.trades, new Map(Object.entries(marketsByTicker)), new Map(Object.entries(walletPositionsByTicker)), new Map(Object.entries(walletAllocationByTradeId)))}
          hasPosition={piece.trades.some((trade) => isPendingCommittedTrade(trade, new Map(Object.entries(marketsByTicker))))}
          maxPayout={getPieceMaxPayout(piece.trades, new Map(Object.entries(marketsByTicker)))}
          gameDay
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
      <section className="kalshi-positions-box">
        <div className="kalshi-positions-heading">
          <div><span className="kalshi-positions-eyebrow">LIVE ACCOUNT SNAPSHOT</span><h3>Kalshi Positions</h3><p>Individual open portfolio holdings matched to committed season-piece markets.</p></div>
          <div className="kalshi-positions-status">{portfolioError ? <span className="kalshi-positions-error">Connection issue</span> : <span className="kalshi-positions-connected">Portfolio synced</span>{'}'}<small>{portfolioUpdatedAt ? 'Updated ' + new Date(portfolioUpdatedAt).toLocaleTimeString() : 'Waiting for portfolio data'}</small></div>
        </div>
        {portfolioError && <div className="kalshi-positions-message">{portfolioError}</div>}
        {!portfolioError && !portfolioRows.length && <div className="kalshi-positions-empty">No open Kalshi market positions were returned by the portfolio endpoint.</div>}
        {portfolioRows.length > 0 && <div className="kalshi-positions-list">
          {portfolioRows.map((position) => <article className="kalshi-position-card" key={position.ticker}>
            <div className="kalshi-position-main">
              <div><b>{position.matchup}</b><small>{position.marketLabel && position.marketLabel !== position.matchup ? position.marketLabel + ' · ' : ''}{position.ticker}</small></div>
              <span className={'kalshi-position-side ' + (position.side === 'YES' ? 'is-yes' : 'is-no')}>{position.side || '—'}</span>
            </div>
            <div className="kalshi-position-metrics">
              <div><small>CONTRACTS</small><b>{position.contracts.toLocaleString(undefined,{maximumFractionDigits:2})}</b></div>
              <div><small>MARKET EXPOSURE</small><b>{moneyText(position.exposure)}</b></div>
              <div><small>CURRENT BID</small><b>{position.bid == null ? '—' : (position.bid * 100).toFixed(1) + '¢'}</b></div>
              <div><small>MARK VALUE</small><b>{moneyText(position.currentValue)}</b></div>
              <div><small>REALIZED P/L</small><b>{moneyText(position.realizedPnl)}</b></div>
              <div><small>FEES PAID</small><b>{moneyText(position.fees)}</b></div>
            </div>
            <div className="kalshi-position-links">
              <span>{position.restingOrders} resting orders</span>
              <div><small>MATCHED PAPER PIECES</small>{position.matchedPieces.length ? position.matchedPieces.map((piece) => <span className="kalshi-piece-match" key={piece.id}>{piece.name} · {piece.pieceType} · #{piece.id}</span>) : <span className="kalshi-no-piece-match">No exact committed paper-piece match</span>}</div>
            </div>
          </article>)}
        </div>}
      </section>
      {visiblePieces.filter((p) => String(p.status || 'active').toLowerCase() === 'active').map((piece) => {
        // Game Day's upcoming schedule is for actual committed exposure only.
        // Uncommitted selections and ordinary open market/prediction records must
        // never appear as scheduled plays for a season piece.
        const matches = piece.trades.filter((trade) => trade.week === (piece.nextScheduledWeek || 'week1') && isPendingCommittedTrade(trade, new Map(Object.entries(marketsByTicker))));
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
 + Number(value).toFixed(2);
}


function getPiecePositionValue(trades, marketByTicker = new Map(), walletPositionsByTicker = new Map(), allocationByTradeId = new Map()) {
  const committed = trades.filter((trade) => isPendingCommittedTrade(trade, marketByTicker));
  if (!committed.length) return null;
  let total = 0;
  for (const trade of committed) {
    const ticker = String(trade.ticker || '');
    const market = marketByTicker instanceof Map ? marketByTicker.get(ticker) : (marketByTicker && typeof marketByTicker === 'object' ? marketByTicker[ticker] : null);
    const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
    const rawBid = side === 'NO' ? market?.noBid : market?.yesBid;
    const bid = rawBid == null || rawBid === '' ? NaN : Number(rawBid);
    if (!Number.isFinite(bid) || bid < 0 || bid > 1) return null;
    const walletPosition = walletPositionsByTicker instanceof Map ? walletPositionsByTicker.get(ticker) : null;
    const walletContracts = Number(walletPosition?.position_fp ?? walletPosition?.position ?? 0);
    const walletSide = walletContracts < 0 ? 'NO' : walletContracts > 0 ? 'YES' : '';
    const paperTrade = trade.paper === true || trade.paperMode === true;
    const walletMatch = walletSide === side && walletContracts !== 0 && (paperTrade || Boolean(trade.orderId));
    if (walletMatch) {
      const allocationRatio = Number(allocationByTradeId.get(String(trade.id)) || 0);
      if (!(allocationRatio > 0)) return null;
      total += Math.abs(walletContracts) * bid * allocationRatio;
    } else if (paperTrade) {
      const stake = Math.max(0, Number(trade.stake ?? trade.allocation ?? 0));
      const entryPrice = Number(trade.price ?? (Number(trade.marketProbability) * 100)) / 100;
      if (!(stake > 0 && entryPrice > 0)) return null;
      total += (stake / entryPrice) * bid;
    } else {
      const contracts = Number(trade.buyoutMaxPayout);
      if (!(Number.isFinite(contracts) && contracts > 0)) return null;
      total += contracts * bid;
    }
  }
  return Math.round(total * 100) / 100;
}
function getPieceMaxPayout(trades, marketByTicker = new Map()) {
  return trades.filter((trade) => isPendingCommittedTrade(trade, marketByTicker)).reduce((sum, trade) => {
    const value = Number(trade.buyoutMaxPayout);
    return sum + (Number.isFinite(value) && value >= 0 ? value : 0);
  }, 0);
}

function formatCashOutDiff(value) {
  const sign = value < 0 ? '−' : '+';
  return sign + String.fromCharCode(36) + Math.abs(value).toFixed(2);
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
  const [marketsByTicker, setMarketsByTicker] = useState({});
  const [walletPositionsByTicker, setWalletPositionsByTicker] = useState({});
  const [walletAllocationByTradeId, setWalletAllocationByTradeId] = useState({});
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
      setMarketsByTicker(Object.fromEntries(marketByTicker));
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
      let entries = await Promise.all(nextProfiles.map(async (profile) => [profile.id, (await readSeasonTrades(root, profile)).map(enrichTimes)]));
      const scoreGames = entries.flatMap(([, trades]) => trades.filter((trade) =>
        trade.source === 'play-box' || Boolean(trade.orderGroupId) || String(trade.id || '').startsWith('playbox-trade-')
      ).map((trade) => {
        const marketTeam = String(trade.market || '').match(/^(.+?)\s+(?:over|under)\s+[\d.]+/i)?.[1]?.trim() || '';
        const marketLine = String(trade.market || '').match(/(?:over|under)\s+([\d.]+)/i)?.[1];
        return {
          ticker: trade.ticker,
          league: trade.league || String(trade.ticker || '').match(/^KX(NFL|NBA|MLB)/i)?.[1] || '',
          team: trade.team || marketTeam,
          opponent: trade.opponent || (() => { const team = trade.team || marketTeam; return String(trade.matchup || trade.event || '').split(/\s+(?:vs\.?|at|@)\s+/i).map((name) => name.trim()).find((name) => name && name.toLowerCase() !== String(team).toLowerCase()) || ''; })(),
          line: trade.line ?? (marketLine ? Number(marketLine) : null),
          side: trade.side,
          gameTime: trade.gameTime || trade.occurrenceTime || trade.eventTime || trade.resolutionDetails?.scoreboard?.eventStartTime || null,
        };
      }).filter((game) => game.ticker && game.team && game.opponent && game.league));
      let scoreByTicker = new Map();
      try {
        const scores = await fetchGameScoreResolutions(scoreGames);
        scores.forEach((score) => scoreByTicker.set(score.ticker, score));
      } catch (scoreError) {
        console.warn('Game Day scoreboard refresh failed:', scoreError);
      }
      entries = entries.map(([profileId, trades]) => [profileId, trades.map((trade) => {
        const score = scoreByTicker.get(trade.ticker);
        return score?.verified && (score.resolved === true || /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(score.status || '')))
          ? { ...trade, scoreboardStatus: score.status || 'FINAL', resolutionStatus: score.resolved ? 'resolved' : trade.resolutionStatus, resolutionDetails: { ...(trade.resolutionDetails || {}), scoreboard: score } }
          : trade;
      })]);
      const map = Object.fromEntries(entries);
      const committedTickers = [...new Set(entries.flatMap(([, trades]) =>
        trades.filter((trade) => isPendingCommittedTrade(trade)).map((trade) => trade.ticker).filter(Boolean)
      ))];
      let freshMarkets = [];
      try {
        freshMarkets = await fetchMarketResolutions(committedTickers);
        const validFreshMarkets = freshMarkets.filter((market) => market?.ticker && !market.error);
        if (validFreshMarkets.length) await upsertCacheMarkets(root, validFreshMarkets);
      } catch (quoteError) {
        console.warn('Game Day committed-market quote refresh failed:', quoteError);
      }
      const currentMarketByTicker = new Map(marketByTicker);
      committedTickers.forEach((ticker) => currentMarketByTicker.delete(ticker));
      freshMarkets.filter((market) => market?.ticker && !market.error).forEach((market) => currentMarketByTicker.set(market.ticker, market));
      setMarketsByTicker(Object.fromEntries(currentMarketByTicker));
      let walletPositions = [];
      try {
        walletPositions = await fetchKalshiPositions(root);
      } catch (walletError) {
        console.warn('Game Day portfolio position refresh failed:', walletError);
      }
      const currentWalletByTicker = new Map(walletPositions.map((position) => [String(position.ticker || ''), position]));
      const groupStakeByKey = new Map();
      for (const [, trades] of entries) for (const trade of trades) {
        if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
        const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
        const mode = trade.paper === true || trade.paperMode === true ? 'paper' : 'live';
        const key = String(trade.ticker || '') + '|' + side + '|' + mode;
        groupStakeByKey.set(key, (groupStakeByKey.get(key) || 0) + Math.max(0, Number(trade.stake ?? trade.allocation ?? 0)));
      }
      const allocationByTradeId = new Map();
      for (const [, trades] of entries) for (const trade of trades) {
        if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
        const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
        const mode = trade.paper === true || trade.paperMode === true ? 'paper' : 'live';
        const key = String(trade.ticker || '') + '|' + side + '|' + mode;
        const groupStake = Number(groupStakeByKey.get(key) || 0);
        const stake = Math.max(0, Number(trade.stake ?? trade.allocation ?? 0));
        allocationByTradeId.set(String(trade.id), groupStake > 0 ? stake / groupStake : 0);
      }
      setWalletPositionsByTicker(Object.fromEntries(currentWalletByTicker));
      setWalletAllocationByTradeId(Object.fromEntries(allocationByTradeId));
      const firstWeekProfiles = new Set();
      for (let profile of [...nextProfiles]) {
        const profileTrades = map[profile.id] || [];
        let selectedLine = profile.selectedLines?.[0];
        const pendingTrade = profileTrades.find((trade) => isPendingCommittedTrade(trade, currentMarketByTicker)) || null;
        const currentWeek = profile.nextScheduledWeek || pendingTrade?.week || 'week1';
        const committedTrade = (selectedLine?.ticker
          ? profileTrades.find((trade) =>
              trade.ticker === selectedLine.ticker &&
              trade.week === currentWeek &&
              isPendingCommittedTrade(trade, currentMarketByTicker)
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
            status: String(profile.status || '').toLowerCase() === 'reserve' ? 'reserve' : 'active',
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
          if (String(profile.status || '').toLowerCase() !== 'reserve') await removeInactivePiece(root, profile.id);
          nextProfiles = nextProfiles.map((item) => item.id === repaired.id ? repaired : item);
          profile = repaired;
          selectedLine = repairedLine;
        }
        const hasResolvedMatch = profileTrades.some((trade) => /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(trade.scoreboardStatus || trade.resolutionDetails?.scoreboard?.status || '')) || ['resolved', 'settled', 'final', 'determined'].includes(String(trade.resolutionStatus || trade.status || '').toLowerCase()));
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
        } else if (!pendingTrade && hasResolvedMatch && profile.selectedLines?.some((line) => line?.ticker && line.playBoxStatus === 'committed')) {
          const resolvedProfile = await updateSeasonProfile(root, profile.id, {
            status: profile.status || 'active',
            activePlayer: !['inactive', 'split', 'reserve'].includes(String(profile.status || 'active').toLowerCase()),
            selectedLines: [],
            selectionResolution: {
              ...(profile.selectionResolution || {}),
              status: 'resolved',
              phase: 'committed-match-resolved',
              resolvedAt: new Date().toISOString(),
              week: profile.nextScheduledWeek || profile.selectedLines?.[0]?.week || 'week1',
              selectedGames: 0,
              message: 'The committed match is complete. The piece is no longer pending.',
            },
          });
          nextProfiles = nextProfiles.map((p) => p.id === resolvedProfile.id ? resolvedProfile : p);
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
        const [entries, marketCache] = await Promise.all([
          Promise.all(latestProfiles.map(async (profile) => [
            profile.id, await readSeasonTrades(root, profile),
          ])),
          readMarketCache(root),
        ]);
        const scoreGames = entries.flatMap(([, trades]) => trades.filter((trade) =>
          trade.source === 'play-box' || Boolean(trade.orderGroupId) || String(trade.id || '').startsWith('playbox-trade-')
        ).map((trade) => {
          const marketTeam = String(trade.market || '').match(/^(.+?)\s+(?:over|under)\s+[\d.]+/i)?.[1]?.trim() || '';
          const marketLine = String(trade.market || '').match(/(?:over|under)\s+([\d.]+)/i)?.[1];
          const matchup = String(trade.matchup || trade.event || '');
          const team = trade.team || marketTeam;
          const opponent = trade.opponent || matchup.split(/\s+(?:vs\.?|at|@)\s+/i).map((name) => name.trim()).find((name) => name && name.toLowerCase() !== String(team).toLowerCase()) || '';
          return { ticker: trade.ticker, league: trade.league || String(trade.ticker || '').match(/^KX(NFL|NBA|MLB)/i)?.[1] || '', team: trade.team || marketTeam, opponent, line: trade.line ?? (marketLine ? Number(marketLine) : null), side: trade.side, gameTime: trade.gameTime || trade.occurrenceTime || trade.eventTime || trade.resolutionDetails?.scoreboard?.eventStartTime || null };
        }).filter((game) => game.ticker && game.team && game.opponent && game.league));
        let scoreByTicker = new Map();
        try {
          const scores = await fetchGameScoreResolutions(scoreGames);
          scores.forEach((score) => scoreByTicker.set(score.ticker, score));
        } catch (scoreError) {
          console.warn('Game Day scoreboard monitor failed:', scoreError);
        }
        const refreshedEntries = entries.map(([profileId, trades]) => [profileId, trades.map((trade) => {
          const score = scoreByTicker.get(trade.ticker);
          return score?.verified && (score.resolved === true || /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(score.status || '')))
            ? { ...trade, scoreboardStatus: score.status || 'FINAL', resolutionStatus: score.resolved ? 'resolved' : trade.resolutionStatus, resolutionDetails: { ...(trade.resolutionDetails || {}), scoreboard: score } }
            : trade;
        })]);
        const committedTickers = [...new Set(refreshedEntries.flatMap(([, trades]) =>
          trades.filter((trade) => isPendingCommittedTrade(trade)).map((trade) => trade.ticker).filter(Boolean)
        ))];
        let freshMarkets = [];
        try {
          freshMarkets = await fetchMarketResolutions(committedTickers);
          const validFreshMarkets = freshMarkets.filter((market) => market?.ticker && !market.error);
          if (validFreshMarkets.length) await upsertCacheMarkets(root, validFreshMarkets);
        } catch (quoteError) {
          console.warn('Game Day committed-market quote refresh failed:', quoteError);
        }
        const currentMarketByTicker = new Map((marketCache.markets || []).map((market) => [market.ticker, market]));
        committedTickers.forEach((ticker) => currentMarketByTicker.delete(ticker));
        freshMarkets.filter((market) => market?.ticker && !market.error).forEach((market) => currentMarketByTicker.set(market.ticker, market));
        let walletPositions = [];
        try {
          walletPositions = await fetchKalshiPositions(root);
        } catch (walletError) {
          console.warn('Game Day portfolio position monitor failed:', walletError);
        }
        const currentWalletByTicker = new Map(walletPositions.map((position) => [String(position.ticker || ''), position]));
        const groupStakeByKey = new Map();
        for (const [, trades] of refreshedEntries) for (const trade of trades) {
          if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
          const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
          const mode = trade.paper === true || trade.paperMode === true ? 'paper' : 'live';
          const key = String(trade.ticker || '') + '|' + side + '|' + mode;
          groupStakeByKey.set(key, (groupStakeByKey.get(key) || 0) + Math.max(0, Number(trade.stake ?? trade.allocation ?? 0)));
        }
        const allocationByTradeId = new Map();
        for (const [, trades] of refreshedEntries) for (const trade of trades) {
          if (!isPendingCommittedTrade(trade, currentMarketByTicker)) continue;
          const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
          const mode = trade.paper === true || trade.paperMode === true ? 'paper' : 'live';
          const key = String(trade.ticker || '') + '|' + side + '|' + mode;
          const groupStake = Number(groupStakeByKey.get(key) || 0);
          const stake = Math.max(0, Number(trade.stake ?? trade.allocation ?? 0));
          allocationByTradeId.set(String(trade.id), groupStake > 0 ? stake / groupStake : 0);
        }
        if (!cancelled) {
          setWalletPositionsByTicker(Object.fromEntries(currentWalletByTicker));
          setWalletAllocationByTradeId(Object.fromEntries(allocationByTradeId));
          setMarketsByTicker(Object.fromEntries(currentMarketByTicker));
        }
        const resolvedProfileUpdates = [];
        for (const profile of latestProfiles) {
          const profileTrades = refreshedEntries.find(([profileId]) => profileId === profile.id)?.[1] || [];
          const hasPending = profileTrades.some((trade) => isPendingCommittedTrade(trade, currentMarketByTicker));
          const hasResolvedMatch = profileTrades.some((trade) =>
            /^(FINAL|COMPLETED|FULL_TIME|GAME_OVER)$/i.test(String(trade.scoreboardStatus || trade.resolutionDetails?.scoreboard?.status || '')) ||
            ['resolved', 'settled', 'final', 'determined'].includes(String(trade.resolutionStatus || trade.status || '').toLowerCase())
          );
          if (!hasPending && hasResolvedMatch && profile.selectedLines?.some((line) => line?.ticker && line.playBoxStatus === 'committed')) {
            const updated = await updateSeasonProfile(root, profile.id, {
              status: profile.status || 'active',
              activePlayer: !['inactive', 'split', 'reserve'].includes(String(profile.status || 'active').toLowerCase()),
              selectedLines: [],
              selectionResolution: {
                ...(profile.selectionResolution || {}),
                status: 'resolved',
                phase: 'committed-match-resolved',
                resolvedAt: new Date().toISOString(),
                week: profile.nextScheduledWeek || profile.selectedLines?.[0]?.week || 'week1',
                selectedGames: 0,
                message: 'The committed match is complete. The piece is no longer pending.',
              },
            });
            resolvedProfileUpdates.push(updated);
          }
        }
        if (!cancelled) {
          setTradesByPiece(Object.fromEntries(refreshedEntries));
          setMarketsByTicker(Object.fromEntries(currentMarketByTicker));
          if (resolvedProfileUpdates.length) {
            const updatedById = new Map(resolvedProfileUpdates.map((profile) => [profile.id, profile]));
            setProfiles((current) => current.map((profile) => updatedById.get(profile.id) || profile));
          }
        }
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
          positionValue={getPiecePositionValue(piece.trades, new Map(Object.entries(marketsByTicker)), new Map(Object.entries(walletPositionsByTicker)), new Map(Object.entries(walletAllocationByTradeId)))}
          hasPosition={piece.trades.some((trade) => isPendingCommittedTrade(trade, new Map(Object.entries(marketsByTicker))))}
          maxPayout={getPieceMaxPayout(piece.trades, new Map(Object.entries(marketsByTicker)))}
          gameDay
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
        const matches = piece.trades.filter((trade) => trade.week === (piece.nextScheduledWeek || 'week1') && isPendingCommittedTrade(trade, new Map(Object.entries(marketsByTicker))));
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
