import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BrainCircuit, ExternalLink, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react';
import { readCache, appendCacheBatch } from '../lib/marketCache';
import { fetchSportsMarkets } from '../lib/kalshi';
import { readSettings, appendTrade, readTrades, readAIPredictionSelections, deleteTrade, latestSeason, listSeasonProfiles, updateSeasonProfile, readSeasonTrades, confirmedWalletReturns, appendQualifiedCandidate, updateQualifiedCandidate, readDashboardRecords } from '../lib/dataModel';
import { computePredictions } from '../lib/predictions';
import { fetchTeamStatistics } from '../lib/sportsStats';
import { fetchMLBTeamStatistics } from '../lib/mlbStats';
import { analyzeMarket, analyzeMarketBatch } from '../lib/analyzeMarket';
import { teamStatsCacheKey, getCachedTeamStats, readTeamStatsCache, setCachedTeamStats } from '../lib/teamStatsCache';
import { getCachedAnalysis, readAnalysisCache, setCachedAnalysis } from '../lib/analysisCache';
import { appendSystemLogs } from '../lib/systemLogs';
import { finalInterrogateCandidate } from '../lib/finalInterrogation';

const TEAM_TOTAL = /^KX([A-Z0-9]+?)TEAMTOTAL-/;

function cents(v) { return v == null || !Number.isFinite(Number(v)) ? '—' : Math.round(Number(v) * 100) + '¢'; }
function closesIn(iso) {
  if (!iso) return '—';
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms)) return '—';
  if (ms < 0) return 'closed';
  const h = Math.floor(ms / 3600000);
  return h < 1 ? Math.floor(ms / 60000) + 'm' : h + 'h';
}
function closeDate(iso) {
  return iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
}
function marketTeamName(m) {
  const subtitle = String(m.subtitle || '').trim();
  const source = subtitle && !/^(yes|no)$/i.test(subtitle) ? subtitle : (m.title || '');
  const text = String(source).replace(/^Will\s+(?:the\s+)?/i, '').replace(/\s+score\s+over\s+/i, ' over ');
  const match = text.match(/^(.+?)\s+over\s+[\d.]+/i);
  return (match ? match[1] : text)
    .replace(/\s+(?:wins?|to win)(?:\s+on\s+.*)?[?.!]*$/i, '')
    .trim();
}
function leagueFor(p) {
  const match = String(p.league || '').match(/^(NFL|NBA|MLB)$/i);
  return match ? match[1].toUpperCase() : null;
}
function eventOpponent(markets, event, team) {
  const names = [...new Set(markets.filter((m) => TEAM_TOTAL.test(m.ticker || '') && (m.eventTicker || m.ticker) === event).map(marketTeamName).filter(Boolean))];
  return names.find((name) => name.toLowerCase() !== String(team).toLowerCase()) || '';
}
function normalizeStats(raw, teamName, opponentName) {
  const team = raw?.team || {};
  const opponent = raw?.opponent || null;
  const inputs = raw?.modelInputs || {};
  return {
    team: {
      ...team, name: team.name || teamName,
      pointsPerGame: inputs.teamPointsPerGame ?? team.pointsPerGame ?? null,
      recent5PPG: team.recent5PPG ?? inputs.recentTeamPPG ?? null,
      recent10PPG: team.recent10PPG ?? null,
      pointsAllowedPerGame: inputs.teamPointsAllowedPerGame ?? team.pointsAllowedPerGame ?? null,
    },
    opponent: opponent ? {
      ...opponent, name: opponent.name || opponentName,
      pointsAllowedPerGame: inputs.opponentPointsAllowedPerGame ?? opponent.pointsAllowedPerGame ?? null,
      recent5PointsAllowed: opponent.recent5PointsAllowed ?? inputs.opponentRecentPointsAllowed ?? null,
    } : null,
    modelInputs: inputs, recentGames: raw?.recentGames || [],
    dataQuality: raw?.dataQuality || {}, provider: raw?.provider || 'ESPN',
    league: raw?.league, season: raw?.season, seasonType: raw?.seasonType,
    fetchedAt: raw?.fetchedAt || raw?.retrievedAt || new Date().toISOString(),
  };
}
function probabilityFor(analysis, side) {
  const yes = Number(analysis?.prediction?.probabilityYes);
  if (!Number.isFinite(yes)) return null;
  return side === 'NO' ? 1 - yes : yes;
}
function askFor(line, side) {
  const v = side === 'NO' ? line?.noAsk : line?.yesAsk;
  return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
}

// Reduce the selected strategy's payout floor by 0.02x per probability
// point above 90%, capped at 0.20x at 100% model probability.
function probabilityAdjustedPayoutFloor(baseFloor, probability) {
  const p = Number(probability);
  if (!Number.isFinite(p) || p <= 0.90) return baseFloor;
  const reduction = Math.min(0.20, Math.max(0, (p - 0.90) * 2));
  return Math.max(0, baseFloor - reduction);
}
function scanLineIndices(lines, side, league) {
  const indices = lines.map((_, index) => index);
  if (side === 'NO') indices.reverse();
  if (league !== 'NBA' || !indices.length) return indices;
  const selected = [indices[0]];
  let lastLine = Number(lines[indices[0]]?.line);
  for (const index of indices.slice(1)) {
    const currentLine = Number(lines[index]?.line);
    if (Number.isFinite(currentLine) && Number.isFinite(lastLine) && Math.abs(currentLine - lastLine) >= 4) {
      selected.push(index);
      lastLine = currentLine;
    }
  }
  return selected;
}

function recommendedIndex(p) {
  const ticker = p.recommended?.ticker;
  const index = p.lines.findIndex((line) => line.ticker === ticker);
  if (index >= 0) return index;
  return Math.max(0, Math.min(Number(p.targetIdx) || 0, p.lines.length - 1));
}
function activeWorthCondition(profile, currentWorthValue) {
  const original = Math.max(0, Number(profile?.quotaValue ?? profile?.initialBalance ?? profile?.balance) || 0);
  const currentWorth = Math.max(0, Number(currentWorthValue) || 0);
  const ratio = original > 0 ? currentWorth / original : 0;
  return ratio >= 3 ? '3x' : ratio >= 2 ? '2x' : ratio >= 1 ? 'break-even' : 'pre-even';
}

function analysisKey(market, stats) {
  return JSON.stringify({
    ticker: market.ticker, line: market.line, yesAsk: market.yesAsk, noAsk: market.noAsk,
    statsFetchedAt: stats.fetchedAt, teamId: stats.team?.id, opponentId: stats.opponent?.id,
  });
}

export default function AIPredictions({ dataFolder, onActivity, onNavigate, scanRequest, onQueueSelection, onScanResolved, onAnalyzePiece, autoPlayActive = false, onDashboardRecordSaved }) {
  const [markets, setMarkets] = useState([]);
  const [marketsLoaded, setMarketsLoaded] = useState(false);
  const [trades, setTrades] = useState([]);
  const [dashboardRecordIds, setDashboardRecordIds] = useState([]);
  const [seasonProfile, setSeasonProfile] = useState(null);
  const [seasonProfiles, setSeasonProfiles] = useState([]);
  const [selectedPieceId, setSelectedPieceId] = useState('');
  const [paperMode, setPaperMode] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [batchStatus, setBatchStatus] = useState({ phase: 'idle', message: 'Waiting for a season piece or saved analysis.', batch: 0, total: 0, ladders: 0, lines: 0 });
  const [debugEntries, setDebugEntries] = useState([]);
  const [autoRetryCount, setAutoRetryCount] = useState(0);
  const [autoRetryAt, setAutoRetryAt] = useState(null);
  const [autoRetrySeconds, setAutoRetrySeconds] = useState(0);
  const autoRetryTimerRef = useRef(null);
  const lastSharedMarketRefreshRequestRef = useRef('');
  const [error, setError] = useState('');
  const [season, setSeason] = useState(dataFolder?.season || 1);
  const [week, setWeek] = useState('week1');
  const [analyses, setAnalyses] = useState({});
  const [finalProbabilities, setFinalProbabilities] = useState({});
  const [statsByKey, setStatsByKey] = useState({});
  const [statsResolved, setStatsResolved] = useState(false);
  const [analysisErrors, setAnalysisErrors] = useState({});
  const [sideByKey, setSideByKey] = useState({});
  const [sliderIdx, setSliderIdx] = useState({});
  const [selectedEntries, setSelectedEntries] = useState([]);
  const [piecePrompt, setPiecePrompt] = useState('');
  const [pieceQuotaFilled, setPieceQuotaFilled] = useState(false);
  const [otherPieceTickers, setOtherPieceTickers] = useState([]);
  const handledScanRef = useRef(null);
  const lastStatsRefreshRef = useRef(null);
  const debugEntriesRef = useRef([]);
  const persistedDebugKeysRef = useRef(new Set());
  const persistedDebugRootRef = useRef(null);
  const debugWritePromiseRef = useRef(Promise.resolve());
  const root = dataFolder?.handle;

  function updateDebugEntries(updater) {
    const next = typeof updater === 'function' ? updater(debugEntriesRef.current) : updater;
    debugEntriesRef.current = next;
    setDebugEntries(next);
  }

  async function persistDebugEntries(entries = debugEntriesRef.current) {
    if (!root || !entries?.length) return;
    if (persistedDebugRootRef.current !== root) {
      persistedDebugRootRef.current = root;
      persistedDebugKeysRef.current.clear();
      debugWritePromiseRef.current = Promise.resolve();
    }
    const fresh = entries.filter((entry) => {
      const key = String(entry.time || '') + '|' + String(entry.message || '');
      if (persistedDebugKeysRef.current.has(key)) return false;
      persistedDebugKeysRef.current.add(key);
      return true;
    });
    if (fresh.length) {
      const pendingWrite = appendSystemLogs(root, fresh);
      debugWritePromiseRef.current = pendingWrite;
      try { await pendingWrite; }
      catch (error) {
        fresh.forEach((entry) => persistedDebugKeysRef.current.delete(String(entry.time || '') + '|' + String(entry.message || '')));
        throw error;
      }
    } else {
      await debugWritePromiseRef.current;
    }
  }

  function finishScan(result) {
    persistDebugEntries().catch((error) => console.warn('Could not persist AI scan logs:', error))
      .finally(() => onScanResolved?.(result));
  }

  useEffect(() => {
    if (root && debugEntries.length) persistDebugEntries().catch((error) => console.warn('Could not persist AI logs:', error));
  }, [root, debugEntries]);
  
  // Mirror every state transition shown in Active piece activity into Debug details.
  useEffect(() => {
    if (!root || !seasonProfile) return;
    const resolution = seasonProfile.selectionResolution || {};
    const selected = seasonProfile.selectedLines || [];
    const detail = [
      'PIECE ACTIVITY',
      'piece=' + (seasonProfile.name || seasonProfile.id),
      'week=' + week,
      'phase=' + (batchStatus.phase || 'idle'),
      'status=' + (batchStatus.message || 'waiting'),
      'progress=' + (progress || 'none'),
      'batch=' + (batchStatus.batch || 0) + '/' + (batchStatus.total || 0),
      'ladders=' + (batchStatus.ladders || 0),
      'lines=' + (batchStatus.lines || 0),
      'pieceState=' + (seasonProfile.activePlayer === false ? 'inactive' : 'active'),
      'selection=' + (resolution.status || 'none'),
      'selectedLines=' + selected.map((line) => [line.side || 'YES', line.line ?? 'moneyline', line.ticker || 'no-ticker'].join(':')).join(', '),
      'selectionResolution=' + JSON.stringify(resolution),
      'quotaFilled=' + (pieceQuotaFilled ? 'yes' : 'no'),
      'autoRetry=' + (autoRetryAt ? new Date(autoRetryAt).toISOString() : 'none'),
      'pieceActivity=' + JSON.stringify(seasonProfile.activity || seasonProfile.activityLog || seasonProfile.pieceActivity || [])
    ].join(' · ');
    updateDebugEntries((old) => old[old.length - 1]?.message === detail
      ? old
      : [...old, { time: new Date().toLocaleTimeString(), message: detail }]);
  }, [root, seasonProfile?.id, seasonProfile?.name, seasonProfile?.activePlayer, seasonProfile?.selectionResolution, seasonProfile?.selectedLines, seasonProfile?.activity, seasonProfile?.activityLog, seasonProfile?.pieceActivity, week, batchStatus.phase, batchStatus.message, batchStatus.batch, batchStatus.total, batchStatus.ladders, batchStatus.lines, progress, pieceQuotaFilled, autoRetryAt]);

  useEffect(() => {
    if (!/\{\d+\}$/.test(progress)) return undefined;
    const timer = window.setInterval(() => {
      setProgress((current) => {
        const match = current.match(/\{(\d+)\}$/);
        if (!match) return current;
        return current.replace(/\{\d+\}$/, '{' + Math.max(0, Number(match[1]) - 1) + '}');
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [progress]);

  useEffect(() => {
    if (!root) return;
    setMarketsLoaded(false);
    (async () => {
      let cached = await readCache(root);
      let cachedMarkets = cached.markets || [];
      const refreshForAnalysis = !!scanRequest?.requestId &&
        !['single-line', 'full-ladder-update'].includes(scanRequest.mode) &&
        lastSharedMarketRefreshRequestRef.current !== scanRequest.requestId;
      if (refreshForAnalysis) {
        if (refreshForAnalysis) lastSharedMarketRefreshRequestRef.current = scanRequest.requestId;
        try {
          const refreshedMarkets = await fetchSportsMarkets();
          if (refreshedMarkets.length) {
            await appendCacheBatch(root, refreshedMarkets);
            cached = await readCache(root);
            cachedMarkets = cached.markets || [];
          }
        } catch (refreshError) {
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'SHARED MARKET CACHE REFRESH · ' + (refreshError.message || String(refreshError)) }]);
        }
      }
      setMarkets(cachedMarkets);
      setMarketsLoaded(true);
      setSelectedEntries(await readAIPredictionSelections(root));
      const settings = await readSettings(root);
      setPaperMode(!!settings.paperMode);
      const activeSeason = await latestSeason(root);
      if (activeSeason && activeSeason !== season) setSeason(activeSeason);
      const profiles = await listSeasonProfiles(root);
      setSeasonProfiles(profiles);
      const eligibleProfiles = profiles.filter((profile) =>
        profile.activePlayer !== false && !profile.selectedLines?.some((line) => line?.ticker)
      );
      const requestedProfileId = scanRequest?.requestId !== handledScanRef.current ? scanRequest?.profileId : null;
      // Updating an existing Dashboard record is not a new piece selection.
      // Its owner may already have a selected line or be inactive, so resolve
      // the explicitly requested profile from the full profile list first.
      const requestedProfile = ['single-line', 'full-ladder-update'].includes(scanRequest?.mode)
        ? profiles.find((profile) => profile.id === requestedProfileId)
        : eligibleProfiles.find((profile) => profile.id === requestedProfileId);
      const activeProfile = requestedProfile || eligibleProfiles.find((profile) => profile.id === selectedPieceId) || eligibleProfiles.find((profile) => profile.id === 'season-' + (activeSeason || season)) || null;
      if (activeProfile && selectedPieceId !== activeProfile.id) setSelectedPieceId(activeProfile.id);
      if (activeProfile && activeProfile.season !== season) setSeason(activeProfile.season);
      setSeasonProfile(activeProfile);
      setPiecePrompt(activeProfile?.piecePrompt || activeProfile?.pieceMessages?.filter((item) => item.role === 'user').slice(-1)[0]?.content || '');
      const otherProfiles = profiles.filter((profile) => profile.id !== activeProfile?.id);
      const otherTrades = (await Promise.all(otherProfiles.map((profile) => readSeasonTrades(root, profile)))).flat();
      setOtherPieceTickers([...otherTrades.map((trade) => trade.ticker), ...otherProfiles.flatMap((profile) => (profile.selectedLines || []).map((item) => item.ticker))].filter(Boolean));
      const profileTrades = activeProfile ? await readSeasonTrades(root, activeProfile) : [];
      const accruedProfit = profileTrades.reduce((sum, trade) => sum + (Number(trade.profit) || 0), 0);
      setPieceQuotaFilled(!!activeProfile && accruedProfit >= (Number(activeProfile.quotaValue ?? activeProfile.balance) || 0));
      const activeWeek = activeProfile?.nextScheduledWeek || week;
      if (activeWeek !== week) setWeek(activeWeek);
      setTrades(await readTrades(root, activeProfile?.season || activeSeason || season, activeWeek));
    })().catch((e) => { setMarketsLoaded(true); setError(e.message); });
  }, [root, season, week, scanRequest?.requestId]);

  const { predictions } = useMemo(() => {
    const filtered = computePredictions(markets);
    const ordered = filtered.predictions.filter((p) =>
      (['NFL', 'NBA', 'MLB'].includes(String(p.league).toUpperCase()) || selectedEntries.includes(p.key)) &&
      (!seasonProfile?.strategy || p.strategy === seasonProfile.strategy)
    ).sort((a, b) => {
      const at = Date.parse(a.occurrenceTime || '') || Infinity;
      const bt = Date.parse(b.occurrenceTime || '') || Infinity;
      return at - bt || String(a.key).localeCompare(String(b.key));
    });
    return { predictions: ordered };
  }, [markets, selectedEntries, seasonProfile?.strategy]);
  const predictionDatasetSignature = JSON.stringify({ predictions: predictions.map((p) => ({ key: p.key, event: p.event, opponent: eventOpponent(markets, p.event, p.team), gameTime: p.occurrenceTime || null, lines: p.lines.map((line) => [line.ticker, line.line, line.yesAsk, line.noAsk]), recommended: p.recommended?.ticker || null })) });
  
  // Restore saved model outputs directly by ticker/rung. Opening this page is
  // a read-only cache operation: missing statistics must not block a saved
  // probability from being restored, and this path never calls ESPN/OpenAI.
  useEffect(() => {
    if (!root || !marketsLoaded || scanRequest?.requestId || !predictions.length) return undefined;
    let cancelled = false;
    setBatchStatus({ phase: 'cache-read', message: 'Reading saved model outputs and statistics from metadata. No new analysis request is being started.', batch: 0, total: predictions.length, ladders: 0, lines: 0 });
    setProgress('Restoring completed model analysis from metadata…');
    setError('');
    (async () => {
      const [savedAnalysisCache, savedStatsCache] = await Promise.all([
        readAnalysisCache(root),
        readTeamStatsCache(root),
      ]);
      if (cancelled) return;
      const parsedAnalysisEntries = Object.entries(savedAnalysisCache).map(([key, entry]) => {
        try { return [JSON.parse(key), entry]; } catch { return [null, entry]; }
      });
      const restoredStats = {};
      const restoredAnalyses = {};
      const currentSeason = new Date().getFullYear();

      for (let index = 0; index < predictions.length; index += 1) {
        if (cancelled) return;
        const p = predictions[index];
        setProgress('Restoring saved model analysis: ' + (index + 1) + ' / ' + predictions.length + ' ladders · ' + p.team);
        const league = leagueFor(p);
        const opponent = eventOpponent(markets, p.event, p.team);
        const gameTime = p.occurrenceTime || p.gameTime;
        if (league && opponent) {
          const params = { league, team: p.team, opponent, season: currentSeason, seasonType: '2' };
          const statsKey = teamStatsCacheKey({ ...params, season: league === 'MLB' ? gameTime : currentSeason });
          const stats = savedStatsCache[statsKey]?.data;
          if (stats?.team) restoredStats[p.key] = stats;
        }

        for (const line of p.lines || []) {
          if (!line?.ticker) continue;
          // The original cache key includes changing asks and statistics
          // timestamps. Match the stable market identity first so refreshed
          // quotes or a stats-cache key variation cannot hide a saved result.
          const matching = parsedAnalysisEntries
            .filter(([key, entry]) => key && key.ticker === line.ticker && Number(key.line) === Number(line.line) && entry?.data?.prediction)
            .sort((a, b) => Date.parse(b[1]?.cachedAt || '') - Date.parse(a[1]?.cachedAt || ''));
          if (matching.length) restoredAnalyses[line.ticker] = matching[0][1].data;
        }
      }

      if (cancelled) return;
      setStatsByKey(restoredStats);
      setAnalyses(restoredAnalyses);
      setAnalysisErrors({});
      setStatsResolved(true);
      setBusy(false);
      const restoredCount = Object.keys(restoredAnalyses).length;
      setBatchStatus({
        phase: restoredCount ? 'complete' : 'idle',
        message: restoredCount
          ? 'Restored ' + restoredCount + ' saved ladder-line model predictions from metadata. No new analysis was started.'
          : 'Metadata restore finished: no saved model predictions matched the currently displayed market tickers.',
        batch: predictions.length, total: predictions.length, ladders: Object.keys(restoredStats).length, lines: restoredCount,
      });
      setProgress('');
      updateDebugEntries((old) => [...old, {
        time: new Date().toLocaleTimeString(),
        message: 'METADATA RESTORE COMPLETE · ' + restoredCount + ' model lines restored · ' + Object.keys(restoredStats).length + ' statistics records restored · ' + predictions.length + ' ladders checked · no ESPN/OpenAI requests made.'
      }]);
    })().catch((error) => {
      if (!cancelled) {
        const message = error?.message || String(error);
        setBusy(false);
        setStatsResolved(true);
        setProgress('');
        setBatchStatus({ phase: 'error', message: 'Saved metadata restore failed: ' + message, batch: 0, total: predictions.length, ladders: 0, lines: 0 });
        setError('Saved metadata restore failed: ' + message);
        updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'METADATA RESTORE FAILED · ' + message }]);
      }
    });
    return () => { cancelled = true; };
  }, [root, marketsLoaded, predictionDatasetSignature, seasonProfile?.id, scanRequest?.requestId]);

  useEffect(() => {
    if (!root || !seasonProfile || !marketsLoaded || !scanRequest?.requestId || scanRequest.profileId !== seasonProfile.id || ['single-line', 'full-ladder-update'].includes(scanRequest.mode)) return;
    const datasetSignature = predictionDatasetSignature;
    const previousRefresh = lastStatsRefreshRef.current;
    if (previousRefresh && previousRefresh.root === root && previousRefresh.profileId === seasonProfile.id && previousRefresh.requestId === scanRequest.requestId && previousRefresh.signature === datasetSignature) return;
    const refreshRecord = { root, profileId: seasonProfile.id, requestId: scanRequest.requestId, signature: datasetSignature, cancelled: false, completed: false };
    lastStatsRefreshRef.current = refreshRecord;
    let cancelled = false;
    if (!markets.length || !predictions.length) {
      setStatsByKey({}); setAnalyses({}); setAnalysisErrors({}); setStatsResolved(true);
      setProgress('No upcoming games found in the current market dataset.');
      updateDebugEntries([{ time: new Date().toLocaleTimeString(), message: 'DATASET EMPTY · market entries=' + markets.length + ' · eligible prediction entries=' + predictions.length + ' · no statistics requests started.' }]);
      setBusy(false);
      refreshRecord.completed = true;
      return () => { cancelled = true; };
    }
    async function run() {
      setBusy(true); setError(''); setFinalProbabilities({}); setProgress('Resolving league statistics and MLB weather…');
      setBatchStatus({ phase: 'stats-internet', message: 'Checking saved team statistics, then retrieving any missing data from ESPN.', batch: 0, total: 0, ladders: 0, lines: 0 });
      setStatsResolved(false);
      updateDebugEntries([{ time: new Date().toLocaleTimeString(), message: 'Refresh started · ' + predictions.length + ' prediction entries · ' + new Date().toISOString() }]);
      const nextStats = {}, nextAnalyses = {}, nextErrors = {};
      const statsForPrediction = new Map();
      const reportProgress = (label) => {
        setProgress(label);
        updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'STEP · ' + label }]);
      };
      try {
        const currentSeason = new Date().getFullYear();
        const orderedPredictions = [...predictions].sort((a, b) => {
        const at = Date.parse(a.occurrenceTime || '') || Infinity;
        const bt = Date.parse(b.occurrenceTime || '') || Infinity;
        return at - bt;
      });
      for (const p of orderedPredictions) {
          if (cancelled) return;
          const league = leagueFor(p);
          const opponent = eventOpponent(markets, p.event, p.team);
          if (!league || !opponent) {
            nextErrors[p.key] = !league ? 'Unsupported league for ESPN statistics.' : 'Could not identify the opponent in this event.';
            updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'SKIP · ' + p.team + ' · ' + nextErrors[p.key] }]);
            continue;
          }
          const gameTime = p.occurrenceTime || p.gameTime;
          const params = { league, team: p.team, opponent, season: currentSeason, seasonType: '2' };
          const key = teamStatsCacheKey({ ...params, season: league === 'MLB' ? gameTime : currentSeason });
          let entry = await getCachedTeamStats(root, key, league === 'MLB' ? 60 * 60 * 1000 : undefined);
          if (entry) {
            setBatchStatus({ phase: 'stats-cache', message: 'Using saved team statistics for ' + p.team + ' vs ' + opponent + '.', batch: 0, total: 0, ladders: 0, lines: 0 });
            setProgress('Using cached team statistics: ' + p.team + ' vs ' + opponent);
            updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'CACHE HIT · ' + league + ' · ' + p.team + ' vs ' + opponent + ' · fetched ' + (entry.data?.fetchedAt || 'timestamp unavailable') }]);
            setProgress('Cached ' + league + ' statistics: ' + p.team + ' vs ' + opponent);
          } else {
            setBatchStatus({ phase: 'stats-internet', message: 'Retrieving current team statistics from ESPN for ' + p.team + ' vs ' + opponent + '.', batch: 0, total: 0, ladders: 0, lines: 0 });
            const startedAt = Date.now();
            setProgress((league === 'MLB' ? 'MLB statistics: ' : 'ESPN league statistics: ') + p.team + ' vs ' + opponent + ' {5}');
            updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'REQUEST · ' + league + ' · ' + p.team + ' vs ' + opponent + ' · provider=' + (league === 'MLB' ? 'MLB Stats API + Open-Meteo' : 'Azure GetTeamStatistics / ESPN') + ' · timeout=5000ms' }]);
            try {
              const raw = league === 'MLB'
                ? await fetchMLBTeamStatistics({ team: p.team, opponent, gameTime, onProgress: reportProgress })
                : normalizeStats(await fetchTeamStatistics({ ...params, onProgress: reportProgress }), p.team, opponent);
              entry = await setCachedTeamStats(root, key, raw);
              updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'SUCCESS · ' + league + ' · ' + p.team + ' vs ' + opponent + ' · ' + (Date.now() - startedAt) + 'ms · provider=' + (raw.provider || 'ESPN') }]);
            } catch (requestError) {
              updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'FAILED · ' + league + ' · ' + p.team + ' vs ' + opponent + ' · ' + (requestError.message || String(requestError)) }]);
              throw requestError;
            }
          }
          const stats = entry.data;
          if (!stats?.team || stats.team.pointsPerGame == null || stats.opponent?.pointsAllowedPerGame == null || (league === 'MLB' && (!stats.weather || stats.weather.rainoutRisk === true))) {
            nextErrors[p.key] = league === 'MLB' && stats?.weather?.rainoutRisk ? 'Likely rainout: MLB market excluded.' : league === 'MLB' ? 'MLB statistics or batting-weather forecast is incomplete.' : 'ESPN response is missing team PPG or opponent PA.';
            updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'DATA CHECK FAILED · ' + p.team + ' · ' + nextErrors[p.key] + ' · provider=' + (stats?.provider || 'unknown') + ' · teamPPG=' + stats?.team?.pointsPerGame + ' · opponentPA=' + stats?.opponent?.pointsAllowedPerGame + ' · weather=' + (stats?.weather ? JSON.stringify(stats.weather) : 'missing') }]);
            continue;
          }
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'DATA VALID · ' + p.team + ' · teamPPG=' + stats.team.pointsPerGame + ' · opponentPA=' + stats.opponent.pointsAllowedPerGame + (league === 'MLB' ? ' · weather=' + JSON.stringify(stats.weather) : '') }]);
          nextStats[p.key] = stats;
          statsForPrediction.set(p.key, stats);
        }

        // Analyze complete ladders, not isolated recommended rungs. Each request
        // contains at most five team ladders and returns one result per contract.
        const ladderTasks = [];
        for (const p of orderedPredictions) {
          const stats = statsForPrediction.get(p.key);
          if (!stats || !p.lines?.length) continue;
          const league = leagueFor(p);
          const marketsForLadder = p.lines.map((line) => ({
            ticker: line.ticker,
            title: p.team + ' over ' + line.line + (league === 'MLB' ? ' runs' : ' points'),
            league, team: p.team, opponent: stats.opponent?.name || '',
            line: line.line, yesAsk: line.yesAsk, noAsk: line.noAsk,
            closeTime: p.closeTime || null,
            gameTime: p.occurrenceTime || p.gameTime || null,
          }));
          const cachedRows = await Promise.all(marketsForLadder.map(async (market) => ({
            market, cacheKey: analysisKey(market, stats),
            cached: await getCachedAnalysis(root, analysisKey(market, stats)),
          })));
          const allCached = cachedRows.every((row) => !!row.cached?.data);
          if (allCached) {
            setBatchStatus({ phase: 'analysis-cache', message: 'Loaded the complete saved model ladder for ' + p.team + ' from metadata; no OpenAI request needed.', batch: 0, total: 0, ladders: 1, lines: marketsForLadder.length });
            setProgress('Restoring model predictions from cache: ' + p.team);
            for (const row of cachedRows) nextAnalyses[row.market.ticker] = row.cached.data;
            updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'ANALYSIS CACHE HIT · ' + league + ' · ' + p.team + ' · complete ladder=' + marketsForLadder.length + ' lines' }]);
            continue;
          }
          setBatchStatus({ phase: 'analysis-internet', message: 'Saved analysis is incomplete for ' + p.team + '; this ladder is queued for internet batch processing.', batch: 0, total: 0, ladders: 1, lines: marketsForLadder.length });
          ladderTasks.push({
            predictionKey: p.key, league, team: p.team,
            opponent: stats.opponent?.name || '',
            closeTime: p.closeTime || null,
            gameTime: p.occurrenceTime || p.gameTime || null,
            markets: marketsForLadder,
            teamStats: { ...stats.team, modelInputs: stats.modelInputs, recentGames: stats.recentGames, dataQuality: stats.dataQuality },
            opponentStats: stats.opponent,
            context: league === 'MLB'
              ? { source: stats.provider, season: stats.season, statisticsFetchedAt: stats.fetchedAt, mlb: { weather: stats.weather, schedule: stats.schedule, modelInputs: stats.modelInputs, dataQuality: stats.dataQuality } }
              : { source: 'ESPN', season: stats.season, seasonType: stats.seasonType, statisticsFetchedAt: stats.fetchedAt },
            cacheRows: cachedRows,
          });
        }
        let completedLadders = 0;
        let completedLines = Object.keys(nextAnalyses).length;
        if (ladderTasks.length) setBatchStatus({ phase: 'analysis-internet', message: 'Sending uncached ladders to OpenAI in batches of up to five.', batch: 0, total: Math.ceil(ladderTasks.length / 5), ladders: ladderTasks.length, lines: ladderTasks.reduce((sum, item) => sum + item.markets.length, 0) });
        for (let offset = 0; offset < ladderTasks.length; offset += 5) {
          if (cancelled) return;
          const batch = ladderTasks.slice(offset, offset + 5);
          const batchNumber = Math.floor(offset / 5) + 1;
          const batchLines = batch.reduce((sum, item) => sum + item.markets.length, 0);
          const batchTotal = Math.ceil(ladderTasks.length / 5);
          setProgress('Internet batch processing · ' + batchNumber + ' / ' + batchTotal);
          setBatchStatus({ phase: 'analysis-internet', message: 'OpenAI is processing uncached market ladders from the internet.', batch: batchNumber, total: batchTotal, ladders: batch.length, lines: batchLines });
          setBatchStatus({ phase: 'sending', message: 'Request sent to AnalyzeMarket; waiting for OpenAI results.', batch: batchNumber, total: batchTotal, ladders: batch.length, lines: batchLines });
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'BATCH REQUEST SENT · batch ' + batchNumber + '/' + batchTotal + ' · ladders=' + batch.length + ' · lines=' + batchLines }]);
          const responseMap = await analyzeMarketBatch(batch.map(({ cacheRows, ...ladder }) => ladder));
          setBatchStatus({ phase: 'received', message: 'Response received; validating and caching every line.', batch: batchNumber, total: batchTotal, ladders: batch.length, lines: batchLines });
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'BATCH RESPONSE RECEIVED · batch ' + batchNumber + '/' + batchTotal + ' · returned ticker results=' + responseMap.size }]);
          for (const ladder of batch) {
            for (const row of ladder.cacheRows) {
              const data = responseMap.get(row.market.ticker);
              if (!data) throw new Error('Batch analysis omitted ' + row.market.ticker);
              await setCachedAnalysis(root, row.cacheKey, data);
              nextAnalyses[row.market.ticker] = data;
              completedLines += 1;
            }
            completedLadders += 1;
          }
          if (!cancelled) {
            setProgress('OpenAI ladder analysis: ' + completedLadders + ' / ' + ladderTasks.length + ' ladders · ' + completedLines + ' lines');
            setBatchStatus({ phase: 'complete', message: 'Batch received, validated, and cached successfully.', batch: batchNumber, total: batchTotal, ladders: batch.length, lines: batchLines });
            updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'BATCH COMPLETE · batch ' + batchNumber + '/' + batchTotal + ' · cached=' + batchLines + ' lines' }]);
          }
        }
        if (cancelled) return;
        setBatchStatus({ phase: 'qualifying', message: 'Market ladders are ready. Locating qualifying matches and evaluating every eligible line.', batch: 0, total: 0, ladders: ladderTasks.length, lines: Object.keys(nextAnalyses).length });
        updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'REFRESH COMPLETE · valid stats=' + Object.keys(nextStats).length + ' · stats errors=' + Object.keys(nextErrors).length + ' · AI analyses=' + Object.keys(nextAnalyses).length }]);
        setBatchStatus({ phase: 'qualifying', message: 'All model predictions are loaded. Locating qualifying matches.', batch: 0, total: 0, ladders: ladderTasks.length, lines: Object.keys(nextAnalyses).length });
        setStatsByKey(nextStats); setAnalyses(nextAnalyses); setAnalysisErrors(nextErrors); setStatsResolved(true); setProgress('');
      } catch (e) {
        if (!cancelled) {
          setStatsByKey(nextStats); setAnalyses(nextAnalyses); setAnalysisErrors(nextErrors); setStatsResolved(false);
          setBatchStatus((old) => ({ ...old, phase: 'error', message: 'Batch failed: ' + (e.message || String(e)) }));
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'REFRESH ERROR · ' + (e.message || String(e)) + ' · qualification scan blocked because ladder analysis is incomplete.' }]);
          setError(e.message || 'Prediction analysis failed'); setProgress('Ladder analysis failed; qualification scan was not started.');
          finishScan({ profileId: seasonProfile.id, autoPlay: scanRequest?.autoPlay === true, selected: false, reason: 'analysis-failed' });
        }
      } finally {
        refreshRecord.completed = true;
        if (!cancelled) setBusy(false);
      }
    }
    run();
    // Do not cancel on effect cleanup: React StrictMode replays effects in development.
    // The signature guard above prevents duplicate refreshes for the same dataset.
    return undefined;
  }, [root, predictionDatasetSignature, seasonProfile?.id, autoRetryCount, scanRequest?.requestId, marketsLoaded]);

  useEffect(() => {
    if (!autoRetryAt) return undefined;
    const tick = () => setAutoRetrySeconds(Math.max(0, Math.ceil((autoRetryAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [autoRetryAt]);

  useEffect(() => () => { if (autoRetryTimerRef.current) window.clearTimeout(autoRetryTimerRef.current); }, []);

  function sideFor(p) { return sideByKey[p.key] || (leagueFor(p) === 'MLB' ? 'NO' : 'YES'); }
  function idxFor(p) {
    if (sliderIdx[p.key] != null) return Math.max(0, Math.min(sliderIdx[p.key], p.lines.length - 1));
    return recommendedIndex(p);
  }

  function commitSliderSelection(p, value) {
    const next = Math.max(0, Math.min(Number(value) || 0, p.lines.length - 1));
    setSliderIdx((old) => ({ ...old, [p.key]: next }));
  }

  async function reassessSelectedLine(p, line) {
    const stats = statsByKey[p.key];
    const baseline = analyses[line?.ticker];
    if (!root || !stats || !line || !baseline || !piecePrompt.trim()) return;
    setBusy(true); setError('');
    setProgress('Reassessing ' + p.team + ' over ' + line.line + ' against the piece instruction…');
    try {
      const league = leagueFor(p);
      const market = { ticker: line.ticker, title: p.team + ' over ' + line.line + (league === 'MLB' ? ' runs' : ' points'), league, team: p.team, opponent: stats.opponent?.name || '', line: line.line, yesAsk: line.yesAsk, noAsk: line.noAsk, closeTime: p.closeTime || null, gameTime: p.occurrenceTime || p.gameTime || null };
      const revised = await analyzeMarket({
        market,
        teamStats: { ...stats.team, modelInputs: stats.modelInputs, recentGames: stats.recentGames, dataQuality: stats.dataQuality },
        opponentStats: stats.opponent,
        context: league === 'MLB' ? { source: stats.provider, season: stats.season, statisticsFetchedAt: stats.fetchedAt, mlb: { weather: stats.weather, schedule: stats.schedule, modelInputs: stats.modelInputs, dataQuality: stats.dataQuality } } : { source: 'ESPN', season: stats.season, seasonType: stats.seasonType, statisticsFetchedAt: stats.fetchedAt },
        pieceInstruction: piecePrompt.trim(),
        baselinePrediction: baseline.prediction,
      });
      setAnalyses((old) => ({ ...old, [line.ticker]: { ...revised, baselinePrediction: baseline.prediction, pieceInstruction: piecePrompt.trim() } }));
      setProgress('AI reassessment complete. Compare the revised probability with the original.');
    } catch (e) { setError(e.message || 'Piece instruction reassessment failed'); }
    finally { setBusy(false); }
  }


  useEffect(() => {
    const isAuto = seasonProfile?.auto === true;
    if (!scanRequest?.requestId || !seasonProfile || seasonProfile.id !== scanRequest.profileId) return;
    // Every completed dataset gets one piece-selection pass, even when Auto is off.
    // Auto controls only the 60-second retry after a no-selection result.
    const attemptKey = scanRequest.requestId + ':' + autoRetryCount + ':' + predictionDatasetSignature;
    if (handledScanRef.current === attemptKey) return;
    if (!['single-line', 'full-ladder-update'].includes(scanRequest.mode) && !statsResolved) return;
    handledScanRef.current = attemptKey;
    if (autoRetryTimerRef.current) { window.clearTimeout(autoRetryTimerRef.current); autoRetryTimerRef.current = null; }
    setAutoRetryAt(null); setAutoRetrySeconds(0);
    if (scanRequest.mode === 'single-line' || scanRequest.mode === 'full-ladder-update') {
      const fullLadderUpdate = scanRequest.mode === 'full-ladder-update';
      (async () => {
        setBusy(true); setError('');
        let record = null;
        try {
          const records = await readDashboardRecords(root);
          record = records.find((item) => item.id === scanRequest.targetRecordId);
          if (!record) throw new Error('The Dashboard review record could not be found.');
          const targetTicker = scanRequest.targetTicker || record.ticker;
          const targetSide = String(scanRequest.targetSide || record.side || 'YES').toUpperCase();
          const livePrediction = predictions.find((item) => item.lines?.some((line) => line.ticker === targetTicker));
          const savedRung = (record.ladderLines || []).find((item) => item.ticker === targetTicker);
          // A Dashboard record is durable review data. It must remain updateable
          // even when its market has rolled out of the current AI Predictions feed.
          const prediction = livePrediction || {
            key: 'saved-record-' + record.id,
            event: record.event || record.matchup || '',
            team: record.team || '',
            league: record.league || '',
            occurrenceTime: record.occurrenceTime || record.gameTime || record.eventTime || null,
            gameTime: record.gameTime || record.occurrenceTime || record.eventTime || null,
            closeTime: record.closeTime || null,
            lines: [],
          };
          let line = livePrediction?.lines?.find((item) => item.ticker === targetTicker) || savedRung || {
            ticker: record.ticker, line: record.line ?? record.marketLine,
            yesAsk: record.yesAsk, noAsk: record.noAsk,
          };
          const league = leagueFor(prediction) || String(record.league || '').toUpperCase();
          const gameTime = prediction.occurrenceTime || prediction.gameTime;
          const opponent = eventOpponent(markets, prediction.event, prediction.team) || record.opponent || '';
          if (!league || !prediction.team || !opponent) throw new Error('Could not identify the selected matchup and opponent from the saved Dashboard record.');
          const params = { league, team: prediction.team, opponent, season: new Date().getFullYear(), seasonType: '2' };
          const statsKey = teamStatsCacheKey({ ...params, season: league === 'MLB' ? gameTime : params.season });
          let statsEntry = await getCachedTeamStats(root, statsKey, league === 'MLB' ? 60 * 60 * 1000 : undefined);
          if (!statsEntry) {
            const rawStats = league === 'MLB'
              ? await fetchMLBTeamStatistics({ team: prediction.team, opponent, gameTime })
              : normalizeStats(await fetchTeamStatistics(params), prediction.team, opponent);
            statsEntry = await setCachedTeamStats(root, statsKey, rawStats);
          }
          const stats = statsEntry?.data;
          if (!stats?.team || !stats?.opponent) throw new Error('Current team and opponent statistics are not available for this matchup.');
          const side = targetSide;
          // Review analyzes only the selected rung. Update reanalyzes the full ladder.
          // Final Interrogation is scoped to the selected ticker for Review, and every rung for Update.
          const freshMarkets = await fetchSportsMarkets();
          const ladderSource = livePrediction?.lines?.length
            ? livePrediction.lines
            : (Array.isArray(record.ladderLines) && record.ladderLines.length ? record.ladderLines : [line]);
          const refreshedLadderMarkets = ladderSource.map((rung) => {
            const quote = freshMarkets.find((item) => item.ticker === rung.ticker);
            return {
              ticker: rung.ticker,
              title: prediction.team + ' over ' + rung.line + (league === 'MLB' ? ' runs' : ' points'),
              league, team: prediction.team, opponent: stats.opponent?.name || '',
              line: rung.line,
              yesAsk: Number(quote?.yesAsk ?? rung.yesAsk),
              noAsk: Number(quote?.noAsk ?? rung.noAsk),
              closeTime: prediction.closeTime || record.closeTime || null,
              gameTime: prediction.occurrenceTime || prediction.gameTime || null,
            };
          });
          const selectedRungMarket = refreshedLadderMarkets.find((item) => item.ticker === targetTicker);
          const marketsToAnalyze = fullLadderUpdate ? refreshedLadderMarkets : [selectedRungMarket].filter(Boolean);
          if (!marketsToAnalyze.length) throw new Error('The selected Dashboard rung is missing from the saved ladder.');
          const ladderRequest = {
            predictionKey: prediction.key,
            league, team: prediction.team, opponent: stats.opponent?.name || '',
            closeTime: prediction.closeTime || record.closeTime || null,
            gameTime: prediction.occurrenceTime || prediction.gameTime || null,
            markets: marketsToAnalyze,
            teamStats: { ...stats.team, modelInputs: stats.modelInputs, recentGames: stats.recentGames, dataQuality: stats.dataQuality },
            opponentStats: stats.opponent,
            context: league === 'MLB'
              ? { source: stats.provider, season: stats.season, statisticsFetchedAt: stats.fetchedAt, mlb: { weather: stats.weather, schedule: stats.schedule, modelInputs: stats.modelInputs, dataQuality: stats.dataQuality } }
              : { source: 'ESPN', season: stats.season, seasonType: stats.seasonType, statisticsFetchedAt: stats.fetchedAt },
          };
          setProgress((fullLadderUpdate ? 'Updating complete ladder · ' : 'Reviewing selected line · ') + prediction.team + ' · ' + (fullLadderUpdate ? refreshedLadderMarkets.length + ' lines' : line.line));
          setBatchStatus({ phase: 'analysis-internet', message: fullLadderUpdate ? 'OpenAI is reanalyzing every rung in the selected matchup ladder.' : 'OpenAI is analyzing only the selected Dashboard rung.', batch: 1, total: 1, ladders: 1, lines: marketsToAnalyze.length });
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: (fullLadderUpdate ? 'FULL-LADDER UPDATE' : 'SINGLE-LINE REVIEW') + ' · matchup=' + prediction.team + ' vs ' + opponent + ' · analyzed lines=' + marketsToAnalyze.length }]);
          const ladderResponse = await analyzeMarketBatch([ladderRequest]);
          const ladderAnalysisByTicker = new Map();
          for (const rungMarket of marketsToAnalyze) {
            const rungAnalysis = ladderResponse.get(rungMarket.ticker);
            if (!rungAnalysis?.prediction) throw new Error('Complete ladder analysis omitted ' + rungMarket.ticker + '. No partial ladder update was saved.');
            ladderAnalysisByTicker.set(rungMarket.ticker, rungAnalysis);
            await setCachedAnalysis(root, analysisKey(rungMarket, stats), rungAnalysis);
          }
          const refreshedLadderLines = refreshedLadderMarkets.map((rungMarket) => {
            const prior = ladderSource.find((item) => item.ticker === rungMarket.ticker) || {};
            const rungAnalysis = ladderAnalysisByTicker.get(rungMarket.ticker);
            if (!rungAnalysis?.prediction) return { ...prior, ...rungMarket };
            const yesProbability = Number(rungAnalysis.prediction.probabilityYes);
            return {
              ...prior, ...rungMarket,
              modelProbabilityYes: Number.isFinite(yesProbability) && yesProbability >= 0 && yesProbability <= 1 ? yesProbability : null,
              modelAnalysis: rungAnalysis,
            };
          });
          const selectedAnalysis = ladderAnalysisByTicker.get(targetTicker);
          line = refreshedLadderLines.find((item) => item.ticker === targetTicker) || line;
          if (!selectedAnalysis?.prediction) throw new Error('The selected rung did not return a valid model probability.');

          const confirmedReturns = confirmedWalletReturns(await readSeasonTrades(root, seasonProfile));
          const condition = activeWorthCondition(seasonProfile, confirmedReturns);
          const mode = seasonProfile.strategiesByWorthCondition?.[condition] || seasonProfile.selectionStrategy || 'standard';
          const risk = seasonProfile.riskByWorthCondition?.[condition] || seasonProfile.riskPreference || 'probability';
          const gates = { standard: { probability: 0.76, payout: 1.34 }, value: { probability: 0.70, payout: 1.51 }, highroller: { probability: 0.61, payout: 1.67 } };
          const gate = { ...(gates[mode] || gates.standard) };
          if (risk === 'probability') gate.payout = 1.20;
          if (risk === 'value') gate.probability = Math.max(0.5, gate.probability - 0.06);

          // A Review interrogates only the selected rung. Update interrogates
          // every rung and persists an independent Final Interrogation per rung.
          const reviewTargets = fullLadderUpdate
            ? refreshedLadderLines
            : [line];
          const reviewedByTicker = new Map();
          for (let index = 0; index < reviewTargets.length; index += 1) {
            const rung = reviewTargets[index];
            const rungAnalysis = ladderAnalysisByTicker.get(rung.ticker) || rung.modelAnalysis;
            const yesProbability = Number(rungAnalysis?.prediction?.probabilityYes);
            if (!Number.isFinite(yesProbability) || yesProbability < 0 || yesProbability > 1) {
              throw new Error('No valid refreshed model probability was available for rung ' + rung.ticker + '.');
            }
            const sideProbability = side === 'NO' ? 1 - yesProbability : yesProbability;
            const rungFreshMarket = freshMarkets.find((item) => item.ticker === rung.ticker) || null;
            const rungYesAsk = Number(rungFreshMarket?.yesAsk ?? rung.yesAsk);
            const rungNoAsk = Number(rungFreshMarket?.noAsk ?? rung.noAsk);
            const selectedAsk = side === 'NO' ? rungNoAsk : rungYesAsk;
            const storedSelectedPrice = rung.ticker === targetTicker ? Number(record.price) / 100 : NaN;
            const rungAsk = Number.isFinite(selectedAsk) && selectedAsk > 0 && selectedAsk < 1
              ? selectedAsk
              : Number.isFinite(storedSelectedPrice) && storedSelectedPrice > 0 && storedSelectedPrice < 1
                ? storedSelectedPrice
                : askFor(rung, side);
            if (rungAsk == null || rungAsk <= 0 || rungAsk >= 1) {
              throw new Error('Rung ' + rung.ticker + ' has no valid executable price. The ladder update was not saved.');
            }
            const rungMarket = {
              ticker: rung.ticker,
              title: prediction.team + ' over ' + rung.line + (league === 'MLB' ? ' runs' : ' points'),
              league, team: prediction.team, opponent: stats.opponent.name || '',
              line: rung.line, yesAsk: rungYesAsk, noAsk: rungNoAsk,
              closeTime: prediction.closeTime || record.closeTime || null,
              gameTime: prediction.occurrenceTime || prediction.gameTime || null,
            };
            const candidate = {
              predictionKey: prediction.key, ticker: rung.ticker, event: prediction.event,
              team: prediction.team, league, line: rung.line, side,
              probability: sideProbability, ask: rungAsk,
              payoutMultiple: 1 / rungAsk, edge: sideProbability - rungAsk,
              strategy: seasonProfile.selectionStrategy || seasonProfile.strategy || 'standard',
              risk: seasonProfile.riskPreference || 'probability',
            };
            setProgress((fullLadderUpdate ? 'Final interrogation · rung ' + (index + 1) + '/' + reviewTargets.length + ' · ' : 'Final interrogation · ') + prediction.team + ' · ' + side + ' ' + rung.line);
            const rungReview = await finalInterrogateCandidate({
              candidate, market: rungMarket,
              teamStats: { ...stats.team, modelInputs: stats.modelInputs, recentGames: stats.recentGames, dataQuality: stats.dataQuality },
              opponentStats: stats.opponent,
              baselinePrediction: { probabilityYes: yesProbability },
              pieceInstruction: piecePrompt || seasonProfile.piecePrompt || '',
              season: stats.season || new Date().getFullYear(),
              root,
              forceRefresh: true,
            });
            let rungVerdict = rungReview.verdict || 'REVIEW';
            const finalProbabilityRaw = rungReview?.interrogation?.probabilityYes;
            const finalProbabilityValue = finalProbabilityRaw == null ? NaN : Number(finalProbabilityRaw);
            const finalProbabilityEvaluated = Number.isFinite(finalProbabilityValue) && finalProbabilityValue >= 0 && finalProbabilityValue <= 1;
            if (finalProbabilityRaw != null && !finalProbabilityEvaluated) {
              throw new Error('Final Interrogation returned an invalid probability for rung ' + rung.ticker + '.');
            }
            const finalProbability = finalProbabilityEvaluated ? finalProbabilityValue : yesProbability;
            const finalSideProbability = side === 'YES' ? finalProbability : 1 - finalProbability;
            if (rungVerdict === 'KEEP' && finalSideProbability < (league === 'MLB' ? 0.90 : gate.probability)) rungVerdict = 'REJECT';
            if (rungVerdict === 'KEEP' && finalSideProbability <= rungAsk) rungVerdict = 'REJECT';
            if (rungVerdict === 'KEEP' && league !== 'MLB' && candidate.payoutMultiple < probabilityAdjustedPayoutFloor(gate.payout, finalSideProbability)) rungVerdict = 'REJECT';
            if (rungVerdict === 'KEEP' && !['A', 'B'].includes(rungReview?.interrogation?.matchupGrade)) rungVerdict = 'REJECT';
            const interrogatedAt = new Date().toISOString();
            reviewedByTicker.set(rung.ticker, {
              review: rungReview, verdict: rungVerdict, probability: sideProbability,
              ask: rungAsk, finalProbability, finalProbabilityEvaluated,
              finalSideProbability, interrogatedAt,
              yesAsk: Number.isFinite(rungYesAsk) && rungYesAsk > 0 && rungYesAsk < 1 ? rungYesAsk : rung.yesAsk,
              noAsk: Number.isFinite(rungNoAsk) && rungNoAsk > 0 && rungNoAsk < 1 ? rungNoAsk : rung.noAsk,
              market: rungMarket,
            });
          }

          const reviewedLadderLines = refreshedLadderLines.map((rung) => {
            const result = reviewedByTicker.get(rung.ticker);
            if (!result) return rung;
            return {
              ...rung,
              finalInterrogatedAt: result.interrogatedAt,
              singleLineAnalyzedAt: result.interrogatedAt,
              placementReviewCleared: true,
              placementReviewClearedAt: result.interrogatedAt,
              finalVerdict: result.verdict,
              finalSideProbability: result.finalProbabilityEvaluated ? result.finalSideProbability : null,
              finalProbabilityYes: result.finalProbabilityEvaluated ? result.finalProbability : null,
              finalProbabilityEvaluated: result.finalProbabilityEvaluated,
              initialFinalProbabilityYes: rung.initialFinalProbabilityYes ?? (result.finalProbabilityEvaluated ? result.finalProbability : null),
              initialFinalSideProbability: rung.initialFinalSideProbability ?? (result.finalProbabilityEvaluated ? result.finalSideProbability : null),
              initialProbabilityCapturedAt: rung.initialProbabilityCapturedAt || (result.finalProbabilityEvaluated ? result.interrogatedAt : null),
              finalInterrogation: { ...result.review, interrogatedAt: result.interrogatedAt, completedAt: result.interrogatedAt, timestamp: result.interrogatedAt },
            };
          });
          const selectedResult = reviewedByTicker.get(targetTicker);
          if (!selectedResult) throw new Error('The selected rung did not complete Final Interrogation.');
          const selectedReviewedRung = reviewedLadderLines.find((rung) => rung.ticker === targetTicker) || {};
          const review = selectedResult.review;
          const verdict = selectedResult.verdict;
          const probability = selectedResult.probability;
          const ask = selectedResult.ask;
          const finalProbability = selectedResult.finalProbability;
          const finalProbabilityEvaluated = selectedResult.finalProbabilityEvaluated;
          const finalSideProbability = selectedResult.finalSideProbability;
          const freshMarket = freshMarkets.find((item) => item.ticker === targetTicker) || null;
          const liveYesAsk = selectedResult.yesAsk;
          const liveNoAsk = selectedResult.noAsk;
          const analyzedAt = selectedResult.interrogatedAt;
          const updateCompletedAt = new Date().toISOString();
          const updated = await updateQualifiedCandidate(root, record.id, {
            finalVerdict: verdict, finalProbabilityYes: finalProbabilityEvaluated ? finalProbability : null,
            finalProbabilityEvaluated,
            initialFinalProbabilityYes: selectedReviewedRung.initialFinalProbabilityYes ?? (record.ticker === targetTicker ? record.initialFinalProbabilityYes : null) ?? (finalProbabilityEvaluated ? finalProbability : null),
            initialFinalSideProbability: selectedReviewedRung.initialFinalSideProbability ?? (record.ticker === targetTicker ? record.initialFinalSideProbability : null) ?? (finalProbabilityEvaluated ? finalSideProbability : null),
            initialProbabilityCapturedAt: selectedReviewedRung.initialProbabilityCapturedAt || (record.ticker === targetTicker ? record.initialProbabilityCapturedAt : null) || (finalProbabilityEvaluated ? analyzedAt : null),
            finalSideProbability: finalProbabilityEvaluated ? finalSideProbability : null,
            finalEdge: finalProbabilityEvaluated ? finalSideProbability - ask : null,
            ticker: targetTicker, line: line.line, side,
            market: prediction.team + ' over ' + line.line + (league === 'MLB' ? ' runs' : ' pts'),
            finalInterrogation: { ...review, interrogatedAt: analyzedAt, completedAt: analyzedAt, timestamp: analyzedAt },
            finalInterrogatedAt: analyzedAt, singleLineAnalyzedAt: analyzedAt, updatedAt: updateCompletedAt,
            analysisBlocked: false, placementReviewCleared: true, placementReviewClearedAt: analyzedAt,
            ladderLines: reviewedLadderLines,
            baselineAnalysis: selectedAnalysis?.prediction || null,
            status: 'qualified-' + String(verdict).toLowerCase(),
            modelProbability: probability, marketProbability: ask, edge: probability - ask,
            price: Math.round(ask * 100),
            yesAsk: liveYesAsk ?? record.yesAsk ?? null,
            noAsk: liveNoAsk ?? record.noAsk ?? null,
            yesBid: Number.isFinite(Number(freshMarket?.yesBid)) ? Number(freshMarket.yesBid) : record.yesBid ?? null,
            noBid: Number.isFinite(Number(freshMarket?.noBid)) ? Number(freshMarket.noBid) : record.noBid ?? null,
            quoteUpdatedAt: updateCompletedAt,
            payoutMultiple: 1 / ask,
          });
          if (!updated) throw new Error('The review record could not be updated in metadata.');
          const interrogationForLog = review?.interrogation || {};
          const diagnostic = {
            mode: fullLadderUpdate ? 'full-ladder-update' : 'single-line', ticker: targetTicker, matchup: record.matchup || record.event || '',
            line: record.line ?? record.marketLine ?? null, side, verdict,
            baselineProbability: probability, finalProbability: finalProbabilityEvaluated ? finalProbability : null,
            probabilityEvaluated: finalProbabilityEvaluated, ask, payoutMultiple: ask > 0 ? 1 / ask : null,
            matchupGrade: interrogationForLog.matchupGrade || null,
            summary: interrogationForLog.summary || interrogationForLog.verdictReason || interrogationForLog.reason || '',
            reasoning: interrogationForLog.reasoning || [], risks: interrogationForLog.risks || [],
            missingData: interrogationForLog.missingData || [], scoreboard: interrogationForLog.scoreboard || null,
            injuryContext: interrogationForLog.injuryContext || interrogationForLog.injuryImpact || null,
            opponentStrengthPercentile: interrogationForLog.opponentStrengthPercentile ?? null,
            motivationAdjustmentPoints: interrogationForLog.motivationAdjustmentPoints ?? null,
            audit: review?.audit || null,
          };
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: (fullLadderUpdate ? 'FULL LADDER FINAL INTERROGATIONS · ' : 'FINAL INTERROGATION · ') + JSON.stringify({ ...diagnostic, ladderResults: fullLadderUpdate ? [...reviewedByTicker.entries()].map(([ticker, result]) => ({ ticker, verdict: result.verdict, interrogatedAt: result.interrogatedAt, probability: result.finalProbabilityEvaluated ? result.finalSideProbability : null })) : undefined }) }]);
          onActivity?.(fullLadderUpdate ? 'FULL_LADDER_UPDATE' : 'SINGLE_LINE_ANALYSIS', (fullLadderUpdate ? 'Full ladder updated · ' : 'Selected line reviewed · ') + targetTicker + ' ' + side + ' · verdict=' + verdict);
          setProgress((fullLadderUpdate ? 'Full ladder update' : 'Single-line review') + ' complete · ' + (fullLadderUpdate ? reviewedLadderLines.length + ' ladder lines model-analyzed and final-interrogated' : '1 selected line model-analyzed and final-interrogated') + '.');
          setBatchStatus({ phase: 'complete', message: (fullLadderUpdate ? 'Full ladder model analysis and Final Interrogation' : 'Selected-line model analysis and Final Interrogation') + ' saved.', batch: 1, total: 1, ladders: 1, lines: marketsToAnalyze.length });
          finishScan({ profileId: seasonProfile.id, selected: false, targetRecordId: record.id, postAction: scanRequest.postAction || { type: 'default' }, reason: 'single-line-analysis-complete' });
        } catch (error) {
          const failureMessage = error.message || (fullLadderUpdate ? 'Full ladder update failed' : 'Single-line final interrogation failed');
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'FINAL INTERROGATION FAILED · mode=' + (fullLadderUpdate ? 'full-ladder-update' : 'single-line') + ' · ticker=' + (record?.ticker || scanRequest.targetTicker || 'unknown') + ' · side=' + (record?.side || scanRequest.targetSide || 'unknown') + ' · error=' + failureMessage }]);
          setError(failureMessage);
          setBatchStatus({ phase: 'error', message: failureMessage, batch: 0, total: 0, ladders: 0, lines: 0 });
          finishScan({ profileId: seasonProfile.id, selected: false, targetRecordId: scanRequest.targetRecordId, postAction: scanRequest.postAction || { type: 'default' }, reason: 'single-line-analysis-failed' });
        } finally { setBusy(false); }
      })();
      return;
    }
    (async () => {
      setError('');
      setProgress('Start next week: scanning upcoming games and every slider line…');
      const selected = {};
      const orderedPredictions = [...predictions].sort((a, b) => {
        const at = Date.parse(a.occurrenceTime || a.gameTime || '') || Infinity;
        const bt = Date.parse(b.occurrenceTime || b.gameTime || '') || Infinity;
        return at - bt;
      });
      const confirmedReturns = confirmedWalletReturns(await readSeasonTrades(root, seasonProfile));
      const worthCondition = activeWorthCondition(seasonProfile, confirmedReturns);
      const mode = seasonProfile.strategiesByWorthCondition?.[worthCondition] || (seasonProfile.selectionStrategy && seasonProfile.selectionStrategy !== 'baseball-no' ? seasonProfile.selectionStrategy : '');
      const risk = seasonProfile.riskByWorthCondition?.[worthCondition] || '';
      const baseballEnabled = seasonProfile.baseballNoStrategy === true || seasonProfile.selectionStrategy === 'baseball-no';
      const gates = { standard: { probability: 0.76, payout: 1.34 }, value: { probability: 0.70, payout: 1.51 }, highroller: { probability: 0.61, payout: 1.67 } };
      if (!mode || !risk) { setProgress('Piece is not ready for play: configure strategy and risk for its current worth condition.'); updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'SCAN STOPPED · strategy or risk is not configured for ' + worthCondition }]); finishScan({ profileId: seasonProfile.id, autoPlay: scanRequest?.autoPlay === true, selected: false, reason: 'strategy-not-configured' }); return; }
      const gate = { ...(gates[mode] || gates.standard) };
      if (risk === 'probability') { gate.payout = 1.20; }
      if (risk === 'value') { gate.probability = Math.max(0.5, gate.probability - 0.06); }
      const moneylineProbabilityFloor = 0.95;
      let scannedLines = 0;
      let evaluatedSides = 0;
      const selectionList = [];
      const analysisByTicker = new Map();
      const scannedTickers = new Set();
      const qualifies = (p, line, analysis, side, stats) => {
        const probability = probabilityFor(analysis, side);
        const ask = askFor(line, side);
        const payout = ask > 0 ? 1 / ask : 0;
        const adjustedPayoutFloor = probabilityAdjustedPayoutFloor(gate.payout, probability);
        if (probability == null || ask == null) return null;
        if (leagueFor(p) === 'MLB') {
          if (!baseballEnabled || side !== 'NO' || analysis.mlbEligibility?.eligible !== true || probability < 0.90) return null;
        } else {
          // NFL NO candidates need a weather-aware final review before the
          // ordinary probability floor is enforced. Strong wind/precipitation
          // and a confirmed unavailable selected-team QB can materially raise
          // NO probability; do not discard those rungs on baseline probability.
          const nflNoWeatherReview = leagueFor(p) === 'NFL' && side === 'NO';
          const defensiveReviewCeiling = probability + (nflNoWeatherReview ? 0.30 : 0);
          // Value/high-roller gates describe the selected team's offensive
          // profile. They must not suppress an NFL NO review, which is being
          // considered specifically for defensive/weather-driven probability.
          if (!nflNoWeatherReview && mode === 'value' && !pieceQuotaFilled) return null;
          if (!nflNoWeatherReview && mode === 'value') {
            const knownPPG = Math.min(Number(stats.team?.pointsPerGame) || Infinity, Number(stats.team?.recent5PPG) || Number(stats.team?.pointsPerGame) || Infinity);
            if (!Number.isFinite(knownPPG) || Number(line.line) > knownPPG * 0.9) return null;
          }
          if (!nflNoWeatherReview && mode === 'highroller') {
            const teamPPG = Number(stats.team?.pointsPerGame) || 0;
            const opponentPA = Number(stats.opponent?.pointsAllowedPerGame) || 0;
            const shootout = leagueFor(p) === 'NFL' ? teamPPG >= 22 && opponentPA >= 22
              : leagueFor(p) === 'NBA' ? teamPPG >= 110 && opponentPA >= 110 : false;
            if (!shootout) return null;
          }
          if ((!nflNoWeatherReview && probability < gate.probability) ||
              (nflNoWeatherReview && defensiveReviewCeiling < gate.probability) ||
              payout < adjustedPayoutFloor) return null;
        }
        const edge = probability - ask;
        const defensiveReviewEdge = leagueFor(p) === 'NFL' && side === 'NO' && probability + 0.30 - ask > 0;
        if (edge <= 0 && !defensiveReviewEdge) return null;
        return {
          predictionKey: p.key, index: p.lines.findIndex((item) => item.ticker === line.ticker),
          ticker: line.ticker, event: p.event, team: p.team, league: p.league,
          line: line.line, side, probability, ask, payoutMultiple: payout, edge,
          strategy: mode, risk, qualifiedAt: new Date().toISOString(),
        };
      };
      setBatchStatus({ phase: 'qualifying', message: 'Scanning cached model probabilities and current asks to locate qualifying matches.', batch: 0, total: orderedPredictions.length, ladders: orderedPredictions.length, lines: 0 });
      setProgress('Locating qualifying matches across ' + orderedPredictions.length + ' prediction ladders…');
      for (const p of orderedPredictions) {
        const gameTime = p.occurrenceTime || p.gameTime;
        if (gameTime && Number.isFinite(Date.parse(gameTime)) && Date.parse(gameTime) <= Date.now()) continue;
        const stats = statsByKey[p.key];
        if (!stats) continue;
        const isBaseball = leagueFor(p) === 'MLB';
        if (isBaseball && !baseballEnabled) continue;

        // Pass 1: YES travels from the low end of the ladder to the high end.
        // Pass 2: NO starts at the opposite end and travels back toward the low end.
        const sidePasses = isBaseball
          ? [{ side: 'NO', indices: scanLineIndices(p.lines, 'NO', leagueFor(p)) }]
          : [
              { side: 'YES', indices: scanLineIndices(p.lines, 'YES', leagueFor(p)) },
              { side: 'NO', indices: scanLineIndices(p.lines, 'NO', leagueFor(p)) },
            ];
        for (const pass of sidePasses) {
          for (const lineIndex of pass.indices) {
            const line = p.lines[lineIndex];
            setSliderIdx((old) => ({ ...old, [p.key]: lineIndex }));
            setSideByKey((old) => ({ ...old, [p.key]: pass.side }));
            setProgress('Scanning ' + p.team + ' · ' + pass.side + ' · line ' + line.line + ' · ' + (pass.side === 'YES' ? 'left to right' : 'right to left'));
            let analysis = analysisByTicker.get(line.ticker);
            if (!analysis) {
              analysis = analyses[line.ticker] || null;
              if (analysis) analysisByTicker.set(line.ticker, analysis);
            }
            if (!scannedTickers.has(line.ticker)) { scannedTickers.add(line.ticker); scannedLines += 1; }
            evaluatedSides += 1;
            // Report every rung with the live model probability, payout, and
            // both strategy floors. Payout failure does not stop the pass.
            // YES scans left-to-right; NO scans right-to-left.
            const probability = analysis?.prediction ? probabilityFor(analysis, pass.side) : null;
            const ask = askFor(line, pass.side);
            const payout = ask > 0 ? 1 / ask : null;
            const probabilityFloor = isBaseball ? 0.90 : gate.probability;
            const payoutFloor = isBaseball ? null : probabilityAdjustedPayoutFloor(gate.payout, probability);
            const probabilityText = probability == null ? 'n/a' : (probability * 100).toFixed(1) + '%';
            const payoutText = payout == null ? 'n/a' : payout.toFixed(2) + 'x';
            const floorsText = 'probability floor=' + (probabilityFloor * 100).toFixed(1) + '% · payout floor=' + (payoutFloor == null ? 'N/A (MLB)' : '≥' + payoutFloor.toFixed(2) + 'x');
            if (!analysis?.prediction) {
              updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'LINE CHECK · ' + p.team + ' · ' + pass.side + ' ' + line.line + ' · probability=n/a · payout=' + payoutText + ' · ' + floorsText + ' · result=analysis unavailable; continuing.' }]);
              continue;
            }
            const nflNoWeatherReview = leagueFor(p) === 'NFL' && pass.side === 'NO';
            if (probability != null && probability < probabilityFloor && !nflNoWeatherReview) {
              updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'LINE CHECK · ' + p.team + ' · ' + pass.side + ' ' + line.line + ' · probability=' + probabilityText + ' · payout=' + payoutText + ' · ' + floorsText + ' · result=STOP: probability below floor.' }]);
              updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'PASS STOP · ' + p.team + ' · ' + pass.side + ' · line ' + line.line + ' probability=' + probabilityText + ' fell below floor=' + (probabilityFloor * 100).toFixed(1) + '%. Stopping this direction and moving to the next side or ladder.' }]);
              break;
            }
            const candidate = qualifies(p, line, analysis, pass.side, stats);
            // Money-Line Records have a strategy-independent override: non-MLB rungs
            // above 95% model probability and above 1.10x payout are recorded
            // even when the selected strategy's own payout floor is not met.
            const moneylineRecordCandidate = !isBaseball && probability != null && probability > moneylineProbabilityFloor && payout != null && payout > 1.10
              ? { predictionKey: p.key, index: p.lines.findIndex((item) => item.ticker === line.ticker), ticker: line.ticker, event: p.event, team: p.team, league: p.league, line: line.line, side: pass.side, probability, ask, payoutMultiple: payout, edge: ask != null ? probability - ask : null, strategy: mode, risk, marketType: 'moneyline-record', qualifiedAt: new Date().toISOString() }
              : null;
            const payoutPass = isBaseball || (payout != null && payout >= gate.payout);
            const probabilityPass = probability != null && probability >= probabilityFloor;
            const lineResult = moneylineRecordCandidate ? 'MONEY-LINE RECORD · model probability ≥90% (payout and market ask do not block recording)'
              : candidate ? (nflNoWeatherReview && probability < probabilityFloor ? 'QUALIFIED FOR WEATHER-AWARE NO REVIEW (baseline below floor; final weather/QB adjustment pending)' : 'QUALIFIED')
              : ask == null ? 'ask unavailable'
              : !probabilityPass ? 'probability below floor'
              : !payoutPass ? 'payout below minimum; continuing scan'
              : leagueFor(p) === 'MLB' && !baseballEnabled ? 'baseball NO strategy disabled'
              : leagueFor(p) === 'MLB' && (pass.side !== 'NO' || analysis.mlbEligibility?.eligible !== true) ? 'MLB eligibility/side check failed'
              : mode === 'value' && !pieceQuotaFilled ? 'value quota not filled'
              : mode === 'value' && Number(line.line) > Math.min(Number(stats.team?.pointsPerGame) || Infinity, Number(stats.team?.recent5PPG) || Number(stats.team?.pointsPerGame) || Infinity) * 0.9 ? 'line is not at least 10% below scoring average'
              : mode === 'highroller' && !((leagueFor(p) === 'NFL' && Number(stats.team?.pointsPerGame) >= 22 && Number(stats.opponent?.pointsAllowedPerGame) >= 22) || (leagueFor(p) === 'NBA' && Number(stats.team?.pointsPerGame) >= 110 && Number(stats.opponent?.pointsAllowedPerGame) >= 110)) ? 'highroller shootout screen failed'
              : probability <= ask ? 'model edge is not above market ask'
              : 'strategy filter rejected candidate';
            updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'LINE CHECK · ' + p.team + ' · ' + pass.side + ' ' + line.line + ' · probability=' + probabilityText + ' · payout=' + payoutText + ' · ' + floorsText + ' · result=' + lineResult + (ask == null ? ' · ask unavailable' : ' · ask=' + (ask * 100).toFixed(1) + '¢') }]);
            if (candidate || moneylineRecordCandidate) {
              const selectedCandidate = moneylineRecordCandidate || candidate;
              selectionList.push(selectedCandidate);
              updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: (moneylineRecordCandidate ? 'MONEY-LINE RECORD CANDIDATE' : 'QUALIFIED') + ' · ' + p.team + ' · ' + pass.side + ' ' + line.line + ' · probability=' + Math.round(selectedCandidate.probability * 100) + '% · ask=' + Math.round(selectedCandidate.ask * 100) + '¢ · payout=' + selectedCandidate.payoutMultiple.toFixed(2) + 'x · final historical-score interrogation pending.' }]);
            }
          }
        }
      }

      // Final interrogation is a separate post-qualification challenge. The
      // scanner's existing gates above remain untouched. Every qualified choice
      // is interrogated and written to Records/Prediction History before ranking.
      const uniqueQualifiedCandidates = [...selectionList];
      if (uniqueQualifiedCandidates.length) {
        setBatchStatus({ phase: 'interrogation', message: 'Qualifying matches found. Final interrogation is checking matchup quality, injuries, game status, and risk.', batch: 0, total: uniqueQualifiedCandidates.length, ladders: uniqueQualifiedCandidates.length, lines: scannedLines });
        setProgress('Final interrogation · verifying ' + uniqueQualifiedCandidates.length + ' qualified candidate(s)…');
      } else {
        setBatchStatus({ phase: 'complete', message: 'No matches passed the strategy probability, payout, and edge filters.', batch: 0, total: 0, ladders: 0, lines: scannedLines });
        setProgress('Qualification scan complete · no matches met all configured requirements.');
      }
      const interrogatedCandidates = [];
      // Never reuse a prior scan's matchup verdict: kickoff, current asks, and
      // late-market selling conditions must be checked from the current refresh.
      let interrogationIndex = 0;
      for (const candidate of uniqueQualifiedCandidates) {
        interrogationIndex += 1;
        setBatchStatus({ phase: 'interrogation', message: 'Final interrogation ' + interrogationIndex + ' / ' + uniqueQualifiedCandidates.length + ' · ' + candidate.team + ' ' + candidate.side + ' ' + candidate.line + '.', batch: interrogationIndex, total: uniqueQualifiedCandidates.length, ladders: uniqueQualifiedCandidates.length, lines: scannedLines });
        setProgress('Final interrogation ' + interrogationIndex + ' / ' + uniqueQualifiedCandidates.length + ' · ' + candidate.team + ' ' + candidate.side + ' ' + candidate.line);
        const prediction = orderedPredictions.find((item) => item.key === candidate.predictionKey);
        const line = prediction?.lines?.find((item) => item.ticker === candidate.ticker);
        const stats = statsByKey[candidate.predictionKey];
        const baseline = analysisByTicker.get(candidate.ticker) || analyses[candidate.ticker];
        let review = null;
        let verdict = 'REVIEW';
        let finalProbability = Number(baseline?.prediction?.probabilityYes);
        if (!Number.isFinite(finalProbability) || finalProbability < 0 || finalProbability > 1) finalProbability = candidate.side === 'YES' ? candidate.probability : 1 - candidate.probability;
        let reviewError = '';
        try {
          if (!prediction || !line || !stats || !baseline?.prediction) throw new Error('Candidate context or baseline analysis is missing.');
          const league = leagueFor(prediction);
          const market = {
            ticker: candidate.ticker,
            title: prediction.team + ' over ' + line.line + (league === 'MLB' ? ' runs' : ' points'),
            league, team: prediction.team, opponent: stats.opponent?.name || '',
            line: line.line, yesAsk: line.yesAsk, noAsk: line.noAsk,
            closeTime: prediction.closeTime || null,
            expectedExpiration: prediction.expectedExpiration || null,
            occurrenceTime: prediction.occurrenceTime || prediction.gameTime || null,
            gameTime: prediction.occurrenceTime || prediction.gameTime || null,
            marketStatus: ['open', 'active', 'closed', 'settled', 'final', 'suspended'].includes(String(prediction.status || '').toLowerCase()) ? prediction.status : '',
          };
          // The matchup-level eligible review and motivation adjustment are shared
          // across this entire ladder; each rung retains its own baseline and ask checks.
          review = await finalInterrogateCandidate({
            candidate, market,
            teamStats: { ...stats.team, modelInputs: stats.modelInputs, recentGames: stats.recentGames, dataQuality: stats.dataQuality },
            opponentStats: stats.opponent,
            baselinePrediction: baseline.prediction,
            pieceInstruction: piecePrompt || seasonProfile.piecePrompt || '',
            season: stats.season || new Date().getFullYear(),
            root,
          });
          verdict = review.verdict;
          const finalProbabilityRaw = review.interrogation.probabilityYes;
          const finalProbabilityValue = finalProbabilityRaw == null ? NaN : Number(finalProbabilityRaw);
          if (finalProbabilityRaw != null && (!Number.isFinite(finalProbabilityValue) || finalProbabilityValue < 0 || finalProbabilityValue > 1)) throw new Error('Final interrogation returned an invalid probability.');
          finalProbability = Number.isFinite(finalProbabilityValue) ? finalProbabilityValue : Number(baseline?.prediction?.probabilityYes);
          review.interrogation.probabilityEvaluated = Number.isFinite(finalProbabilityValue);
        } catch (error) {
          reviewError = error.message || String(error);
          review = { verdict: 'REVIEW', interrogation: { verdict: 'REVIEW', reasoning: ['Final interrogation could not complete.'], missingData: [reviewError] }, error: reviewError };
          verdict = 'REVIEW';
        }
        const sideProbability = candidate.side === 'YES' ? finalProbability : 1 - finalProbability;
        if (review?.interrogation?.probabilityEvaluated === true && (review?.audit?.baseProbabilityYes != null || review?.interrogation?.baseProbabilityYes != null)) {
          setFinalProbabilities((old) => ({ ...old, [candidate.ticker]: { probabilityYes: finalProbability, baselineProbabilityYes: Number(baseline?.prediction?.probabilityYes), motivationAdjustmentPoints: Number(review?.interrogation?.motivationAdjustmentPoints) || 0, startingQbAvailable: review?.interrogation?.startingQbAvailable ?? null, startingQbRationale: review?.interrogation?.startingQbRationale || '' } }));
        }
        const finalProbabilityFloor = candidate.marketType === 'moneyline-record' ? 0.95 : (String(candidate.league).toUpperCase() === 'MLB' ? 0.90 : gate.probability);
        if (verdict === 'KEEP' && sideProbability < finalProbabilityFloor) {
          verdict = 'REJECT';
          if (review?.interrogation) review.interrogation.risks = [...(review.interrogation.risks || []), 'Final matchup probability fell below the piece strategy probability floor (' + (finalProbabilityFloor * 100).toFixed(1) + '%).'];
        }
        if (verdict === 'KEEP' && sideProbability <= candidate.ask) {
          verdict = 'REJECT';
          if (review?.interrogation) review.interrogation.risks = [...(review.interrogation.risks || []), 'Final matchup probability no longer exceeds the current executable ask.'];
        }
        if (verdict === 'KEEP' && candidate.marketType !== 'moneyline-record' && candidate.payoutMultiple < gate.payout) {
          verdict = 'REJECT';
          if (review?.interrogation) review.interrogation.risks = [...(review.interrogation.risks || []), 'Final review payout fell below the configured minimum of ' + gate.payout.toFixed(2) + 'x.'];
        }
        if (verdict === 'KEEP' && !['A', 'B'].includes(review?.interrogation?.matchupGrade)) {
          verdict = 'REJECT';
          if (review?.interrogation) review.interrogation.risks = [...(review.interrogation.risks || []), 'Final matchup grade was below the A/B safety standard.'];
        }
        if (candidate.marketType === 'moneyline-record' && verdict === 'KEEP' && sideProbability <= 0.95) {
          verdict = 'REJECT';
          if (review?.interrogation) review.interrogation.risks = [...(review.interrogation.risks || []), 'Money-Line Records require final model probability above 95%. The strategy payout floor is bypassed; the candidate must still have an initial payout above 1.10x.'];
        }
        const probabilityEvaluated = review?.interrogation?.probabilityEvaluated === true;
        const reviewed = { ...candidate, finalVerdict: verdict, finalProbabilityYes: probabilityEvaluated ? finalProbability : null, finalProbabilityEvaluated: probabilityEvaluated, finalSideProbability: probabilityEvaluated ? sideProbability : null, initialFinalProbabilityYes: probabilityEvaluated ? finalProbability : null, initialFinalSideProbability: probabilityEvaluated ? sideProbability : null, initialProbabilityCapturedAt: probabilityEvaluated ? new Date().toISOString() : null, finalEdge: probabilityEvaluated ? sideProbability - candidate.ask : null, finalInterrogation: review, finalInterrogatedAt: new Date().toISOString(), finalReviewError: reviewError };
        interrogatedCandidates.push(reviewed);
        const interrogationForLog = review?.interrogation || {};
        const diagnostic = {
          mode: 'qualification-scan', ticker: candidate.ticker, event: candidate.event || '',
          team: candidate.team || '', opponent: stats?.opponent?.name || '', league: candidate.league,
          line: candidate.line, side: candidate.side, verdict,
          baselineProbability: candidate.probability, finalProbability: probabilityEvaluated ? finalProbability : null,
          probabilityEvaluated, ask: candidate.ask, payoutMultiple: candidate.payoutMultiple,
          matchupGrade: interrogationForLog.matchupGrade || null,
          summary: interrogationForLog.summary || interrogationForLog.verdictReason || interrogationForLog.reason || '',
          reasoning: interrogationForLog.reasoning || [], risks: interrogationForLog.risks || [],
          missingData: interrogationForLog.missingData || [], scoreboard: interrogationForLog.scoreboard || null,
          injuryContext: interrogationForLog.injuryContext || interrogationForLog.injuryImpact || null,
          opponentStrengthPercentile: interrogationForLog.opponentStrengthPercentile ?? null,
          motivationAdjustmentPoints: interrogationForLog.motivationAdjustmentPoints ?? null,
          error: reviewError || null, audit: review?.audit || null,
        };
        updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'FINAL INTERROGATION · ' + JSON.stringify(diagnostic) }]);
        try {
          await appendQualifiedCandidate(root, {
            id: 'qualified-' + seasonProfile.id + '-' + candidate.ticker + '-' + candidate.side + '-' + Date.now(),
            timestamp: new Date().toISOString(),
            seasonPieceId: seasonProfile.id, season: seasonProfile.season, week,
            matchup: prediction ? prediction.team + ' vs ' + (stats?.opponent?.name || 'opponent') : candidate.event,
            market: prediction ? prediction.team + ' over ' + candidate.line + (candidate.league === 'MLB' ? ' runs' : ' pts') : candidate.ticker,
            marketType: candidate.marketType || 'team-total',
            ticker: candidate.ticker, line: candidate.line, side: candidate.side,
            league: candidate.league, team: candidate.team, opponent: stats?.opponent?.name || '',
            gameTime: prediction?.occurrenceTime || prediction?.gameTime || null,
            occurrenceTime: prediction?.occurrenceTime || prediction?.gameTime || null,
            expectedExpiration: prediction?.expectedExpiration || prediction?.closeTime || null,
            event: candidate.event, ladderLines: (prediction?.lines || []).map((rung) => {
              const rungAnalysis = analysisByTicker.get(rung.ticker) || analyses[rung.ticker];
              const yesProbability = Number(rungAnalysis?.prediction?.probabilityYes);
              const sideProbability = Number.isFinite(yesProbability)
                ? (String(candidate.side).toUpperCase() === 'NO' ? 1 - yesProbability : yesProbability)
                : null;
              return { ...rung, modelProbabilityYes: Number.isFinite(yesProbability) ? yesProbability : null, sideProbability, modelAnalysis: rungAnalysis || null };
            }),
            price: candidate.ask * 100, probability: candidate.probability,
            marketProbability: candidate.ask, edge: candidate.edge,
            finalSideProbability: probabilityEvaluated ? sideProbability : null, finalEdge: probabilityEvaluated ? sideProbability - candidate.ask : null,
            payoutMultiple: candidate.payoutMultiple, strategy: candidate.strategy, risk: candidate.risk,
            status: 'qualified-' + verdict.toLowerCase(),
            finalVerdict: verdict, finalProbabilityYes: probabilityEvaluated ? finalProbability : null,
            finalProbabilityEvaluated: probabilityEvaluated,
            initialFinalProbabilityYes: probabilityEvaluated ? finalProbability : null,
            initialFinalSideProbability: probabilityEvaluated ? sideProbability : null,
            initialProbabilityCapturedAt: probabilityEvaluated ? reviewed.finalInterrogatedAt : null,
            baselineAnalysis: baseline?.prediction || null, finalInterrogation: review,
          });
        } catch (error) {
          updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'RECORD SAVE FAILED · ' + candidate.ticker + ' · ' + error.message }]);
        }
        const interrogation = review?.interrogation || {};
        const motivationPoints = Number(interrogation.motivationAdjustmentPoints) || 0;
        const opponentPercentile = interrogation.opponentPercentile == null ? 'unknown' : Number(interrogation.opponentPercentile).toFixed(0) + 'th';
        const motivationText = String(interrogation.motivationAssessment || 'No motivation assessment returned.');
        const scoreboard = review?.scoreboard || {};
        const scoreboardText = scoreboard.verified
          ? 'scoreboard=' + (scoreboard.source || 'verified') + '/' + (scoreboard.status || 'UNKNOWN') + ' · event=' + (scoreboard.event?.eventId || scoreboard.eventId || 'identified')
          : 'scoreboard=UNVERIFIED · ' + (scoreboard.reason || reviewError || 'no event verification details');
        const reviewDetails = [...(interrogation.risks || []), ...(interrogation.missingData || []), interrogation.startingQbRationale, review?.audit?.injuryReportAvailable === false ? 'ESPN injury report unavailable: ' + (review.audit.injuryReportError || 'no details') : '', ...(review?.audit?.selectedTeamQuarterbacksOut || []).map((item) => 'QB out: ' + item.player + ' (' + item.status + '; ' + item.injury + ')'), reviewError].filter(Boolean).join('; ');
        updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'FINAL INTERROGATION' + (review?.cacheHit ? ' · LADDER CACHE HIT (7m)' : '') + ' · ' + candidate.team + ' · ' + candidate.side + ' ' + candidate.line + ' · verdict=' + verdict + ' · baseline side probability=' + (Number(candidate.probability) * 100).toFixed(1) + '% · final side probability=' + (sideProbability * 100).toFixed(1) + '% · payout=' + Number(candidate.payoutMultiple || 0).toFixed(2) + 'x · ask=' + (Number(candidate.ask) * 100).toFixed(1) + '¢ · motivation=' + (motivationPoints > 0 ? '+' : '') + motivationPoints + 'pp (' + motivationText + ') · opponent=' + opponentPercentile + ' percentile · ' + scoreboardText + ' · ' + (interrogation.closingTimeAssessment || 'pregame checked') + (reviewDetails ? ' · review details=' + reviewDetails : '') }]);
      }
      if (interrogatedCandidates.length) onActivity?.('CANDIDATES_INTERROGATED', interrogatedCandidates.length + ' qualified candidates saved to Records and Prediction History for ' + seasonProfile.name);
      if (scanRequest.mode === 'analysis-only') {
        const resolvedAt = new Date().toISOString();
        const selectionResolution = {
          status: 'analysis-complete', phase: 'analysis-only-final-interrogation',
          resolvedAt, checkedGames: orderedPredictions.length, scannedLines, evaluatedSides,
          qualifiedCandidates: uniqueQualifiedCandidates.length, selectionList: interrogatedCandidates,
          selectedGames: 0, finalInterrogation: true,
          keptCandidates: interrogatedCandidates.filter((item) => item.finalVerdict === 'KEEP').length,
          rejectedCandidates: interrogatedCandidates.filter((item) => item.finalVerdict === 'REJECT').length,
          reviewCandidates: interrogatedCandidates.filter((item) => item.finalVerdict === 'REVIEW').length,
          message: 'Analysis and final interrogation completed. Automatic game selection was intentionally skipped.',
        };
        const preserveCommitment = String(seasonProfile.selectionResolution?.status || '').toLowerCase() === 'committed' || String(seasonProfile.selectedLines?.[0]?.playBoxStatus || '').toLowerCase() === 'committed';
        const updatedProfile = await updateSeasonProfile(root, seasonProfile.id, {
          selectionList: interrogatedCandidates,
          selectionResolution: preserveCommitment ? seasonProfile.selectionResolution : selectionResolution,
        });
        setSeasonProfile(updatedProfile);
        setProgress('Analysis complete · no game selected or queued.');
        setBatchStatus({ phase: 'complete', message: 'All available games were analyzed and records refreshed. No selection was made.', batch: interrogationIndex, total: uniqueQualifiedCandidates.length, ladders: uniqueQualifiedCandidates.length, lines: scannedLines });
        finishScan({ profileId: seasonProfile.id, autoPlay: false, selected: false, reason: 'analysis-only-complete' });
        return;
      }
      const rankedCandidates = interrogatedCandidates.filter((item) => item.finalVerdict === 'KEEP' && item.marketType !== 'moneyline-record').sort((a, b) => {
        if (risk === 'probability') return b.finalSideProbability - a.finalSideProbability || b.finalEdge - a.finalEdge || b.payoutMultiple - a.payoutMultiple;
        if (risk === 'value') return b.finalEdge - a.finalEdge || b.payoutMultiple - a.payoutMultiple || b.finalSideProbability - a.finalSideProbability;
        return b.finalEdge - a.finalEdge || b.finalSideProbability - a.finalSideProbability || b.payoutMultiple - a.payoutMultiple;
      });
      const rankedMoneylineRecordCandidates = interrogatedCandidates.filter((item) => item.finalVerdict === 'KEEP' && item.marketType === 'moneyline-record').sort((a, b) => b.finalSideProbability - a.finalSideProbability || b.finalEdge - a.finalEdge);
      let finalSelection = rankedCandidates[0] || rankedMoneylineRecordCandidates[0] || null;
      const orderedSelections = finalSelection ? [finalSelection] : [];
      const finalSelectionList = interrogatedCandidates;
      if (finalSelection) {
        setSliderIdx((old) => ({ ...old, [finalSelection.predictionKey]: finalSelection.index }));
        setSideByKey((old) => ({ ...old, [finalSelection.predictionKey]: finalSelection.side }));
      }
      const selectedLines = orderedSelections.map(({ predictionKey, ticker, event, team, league, line, side }) => ({ predictionKey, ticker, event, team, league, line, side }));
      const resolvedAt = new Date().toISOString();
      const selectionResolution = { status: orderedSelections.length ? 'selected' : 'none', phase: 'final-interrogation-complete', resolvedAt, checkedGames: orderedPredictions.length, scannedLines, evaluatedSides, qualifiedGames: [...new Set(selectionList.map((item) => item.predictionKey))].length, qualifiedCandidates: uniqueQualifiedCandidates.length, selectionList: finalSelectionList, selectedGames: orderedSelections.length, selectedByRisk: risk, finalInterrogation: true, keptCandidates: rankedCandidates.length + (finalSelection?.marketType === 'moneyline' ? 1 : 0), rejectedCandidates: interrogatedCandidates.filter((item) => item.finalVerdict === 'REJECT').length, reviewCandidates: interrogatedCandidates.filter((item) => item.finalVerdict === 'REVIEW').length, message: orderedSelections.length ? 'Selected 1 matchup-vetted game from ' + selectionList.length + ' strategy-qualified candidate(s).' : 'No candidate passed final matchup interrogation.' };
      try {
        const updatedProfile = await updateSeasonProfile(root, seasonProfile.id, { selectionList: finalSelectionList, selectionResolution });
        setSeasonProfile(updatedProfile);
        if (finalSelection) {
          const stats = statsByKey[finalSelection.predictionKey] || {};
          const selectedPrediction = orderedPredictions.find((item) => item.key === finalSelection.predictionKey);
          const selectedMarket = finalSelection.market || selectedPrediction?.lines?.find((item) => item.ticker === finalSelection.ticker);
          const moneyline = finalSelection.marketType === 'moneyline';
          const moneylineRecord = finalSelection.marketType === 'moneyline-record';
          await onQueueSelection?.(updatedProfile, {
            predictionKey: finalSelection.predictionKey, ticker: finalSelection.ticker,
            event: finalSelection.event, team: finalSelection.team, opponent: finalSelection.opponent || stats.opponent?.name || '', league: finalSelection.league,
            line: moneyline ? null : finalSelection.line, side: finalSelection.side,
            gameTime: finalSelection.gameTime || selectedPrediction?.occurrenceTime || selectedPrediction?.gameTime || null,
            occurrenceTime: finalSelection.gameTime || selectedPrediction?.occurrenceTime || selectedPrediction?.gameTime || null,
            expectedExpiration: finalSelection.expectedExpiration || selectedMarket?.expectedExpiration || null,
            market: moneyline ? finalSelection.team + ' moneyline' : finalSelection.team + ' over ' + finalSelection.line + (finalSelection.league === 'MLB' ? ' runs' : ' pts') + (moneylineRecord ? ' · Money-Line strategy' : ''),
            matchup: finalSelection.team + ' vs ' + (finalSelection.opponent || stats.opponent?.name || 'opponent'),
            price: finalSelection.ask * 100, probability: finalSelection.finalSideProbability,
            modelProbability: finalSelection.finalSideProbability, marketProbability: finalSelection.ask,
            edge: finalSelection.finalEdge, finalInterrogation: finalSelection.finalInterrogation,
            resolutionDetails: finalSelection.finalInterrogation, marketType: finalSelection.marketType || 'team-total', source: moneyline ? 'off-time-moneyline' : moneylineRecord ? 'line-check-moneyline' : 'ai-selection',
          });
        }
      } catch (e) { setError(e.message || 'Could not save piece selection to Play Box'); throw e; }
      if (orderedSelections.length) {
        setProgress('Selection complete · 1 matchup-vetted game selected from ' + selectionList.length + ' qualified candidates; ' + rankedCandidates.length + ' passed final interrogation.');
        updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'SELECTION RESOLVED · scanned ' + scannedLines + ' lines and evaluated ' + evaluatedSides + ' side(s); ' + interrogatedCandidates.length + ' qualified candidates interrogated and recorded; ' + rankedCandidates.length + ' passed final review; final selection=' + (finalSelection ? finalSelection.ticker + ' ' + finalSelection.side : 'none') + ' using risk=' + risk + '.' }]);
        onActivity?.('WEEK_SCAN_COMPLETE', '1 final selection queued in Play Box from ' + selectionList.length + ' qualified candidates for ' + seasonProfile.name);
        setBatchStatus({ phase: 'complete', message: 'Final interrogation complete. One qualified selection was queued.', batch: interrogationIndex, total: uniqueQualifiedCandidates.length, ladders: uniqueQualifiedCandidates.length, lines: scannedLines });
        setProgress('Selection complete · final interrogation passed.');
        finishScan({ profileId: seasonProfile.id, autoPlay: scanRequest?.autoPlay === true, selected: true });
      } else {
        const message = selectionList.length ? 'No candidate passed final matchup interrogation.' : 'No qualifying game found in the current dataset.';
        setProgress(message + (isAuto ? ' Auto play stopped; returning to Dashboard.' : ' Returning to Dashboard.'));
        updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'NO SELECTION · checked ' + orderedPredictions.length + ' prediction entries and their available lines; none passed the scanner and final matchup safety review.' }]);
        setBatchStatus({ phase: 'complete', message: 'Qualification scan and final interrogation complete. No candidate passed all requirements.', batch: interrogationIndex || 0, total: uniqueQualifiedCandidates.length, ladders: uniqueQualifiedCandidates.length, lines: scannedLines });
        finishScan({ profileId: seasonProfile.id, autoPlay: scanRequest?.autoPlay === true, selected: false, reason: 'no-qualified-selection' });
      }
    })().catch((e) => { setError(e.message || 'Weekly scan failed'); updateDebugEntries((old) => [...old, { time: new Date().toLocaleTimeString(), message: 'SCAN ERROR · ' + (e.message || String(e)) }]); finishScan({ profileId: seasonProfile.id, autoPlay: scanRequest?.autoPlay === true, selected: false, reason: 'scan-error' }); });
  }, [scanRequest, seasonProfile, predictions, predictionDatasetSignature, statsByKey, statsResolved, autoRetryCount, onQueueSelection, onScanResolved]);

  function setSide(p, side) {
    setSideByKey((old) => ({ ...old, [p.key]: side }));
    setSliderIdx((old) => { const next = { ...old }; delete next[p.key]; return next; });
  }
  const recordingLaddersRef = useRef(new Set());
  async function recordPrediction(p) {
    if (!root) { setError('Connect a data folder first.'); return; }
    const line = p.lines[idxFor(p)], side = sideFor(p), analysis = analyses[line?.ticker];
    const recordingKey = String(p.key || p.event || p.team || line?.ticker);
    if (recordingLaddersRef.current.has(recordingKey)) return;
    recordingLaddersRef.current.add(recordingKey);
    const probability = probabilityFor(analysis, side), ask = askFor(line, side);
    if (probability == null || ask == null) { setError('OpenAI analysis or executable ask is missing for this line.'); return; }
    setBusy(true); setError('');
    try {
      const stats = statsByKey[p.key] || {}, ai = analysis.prediction || {};
      const stableLadderId = 'ai-ladder-' + String(p.key || p.event || p.team).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 100);
      const candidate = {
        id: stableLadderId, source: 'ai-prediction-record',
        timestamp: new Date().toISOString(),
        matchup: p.team + ' vs ' + (stats.opponent?.name || 'opponent') + ' · ' + closeDate(p.closeTime),
        market: p.team + ' over ' + line.line + (leagueFor(p) === 'MLB' ? ' runs' : ' pts'),
        side, ticker: line.ticker, line: line.line, price: Math.round(ask * 100),
        probability, marketProbability: ask, modelProbability: probability, edge: probability - ask,
        payoutMultiple: ask > 0 ? 1 / ask : null, isQualifiedCandidate: true,
        marketType: 'team-total', seasonPieceId: seasonProfile?.id || null,
        season: seasonProfile?.season ?? season, week,
        strategy: null, risk: null,
        ladderLines: p.lines.map((rung) => {
          const rungAnalysis = analyses[rung.ticker];
          const rungProbabilityYes = rungAnalysis?.prediction?.probabilityYes;
          return { ...rung, modelProbabilityYes: rungProbabilityYes != null && Number.isFinite(Number(rungProbabilityYes)) ? Number(rungProbabilityYes) : null };
        }),
        team: p.team, opponent: stats.opponent?.name || 'opponent', league: leagueFor(p), event: p.event || '',
        gameTime: p.gameTime || p.occurrenceTime || null, occurrenceTime: p.occurrenceTime || p.gameTime || null,
        eventTime: p.eventTime || null, closeTime: p.closeTime || null, expectedExpiration: p.closeTime || null,
        yesAsk: line.yesAsk ?? null, noAsk: line.noAsk ?? null, yesBid: line.yesBid ?? null, noBid: line.noBid ?? null,
        finalVerdict: 'REVIEW', finalProbabilityYes: null, finalProbabilityEvaluated: false,
        baselineAnalysis: { model: analysis.model || 'OpenAI', reasoning: ai.reasoning || [] },
      };
      await appendQualifiedCandidate(root, candidate);
      const saved = await readDashboardRecords(root);
      if (!saved.some((item) => item.id === candidate.id && item.source === 'ai-prediction-record')) {
        throw new Error('The ladder write completed but it is not visible in Dashboard records. Please try again.');
      }
      setDashboardRecordIds(saved.filter((item) => item.source === 'ai-prediction-record').map((item) => item.id));
      onActivity?.('PREDICTION_RECORDED', side + ' ' + candidate.market + ' · ' + Math.round(probability * 100) + '% · saved to Dashboard');
      onDashboardRecordSaved?.(candidate.id);
    } catch (e) { setError(e.message || 'Could not record dashboard ladder'); }
    finally { recordingLaddersRef.current.delete(recordingKey); setBusy(false); }
  }

  async function removePredictionRecord(p, line, side) {
    const record = trades.find((t) => t.ticker === line?.ticker && t.side === side);
    if (!record || !root) return;
    setBusy(true); setError('');
    try {
      await deleteTrade(root, record.id);
      setTrades((old) => old.filter((t) => t.id !== record.id));
      onActivity?.('RECORD_REMOVED', 'Record removed · ' + record.market);
    } catch (e) { setError(e.message || 'Could not remove record'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!root) { setDashboardRecordIds([]); return; }
    let cancelled = false;
    readDashboardRecords(root).then((items) => {
      if (!cancelled) setDashboardRecordIds(items.filter((item) => item.source === 'ai-prediction-record').map((item) => item.id));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [root]);

  const selectableSeasonProfiles = seasonProfiles.filter((profile) =>
    profile.activePlayer !== false && !profile.selectedLines?.some((line) => line?.ticker)
  );

  return (
    <div className="page-shell">
      <div className="page-heading">
        <div><div className="eyebrow">WORKSPACE</div><h1>AI Predictions</h1><p>Scanner-selected team-total ladders with league-specific statistics, MLB batting-weather screening, and OpenAI probability analysis.</p></div>
        <div className="status-pill">{busy ? 'Analyzing markets' : 'Analysis ready'}</div>
      </div>
      {autoPlayActive && <div className="notice auto-play-loading" role="status"><RefreshCw size={17} className="spin"/><div><b>Please wait while auto play resolves.</b><span>All navigation is disabled until this season piece finishes selection or reports failure.</span></div></div>}
      {!root && <div className="notice"><div className="notice-icon"><BrainCircuit size={18}/></div><div><b>Connect a data folder</b><span>ESPN and OpenAI results are cached in its meta folder.</span></div></div>}
      {error && <div className="notice error-notice"><b>{error}</b></div>}
      {(progress || debugEntries.length > 0) && <div className="notice" style={{display:'block'}}><div style={{display:'flex',alignItems:'center',gap:8}}><RefreshCw size={16}/><b>{progress || 'Refresh diagnostics'}</b></div>{autoRetryAt && <div style={{marginTop:6,fontVariantNumeric:'tabular-nums'}}>Next auto scan in {autoRetrySeconds}s</div>}<details open style={{marginTop:8}}><summary style={{cursor:'pointer',fontWeight:600}}>Debug details ({debugEntries.length})</summary><div style={{marginTop:8,maxHeight:220,overflowY:'auto',fontFamily:'monospace',fontSize:11,lineHeight:1.5,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{debugEntries.map((item,index)=><div key={index}>[{item.time}] {item.message}</div>)}</div></details></div>}
      <section className="panel">
        <div className="panel-heading"><div><h2>AI prediction entries · {predictions.length}</h2><p>NFL/NBA/MLB entries are populated automatically. The active season piece's strategy filters the entries shown here.</p></div></div>
        <div style={{display:'grid',gridTemplateColumns:'minmax(240px, 42%) minmax(0, 1fr)',gap:14,alignItems:'stretch',overflow:'visible',marginBottom:16}}>
          <div className="piece-instruction-box" style={{width:'100%',minWidth:0,maxWidth:'100%',boxSizing:'border-box',overflow:'visible'}}>
            <label htmlFor="active-season-piece">Active season piece</label>
            <select id="active-season-piece" value={selectedPieceId} onChange={(e) => { const id = e.target.value; const profile = seasonProfiles.find((item) => item.id === id); setSelectedPieceId(id); if (profile) { setSeasonProfile(profile); setSeason(profile.season); setPiecePrompt(profile.piecePrompt || profile.pieceMessages?.filter((item) => item.role === 'user').slice(-1)[0]?.content || ''); setStatsByKey({}); setStatsResolved(false); setAnalyses({}); setAnalysisErrors({}); setAutoRetryCount(0); setFinalProbabilities({}); handledScanRef.current = null; setBatchStatus({ phase: 'cache-read', message: 'Loading this piece and restoring its saved model analysis from metadata.', batch: 0, total: 0, ladders: 0, lines: 0 }); setProgress('Restoring saved metadata for ' + profile.name); } }}>{selectableSeasonProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · {profile.selectionStrategy || "standard"}</option>)}</select>
            <div className="piece-instruction-current"><b>Saved piece instruction</b><span>{piecePrompt || 'No instruction saved. Open the piece avatar on Dashboard or Game Day to send it a message.'}</span></div>
            {root && marketsLoaded && selectableSeasonProfiles.length === 0 && (
              <div className="empty-state" style={{marginTop:12,padding:12}}>
                <b>No active season piece is available for selection.</b>
                <span>Create a new piece or manage existing pieces in Season Manager.</span>
                <button type="button" className="secondary-btn" style={{marginTop:8,width:'100%',justifyContent:'center'}} onClick={() => onNavigate?.('Season Manager')}>
                  Go to Season Manager
                </button>
              </div>
            )}
            <button
              type="button"
              className="secondary-btn"
              style={{width:'100%',marginTop:12,justifyContent:'center'}}
              disabled={!seasonProfile || seasonProfile.activePlayer === false || busy || !predictions.length}
              onClick={() => onAnalyzePiece?.(seasonProfile)}
            >Run Analysis</button>
          </div>
          <div className="notice" role="status" aria-live="polite" style={{display:'block',minWidth:0,minHeight:138,boxSizing:'border-box',overflow:'visible',position:'relative'}}>
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}>
              <div style={{display:'flex',alignItems:'center',gap:8,minWidth:0}}><RefreshCw size={16} className={busy ? 'spin' : ''}/><b>Active piece activity</b></div>
              <span className="status-pill">{({ 'cache-read':'Restoring metadata', 'stats-cache':'Statistics cache', 'stats-internet':'Internet statistics', 'analysis-cache':'Model cache', 'analysis-internet':'Internet batch', sending:'Batch request sent', received:'Batch response received', qualifying:'Finding qualifying matches', interrogation:'Final interrogation', complete:'Complete', error:'Error' })[batchStatus.phase] || (busy ? 'Processing' : 'Ready')}</span>
            </div>
            <div style={{marginTop:10,fontWeight:600}}>{progress || batchStatus.message || 'Waiting for this season piece.'}</div>
            <div style={{marginTop:6,fontSize:12,opacity:.82}}>{batchStatus.message}</div>
            {batchStatus.batch > 0 && <small style={{display:'block',marginTop:8}}>Step {batchStatus.batch} / {batchStatus.total} · {batchStatus.ladders} ladders · {batchStatus.lines} lines</small>}
            {autoRetryAt && <small style={{display:'block',marginTop:6,fontVariantNumeric:'tabular-nums'}}>Next automatic attempt in {autoRetrySeconds}s</small>}
          </div>
        </div>
        {!predictions.length ? (
          <div className="empty-state"><div className="empty-icon"><AlertCircle size={22}/></div><b>No AI prediction entries selected</b><span>Open Live Market Scanner and use Add ladder on a team-total market.</span></div>
        ) : (
          <div className="table-wrap"><table>
            <thead><tr><th>GAME START</th><th>LEAGUE</th><th>TEAM / EVENT</th><th>LINE</th><th>SIDE</th><th>ASK</th><th>MODEL PROB.</th><th>EDGE</th><th>PAYOUT</th><th>AI</th><th>ACTION</th></tr></thead>
            <tbody>{predictions.map((p) => {
              const idx = idxFor(p), chosen = p.lines[idx], side = sideFor(p);
              const analysis = analyses[chosen?.ticker], baseProbability = probabilityFor(analysis, side), finalReview = finalProbabilities[chosen?.ticker], probability = finalReview ? (side === 'YES' ? finalReview.probabilityYes : 1 - finalReview.probabilityYes) : baseProbability, ask = askFor(chosen, side);
              const edge = probability == null || ask == null ? null : probability - ask;
              const payout = ask > 0 ? 1 / ask : null;
              const dashboardLadderId = 'ai-ladder-' + String(p.key || p.event || p.team).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 100);
              const already = dashboardRecordIds.includes(dashboardLadderId);
              const rowError = analysisErrors[p.key];
              return <tr key={p.key}>
                <td><b>{closesIn(p.occurrenceTime || p.gameTime)}</b><small style={{display:'block',marginTop:2}}>market closes {closeDate(p.closeTime)}</small></td>
                <td><span className="status-pill">{p.league}</span></td>
                <td><b>{p.team}</b><small style={{display:'block',marginTop:3}}>{p.event}</small>{rowError && <small className="negative">{rowError}</small>}</td>
                <td style={{minWidth:190,width:190}}>
                  <div className="line-slider" style={{display:'flex',alignItems:'center',gap:10,width:190,minWidth:190}}>
                    <input
                      type="range"
                      disabled={busy}
                      min="0"
                      max={Math.max(0,p.lines.length-1)}
                      step="1"
                      value={idx}
                      style={{flex:'1 1 auto',width:130,minWidth:0,margin:0}}
                      onChange={(e)=>{setSliderIdx((old)=>({...old,[p.key]:Number(e.target.value)}));}}
                      onPointerUp={(e)=>{commitSliderSelection(p,e.currentTarget.value);}}
                      onKeyUp={(e)=>{if(['ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'].includes(e.key)){commitSliderSelection(p,e.currentTarget.value);}}}
                    />
                    <span className="line-value" style={{display:'inline-block',width:48,minWidth:48,textAlign:'right',fontVariantNumeric:'tabular-nums',flexShrink:0}}>{chosen?.line ?? '—'}</span>
                  </div>
                  <small className="line-range" style={{display:'block',whiteSpace:'nowrap'}}>{p.lines[0]?.line} – {p.lines[p.lines.length-1]?.line}</small>
                </td>
                <td><select value={side} onChange={(e)=>setSide(p,e.target.value)} aria-label={p.team + ' position side'}>{leagueFor(p) === 'MLB' ? <option value="NO">NO</option> : <><option value="YES">YES</option><option value="NO">NO</option></>}</select></td>
                <td>{cents(ask)}</td>
                <td><b className="prob">{probability == null ? '—' : Math.round(probability*100) + '%'}</b><small style={{display:'block'}}>{probability == null ? 'Awaiting analysis' : finalReview ? 'Final reviewed probability' : 'Model probability'}</small>{finalReview && baseProbability != null && Math.abs(probability - baseProbability) > 0.0001 && <small>Baseline {Math.round(baseProbability*100)}% → final {Math.round(probability*100)}%</small>}{analysis?.reassessment && <small>Original {Math.round((side === 'NO' ? 1 - analysis.reassessment.baselineProbabilityYes : analysis.reassessment.baselineProbabilityYes) * 100)}% → reassessed {Math.round(probability * 100)}%</small>}</td>
                <td>{edge == null ? '—' : (edge >= 0 ? '+' : '') + Math.round(edge*100) + '¢'}</td>
                <td><b className="prob">{payout ? payout.toFixed(2) + '×' : '—'}</b></td>
                <td>{analysis ? <span className="status-pill strat-cliff">Ready</span> : <span className="status-pill">Pending</span>}</td>
                <td><button className="secondary-btn" disabled={busy || !root || probability == null || ask == null} onClick={()=>recordPrediction(p)}>{already ? 'Update Dashboard' : 'Record to Dashboard'}</button><a className="icon-btn" href={'https://kalshi.com/markets/' + (p.event || chosen?.ticker || '').toLowerCase()} target="_blank" rel="noreferrer" title="Open on Kalshi" style={{marginLeft:6}}><ExternalLink size={14}/></a></td>
              </tr>;
            })}</tbody>
          </table></div>
        )}
        <div className="table-foot"><span>OpenAI analyzes each complete team-total ladder in batches. Moving the slider only selects an already-analyzed line; it does not send another request.</span><span>{predictions.length} entries</span></div>
      </section>
    </div>
  );
}
