import React, { useEffect, useState, useCallback } from 'react';
import {
  Activity, LayoutDashboard, Radar, BrainCircuit, ClipboardList, Trophy,
  ChartNoAxesCombined, History, Settings, FileText, ChevronRight,
  Search, Bell, CircleHelp, ArrowUpRight, ArrowDownRight, ShieldCheck, ShieldAlert,
  Clock3, Target, Menu, X, RefreshCw, Filter, ExternalLink
} from 'lucide-react';
import DataFolderConnect from './components/DataFolderConnect';
import LatestActivity from './components/LatestActivity';
import PaperModeToggle from './components/PaperModeToggle';
import Recommendations from './components/Recommendations';
import LiveMarketScanner from './components/LiveMarketScanner';
import AIPredictions from './components/AIPredictions';
import SystemLogs from './components/SystemLogs';
import GameDay from './components/GameDay';
import PredictionHistory from './components/PredictionHistory';
import SeasonPieceEntry from './components/SeasonPieceEntry';
import { readSettings, writeSettings, readDashboardRecords, readAllRecords, deleteTrade, listSeasonProfiles, updateSeasonProfile, advanceSeasonWeek, readSeasonTrades, appendTrade, clearDashboardRecords, readPlayBox, writePlayBox, updateTradeRecord, updateQualifiedCandidate, archiveInactivePiece, confirmedWalletReturns, reserveSeasonPiece, readNotifications, markNotificationChecked, addNotification, readBuyoutMonitorState, writeBuyoutMonitorState } from './lib/dataModel';
import { readCache, isCacheFresh, appendCacheBatch, upsertCacheMarkets } from './lib/marketCache';
import { calculateTradeSettlementReturn } from './lib/settlement.js';
import { fetchSportsMarkets, submitKalshiOrders, fetchGameScoreResolutions, fetchMarketResolutions, fetchKalshiOrderStatuses, fetchKalshiPositions } from './lib/kalshi';
import { fetchTeamStatistics } from './lib/sportsStats';
import { fetchMLBTeamStatistics } from './lib/mlbStats';
import { finalInterrogateCandidate } from './lib/finalInterrogation';
import { appendSystemLogs } from './lib/systemLogs';
import { analyzeMarket } from './lib/analyzeMarket';
import { teamStatsCacheKey, getCachedTeamStats, setCachedTeamStats } from './lib/teamStatsCache';
import { acquireDataFolderMonitor } from './lib/dataFolder';

const nav = [
  { label: 'Dashboard', icon: LayoutDashboard, group: 'WORKSPACE' },
  { label: 'Live Market Scanner', icon: Radar, group: 'WORKSPACE' },
  { label: 'AI Predictions', icon: BrainCircuit, group: 'WORKSPACE' },
  { label: 'Season Manager', icon: ClipboardList, group: 'WORKSPACE' },
  { label: 'Game Day', icon: Trophy, group: 'WORKSPACE' },
  { label: 'Prediction History', icon: History, group: 'WORKSPACE' },
  { label: 'System Logs', icon: Activity, group: 'WORKSPACE' },
];

const opportunities = [
  { sport: 'NFL', league: 'American Football', matchup: 'Buffalo Bills vs. New York Jets', market: 'Bills team points · 17+', probability: 88.4, price: '82¢', status: 'Qualifying review', time: 'Today · 8:15 PM ET', color: 'blue' },
  { sport: 'NBA', league: 'Basketball', matchup: 'Boston Celtics vs. Miami Heat', market: 'Celtics team points · 100+', probability: 86.1, price: '80¢', status: 'Stakes check pending', time: 'Today · 7:30 PM ET', color: 'green' },
  { sport: 'NHL', league: 'Ice Hockey', matchup: 'Edmonton Oilers vs. Calgary Flames', market: 'Oilers team goals · 2+', probability: 84.7, price: '79¢', status: 'Awaiting lineup data', time: 'Tomorrow · 9:00 PM ET', color: 'orange' },
];

async function yieldToBrowser() {
  // Let React paint and process input between monitor batches. scheduler.yield()
  // is preferred where available; setTimeout(0) is the portable fallback.
  if (typeof window !== 'undefined' && window.scheduler && typeof window.scheduler.yield === 'function') {
    await window.scheduler.yield();
    return;
  }
  await new Promise((resolve) => window.setTimeout(resolve, 0));
}

function StatCard({ title, value, note, icon: Icon, tone = 'gold', trend }) {
  return <div className="stat-card">
    <div className="stat-top"><span>{title}</span><span className={`stat-icon ${tone}`}><Icon size={17}/></span></div>
    <div className="stat-value">{value}</div>
    <div className="stat-note">{trend && <span className={trend === 'up' ? 'positive' : 'muted'}>{trend === 'up' ? <ArrowUpRight size={14}/> : <ArrowDownRight size={14}/>}</span>}{note}</div>
  </div>;
}


function isCommittedPlayBoxTrade(trade) {
  const status = String(trade.status || '').toLowerCase();
  const resolution = String(trade.resolutionStatus || '').toLowerCase();
  const isPlayBoxCommit = trade.source === 'play-box' || Boolean(trade.playBoxItemId) || Boolean(trade.orderGroupId);
  return isPlayBoxCommit &&
    !['unfilled', 'cancelled', 'canceled', 'won', 'lost', 'closed'].includes(status) &&
    !['resolved', 'not-applicable'].includes(resolution);
}

function hasCommittedSeasonPiece(profile, trades = []) {
  const pieceIsPaper = profile.paperMode === true;
  return trades.some((trade) =>
    (trade.paper === true) === pieceIsPaper && isCommittedPlayBoxTrade(trade)
  );
}


function scoreboardForRecord(item = {}) {
  return item.finalInterrogation?.scoreboard || item.finalInterrogation?.interrogation?.scoreboard ||
    item.interrogation?.scoreboard || item.scoreboard || item.metadata?.scoreboard ||
    item.resolutionDetails?.scoreboard || item.finalReview?.scoreboard || null;
}
function normalizedTeamName(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function inferredOpponentFromMatchup(trade = {}) {
  const parts = String(trade.matchup || trade.event || '').split(/\s+(?:vs\.?|at)\s+/i);
  if (parts.length !== 2) return '';
  const team = normalizedTeamName(trade.team);
  if (!team) return '';
  if (normalizedTeamName(parts[0]) === team) return parts[1].trim();
  if (normalizedTeamName(parts[1]) === team) return parts[0].trim();
  return '';
}
function scoreForRecordTeam(scoreboard, team, opponent) {
  const homeNames = [scoreboard?.homeTeam].flat().filter(Boolean).map(normalizedTeamName);
  const awayNames = [scoreboard?.awayTeam].flat().filter(Boolean).map(normalizedTeamName);
  const matches = (names, target) => { const key = normalizedTeamName(target); return !!key && names.some((name) => name === key || name.includes(key) || key.includes(name)); };
  if (matches(homeNames, team)) return scoreboard?.homeScore == null ? NaN : Number(scoreboard.homeScore);
  if (matches(awayNames, team)) return scoreboard?.awayScore == null ? NaN : Number(scoreboard.awayScore);
  if (matches(homeNames, opponent)) return scoreboard?.awayScore == null ? NaN : Number(scoreboard.awayScore);
  if (matches(awayNames, opponent)) return scoreboard?.homeScore == null ? NaN : Number(scoreboard.homeScore);
  return NaN;
}
function recordGameKey(record = {}) {
  const teams = [normalizedTeamName(record.team), normalizedTeamName(record.opponent)].filter(Boolean).sort();
  const time = Date.parse(record.gameTime || record.occurrenceTime || record.eventStartTime || '');
  const day = Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
  return [String(record.league || '').toUpperCase(), teams.join('|'), day].join('|');
}
function normalizedScoreboardStatus(value) {
  return String(value || '').trim().toUpperCase().replace(/[ -]+/g, '_');
}
function scoreboardStatusCandidates(item = {}) {
  const scoreboard = scoreboardForRecord(item);
  return [
    item.scoreboardStatus, scoreboard?.status, scoreboard?.statusName, scoreboard?.statusDetail,
    item.finalInterrogation?.scoreboard?.status, item.finalInterrogation?.interrogation?.scoreboard?.status,
    item.finalInterrogation?.audit?.scoreboardStatus, item.interrogation?.scoreboard?.status,
    item.audit?.scoreboardStatus, item.metadata?.scoreboardStatus, item.metadata?.scoreboard?.status,
    item.resolutionDetails?.scoreboard?.status, item.resolutionDetails?.audit?.scoreboardStatus,
    item.finalReview?.scoreboard?.status,
  ].map(normalizedScoreboardStatus).filter(Boolean);
}
function dashboardEventStatus(item = {}) {
  const candidates = scoreboardStatusCandidates(item);
  if (candidates.some((value) => /(^|_)(FINAL|COMPLETED|FULL_TIME|GAME_OVER|STATUS_FINAL)(_|$)/.test(value))) return 'FINAL';
  if (candidates.some((value) => /IN_PROGRESS|LIVE|HALFTIME|END_PERIOD|DELAYED/.test(value))) return 'LIVE';
  if (candidates.some((value) => /UNKNOWN|UNVERIFIED|NOT_FOUND|UNAVAILABLE/.test(value)) ||
      scoreboardForRecord(item)?.verified === false ||
      item.finalInterrogation?.interrogation?.scoreboard?.verified === false) return 'UNVERIFIED';
  const scheduled = Date.parse(scheduledMatchTime(item) || '');
  // A future timestamp can identify a scheduled event, but an old timestamp
  // without a verified scoreboard must never be presented as LIVE.
  return Number.isFinite(scheduled) && scheduled > Date.now() ? 'UPCOMING EVENT' : 'UNVERIFIED';
}
function dashboardEventStatusClass(item = {}) {
  const status = dashboardEventStatus(item);
  return status === 'LIVE' ? 'is-live' : status === 'FINAL' ? 'is-final' :
    status === 'UNVERIFIED' ? 'is-unverified' : 'is-upcoming';
}

function isFinalScoreboardGame(item = {}) {
  const candidates = scoreboardStatusCandidates(item);
  const status = normalizedScoreboardStatus(item.status);
  const resolution = normalizedScoreboardStatus(item.resolutionStatus);
  return candidates.some((value) => /(^|_)(FINAL|COMPLETED|FULL_TIME|GAME_OVER|STATUS_FINAL)(_|$)/.test(value)) ||
    ['FINAL', 'COMPLETED', 'FULL_TIME', 'GAME_OVER'].includes(status) ||
    ['RESOLVED', 'FINAL'].includes(resolution) ||
    String(item.outcome || '').trim().toLowerCase() === 'final';
}
function scheduledMatchTime(item = {}) {
  return item.gameTime || item.occurrenceTime || item.eventStartTime || item.eventTime ||
    item.gameStartTime || item.startTime || item.scheduledStart || item.commenceTime ||
    item.closeTime || item.expectedExpiration || null;
}

function expectedResolutionBucket(record = {}) {
  const value = record.expectedExpiration || record.latestExpiration || record.closeTime || '';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return { key: 'unknown', label: 'Expected resolution unavailable', sort: Infinity };
  const start = new Date(ms);
  start.setMinutes(0, 0, 0);
  start.setHours(Math.floor(start.getHours() / 4) * 4);
  const end = new Date(start.getTime() + 4 * 60 * 60 * 1000);
  const time = (date) => date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return {
    key: start.toISOString(),
    label: start.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' + time(start) + '–' + time(end),
    sort: start.getTime(),
  };
}

function bucketByExpectedResolution(items, getRecord = (item) => item) {
  const groups = new Map();
  for (const item of items) {
    const bucket = expectedResolutionBucket(getRecord(item));
    if (!groups.has(bucket.key)) groups.set(bucket.key, { ...bucket, items: [] });
    groups.get(bucket.key).items.push(item);
  }
  return [...groups.values()].map((bucket) => ({
    ...bucket,
    items: bucket.items.sort((a, b) => {
      const left = getRecord(a), right = getRecord(b);
      const at = Date.parse(left.gameTime || left.occurrenceTime || '') || Infinity;
      const bt = Date.parse(right.gameTime || right.occurrenceTime || '') || Infinity;
      return at - bt || Date.parse(left.timestamp || '') - Date.parse(right.timestamp || '');
    }),
  })).sort((a, b) => a.sort - b.sort);
}

function timestampMilliseconds(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const numeric = Number(value);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : NaN;
}

function finalInterrogationTimestamp(record = {}) {
  // A ladder can contain newer per-rung interrogations than its parent record.
  // Show the actual newest completed interrogation, not whichever legacy
  // parent timestamp happens to be populated first.
  const candidates = [
    record.finalInterrogatedAt, record.singleLineAnalyzedAt,
    record.finalInterrogation?.interrogatedAt, record.finalInterrogation?.completedAt,
    record.finalInterrogation?.timestamp, record.finalInterrogation?.audit?.timestamp,
    record.finalReview?.interrogatedAt, record.finalReview?.completedAt,
    (record.finalInterrogation || record.finalVerdict) ? record.timestamp : null,
    ...(Array.isArray(record.ladderLines) ? record.ladderLines.flatMap((rung) => [
      rung?.finalInterrogatedAt, rung?.singleLineAnalyzedAt,
      rung?.finalInterrogation?.interrogatedAt, rung?.finalInterrogation?.completedAt,
      rung?.finalInterrogation?.timestamp, rung?.finalInterrogation?.audit?.timestamp,
    ]) : []),
  ];
  const timestamps = candidates.map(timestampMilliseconds).filter(Number.isFinite);
  return timestamps.length ? Math.max(...timestamps) : null;
}

function verdictReasonForRecord(record = {}) {
  const interrogation = record.finalInterrogation?.interrogation || {};
  return interrogation.summary || interrogation.verdictReason || interrogation.reason ||
    interrogation.closingTimeAssessment || record.finalInterrogation?.summary ||
    interrogation.missingData?.[0] || record.finalReviewError ||
    'No summary reason returned by Final Interrogation.';
}

function formatElapsedSince(value, now = Date.now()) {
  const timestamp = typeof value === 'number' ? value : timestampMilliseconds(value);
  if (!Number.isFinite(timestamp)) return 'Not interrogated yet';
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return seconds + 's ago';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm ' + (seconds % 60) + 's ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + 'h ' + (minutes % 60) + 'm ago';
  const days = Math.floor(hours / 24);
  return days + 'd ' + (hours % 24) + 'h ago';
}

function groupQualifiedReviewLadders(records) {
  // Each saved recommendation is its own record card. Never merge separate
  // rung checks, even when ticker, matchup, side, or piece are duplicates.
  return records.filter((record) => record.isQualifiedCandidate).map((record) => ({
    key: String(record.id || [record.seasonPieceId, record.ticker, record.side, record.timestamp].join('|')),
    lines: [record],
  })).sort((a, b) => Date.parse(b.lines[0]?.timestamp || '') - Date.parse(a.lines[0]?.timestamp || ''));
}

function probabilityFraction(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const normalized = number > 1 ? number / 100 : number;
  return normalized >= 0 && normalized <= 1 ? normalized : null;
}

function probabilityForStat(record = {}, rung = null, side = 'YES') {
  const normalizedSide = String(side || record.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
  const yesValue = rung?.modelProbabilityYes ??
    rung?.modelAnalysis?.prediction?.probabilityYes ??
    record?.finalProbabilityYes ??
    record?.initialFinalProbabilityYes ??
    record?.baselineAnalysis?.probabilityYes;
  const yesProbability = probabilityFraction(yesValue);
  if (yesProbability != null) return normalizedSide === 'NO' ? 1 - yesProbability : yesProbability;

  const sideValue = rung?.initialFinalSideProbability ??
    rung?.finalSideProbability ??
    rung?.sideProbability ??
    rung?.modelProbability ??
    rung?.probability ??
    record?.initialFinalSideProbability ??
    record?.finalSideProbability ??
    record?.modelProbability ??
    record?.probability;
  return probabilityFraction(sideValue);
}

function isFinalizedProbabilityRecord(record = {}) {
  const resolution = String(record.resolutionStatus || '').toLowerCase();
  const outcome = String(record.resolvedOutcome || record.outcome || '').toLowerCase();
  return resolution === 'resolved' ||
    ['won', 'lost'].includes(outcome) ||
    scoreboardStatusCandidates(record).some((value) => /(^|_)(FINAL|COMPLETED|FULL_TIME|GAME_OVER|STATUS_FINAL)(_|$)/.test(value));
}

function isCommittedProbabilityTrade(trade = {}) {
  return trade.source === 'play-box' || Boolean(trade.playBoxItemId) || Boolean(trade.orderGroupId);
}

function predictionLadderKey(record = {}) {
  if (record.id) return String(record.id);
  return [
    String(record.league || '').toUpperCase(),
    normalizedTeamName(record.team || record.matchup || record.event || ''),
    normalizedTeamName(record.opponent || ''),
    String(record.gameTime || record.occurrenceTime || record.eventStartTime || '').slice(0, 10),
    String(record.marketType || 'team-total'),
    String(record.seasonPieceId || ''),
    String(record.timestamp || ''),
  ].join('|');
}

function predictionRungs(record = {}) {
  return Array.isArray(record.ladderLines) && record.ladderLines.length ? record.ladderLines : [record];
}

function probabilityYesForRung(record = {}, rung = null) {
  const direct = probabilityFraction(
    rung?.initialFinalProbabilityYes ??
    rung?.finalProbabilityYes ??
    rung?.modelProbabilityYes ??
    rung?.modelAnalysis?.prediction?.probabilityYes ??
    record.finalProbabilityYes ??
    record.initialFinalProbabilityYes ??
    record.baselineAnalysis?.probabilityYes
  );
  if (direct != null) return direct;
  const selectedSide = String(record.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
  const selectedProbability = probabilityFraction(
    rung?.initialFinalSideProbability ??
    rung?.finalSideProbability ??
    rung?.sideProbability ??
    rung?.modelProbability ??
    rung?.probability ??
    record.initialFinalSideProbability ??
    record.finalSideProbability ??
    record.modelProbability ??
    record.probability
  );
  return selectedProbability == null ? null : (selectedSide === 'NO' ? 1 - selectedProbability : selectedProbability);
}

function finalTeamScoreForPrediction(record = {}) {
  const saved = record.resolvedTeamScore == null || record.resolvedTeamScore === '' ? NaN : Number(record.resolvedTeamScore);
  if (Number.isFinite(saved)) return saved;
  const scoreboard = scoreboardForRecord(record);
  if (!scoreboard) return NaN;
  return scoreForRecordTeam(scoreboard, record.team, record.opponent);
}

function lowestWinningProbabilityForSide(record = {}, side = 'YES') {
  const score = finalTeamScoreForPrediction(record);
  if (!Number.isFinite(score) || record.marketType === 'moneyline-record') return null;
  const probabilities = predictionRungs(record).flatMap((rung) => {
    const line = Number(rung?.line ?? record.line);
    const probabilityYes = probabilityYesForRung(record, rung);
    if (!Number.isFinite(line) || probabilityYes == null) return [];
    const won = side === 'NO' ? score <= line : score > line;
    if (!won) return [];
    return [side === 'NO' ? 1 - probabilityYes : probabilityYes];
  });
  return probabilities.length ? Math.min(...probabilities) : null;
}

function compilePredictionProbabilityStats(records = [], committedTrades = []) {
  const totalPredictions = new Map();
  const playedPredictions = new Map();
  const predictionsByTicker = new Map();

  for (const record of records) {
    if (!record || typeof record !== 'object' || record.isQualifiedCandidate !== true) continue;
    const ladderKey = predictionLadderKey(record);
    const rungs = predictionRungs(record);
    for (const rung of rungs) {
      const ticker = String(rung?.ticker || '').trim();
      if (ticker) predictionsByTicker.set(ticker, { record, rung });
    }

    const selectedRung = rungs.find((rung) => rung?.ticker && rung.ticker === record.ticker) ||
      rungs.find((rung) => Number(rung?.line) === Number(record.line)) || rungs[0] || record;
    const finalized = isFinalizedProbabilityRecord(record);
    for (const side of ['YES', 'NO']) {
      const probability = finalized
        ? lowestWinningProbabilityForSide(record, side)
        : probabilityForStat(record, selectedRung, side);
      if (probability == null) continue;
      const key = side + '|' + ladderKey;
      const timestamp = timestampMilliseconds(record.timestamp || record.updatedAt || record.resolvedAt) || 0;
      const previous = totalPredictions.get(key);
      if (!previous || timestamp >= previous.timestamp) totalPredictions.set(key, { side, probability, timestamp });
    }
  }

  for (const trade of committedTrades) {
    if (!trade || !isCommittedProbabilityTrade(trade) || !isFinalizedProbabilityRecord(trade)) continue;
    const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
    const ticker = String(trade.ticker || '').trim();
    const matched = predictionsByTicker.get(ticker);
    const directProbability = probabilityForStat(trade, null, side);
    const probability = directProbability ?? (
      matched ? probabilityForStat(matched.record, matched.rung, side) : null
    );
    if (probability == null) continue;
    // Multiple pieces may fund one grouped Play Box order; count the matchup once.
    const key = side + '|' + (ticker || trade.sourceRecordId || trade.id);
    const timestamp = timestampMilliseconds(trade.timestamp || trade.resolvedAt) || 0;
    const previous = playedPredictions.get(key);
    if (!previous || timestamp >= previous.timestamp) playedPredictions.set(key, { side, probability, timestamp });
  }

  const averageFor = (map, side) => {
    const values = [...map.values()].filter((entry) => entry.side === side).map((entry) => entry.probability);
    return { value: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null, count: values.length };
  };
  const playedYes = averageFor(playedPredictions, 'YES');
  const playedNo = averageFor(playedPredictions, 'NO');
  const totalYes = averageFor(totalPredictions, 'YES');
  const totalNo = averageFor(totalPredictions, 'NO');
  const ladderKeys = new Set([...totalPredictions.keys()].map((key) => key.slice(key.indexOf('|') + 1)));
  return {
    playedYes: playedYes.value, playedNo: playedNo.value,
    playedYesCount: playedYes.count, playedNoCount: playedNo.count,
    totalYes: totalYes.value, totalNo: totalNo.value,
    totalYesCount: totalYes.count, totalNoCount: totalNo.count,
    totalCount: ladderKeys.size,
  };
}

function Dashboard({ dataFolder, activityFilter, onActivityFilter, refreshKey, paperMode, onNavigate, onActivity, onStartWeek, onAnalyzePiece, onRunSingleLineAnalysis, focusRecordId, onFocusRecordHandled, pieceSelections = {}, reviewCompletion = null, playBox = [], onAddToPlayBox, onRemoveFromPlayBox, onCommitPlayBox, committingPlayBox, kalshiConnected = false }) {
  const [records, setRecords] = useState([]);
  const [predictionProbabilityStats, setPredictionProbabilityStats] = useState({ playedYes: null, playedNo: null, playedYesCount: 0, playedNoCount: 0, totalYes: null, totalNo: null, totalYesCount: 0, totalNoCount: 0, totalCount: 0 });
  const [dashboardClock, setDashboardClock] = useState(Date.now());
  const [recordsExpanded, setRecordsExpanded] = useState(false);
  const [moneyLineRecordsExpanded, setMoneyLineRecordsExpanded] = useState(false);
  const [recordBucketExpanded, setRecordBucketExpanded] = useState({});
  const [moneyLineBucketExpanded, setMoneyLineBucketExpanded] = useState({});
  const [upcomingMatches, setUpcomingMatches] = useState([]);
  const [seasonProfiles, setSeasonProfiles] = useState([]);
  const [pieceEarnings, setPieceEarnings] = useState({});
  const [pieceCommitments, setPieceCommitments] = useState({});
  const [selectedPieceByRecord, setSelectedPieceByRecord] = useState(pieceSelections);
  const [recordRungIndex, setRecordRungIndex] = useState({});
  const [placingRecordId, setPlacingRecordId] = useState('');
  const [recordActionMessage, setRecordActionMessage] = useState({});
  const [committedLines, setCommittedLines] = useState([]);
  useEffect(() => {
    const root = dataFolder?.handle;
    if (!root) { setRecords([]); setSeasonProfiles([]); setCommittedLines([]); setPieceCommitments({}); setUpcomingMatches([]); return; }
    let cancelled = false;
    (async () => {
      const all = await readDashboardRecords(root);
      const historical = await readAllRecords(root);
      const profiles = await listSeasonProfiles(root);
      const pieceEntries = await Promise.all(profiles.map(async (profile) => {
        const trades = await readSeasonTrades(root, profile);
        // A verified losing resolution is authoritative: retire the piece even if
        // an older/stale profile snapshot still says active.
        const losingResolution = trades.find((trade) =>
          String(trade.resolutionStatus || '').toLowerCase() === 'resolved' &&
          (String(trade.outcome || '').toLowerCase() === 'lost' || String(trade.status || '').toLowerCase() === 'lost')
        );
        if (losingResolution && profile.activePlayer !== false) {
          const reason = losingResolution.scoreComparison
            ? losingResolution.scoreComparison + ' · actual score ' + (losingResolution.scoreTeam || 'team') + ' ' + (losingResolution.scoreTeamPoints ?? '—') + ' vs ' + (losingResolution.scoreOpponent || 'opponent') + ' ' + (losingResolution.scoreOpponentPoints ?? '—') + '; selected ' + String(losingResolution.side || '').toUpperCase() + ' did not win.'
            : 'The selected contract resolved as a loss.';
          profile = await updateSeasonProfile(root, profile.id, {
            activePlayer: false, status: 'inactive', selectedLines: [],
            currentWorth: confirmedWalletReturns(trades),
            inactiveSince: losingResolution.resolvedAt || new Date().toISOString(),
            inactiveReason: reason,
          });
          await archiveInactivePiece(root, profile, trades, reason);
        }
        // Trade ownership is determined by seasonPieceId, never by ticker:
        // multiple pieces may legitimately fund the same grouped Play Box order.
        const committed = hasCommittedSeasonPiece(profile, trades);
        const confirmedReturns = trades.reduce((sum, trade) => sum + (trade.walletReturnConfirmed === true ? (Number(trade.walletReturnedAmount) || 0) : 0), 0);
        const currentWorth = confirmedWalletReturns(trades);
        return {
          id: profile.id, profile, earnings: currentWorth, committed, trades,
          committedTrades: trades.filter(isCommittedPlayBoxTrade).map((trade) => ({
            id: trade.id, profileId: profile.id, paper: trade.paper === true,
            ticker: trade.ticker, side: String(trade.side || '').toUpperCase(),
            gameTime: trade.gameTime || trade.occurrenceTime || trade.eventTime || null,
            occurrenceTime: trade.occurrenceTime || trade.gameTime || null,
            eventTime: trade.eventTime || null, matchup: trade.matchup || trade.event || '', market: trade.market || '', line: trade.line ?? null,
            status: trade.status || 'Committed', sourceRecordId: trade.sourceRecordId || null,
            scoreboardStatus: trade.scoreboardStatus || trade.finalInterrogation?.scoreboard?.status || trade.resolutionDetails?.scoreboard?.status || trade.resolutionDetails?.audit?.scoreboardStatus || null,
          })),
        };
      }));
      const predictionStats = compilePredictionProbabilityStats(historical, pieceEntries.flatMap((entry) => entry.trades || []));
      if (!cancelled) setPredictionProbabilityStats(predictionStats);
      const currentProfiles = pieceEntries.map((entry) => entry.profile);
      if (!cancelled) {
        setSeasonProfiles(currentProfiles.filter((profile) => profile.activePlayer !== false && String(profile.status || 'active').toLowerCase() === 'active' && !profile.selectedLines?.some((line) => line?.ticker)));
        setPieceEarnings(Object.fromEntries(pieceEntries.map((entry) => [entry.id, entry.earnings])));
        setPieceCommitments(Object.fromEntries(pieceEntries.map((entry) => [entry.id, entry.committed])));
        setCommittedLines(pieceEntries.flatMap((entry) => entry.committedTrades));
        const upcoming = pieceEntries.flatMap((entry) => {
          const profile = entry.profile;
          const trades = entry.committedTrades.filter((trade) => !isFinalScoreboardGame(trade)).map((trade) => ({ ...trade, profileName: profile.name }));
          const committedTickers = new Set(trades.map((trade) => trade.ticker).filter(Boolean));
          // A committed Play Box trade supersedes its original open/selected
          // season-piece line. Show one card, with Committed as its state.
          const selected = (profile.selectedLines || []).filter((line) =>
            line?.ticker && !committedTickers.has(line.ticker) && !isFinalScoreboardGame(line)
          ).map((line) => ({ ...line, id: 'selected-' + profile.id + '-' + line.ticker, profileId: profile.id, profileName: profile.name, gameTime: scheduledMatchTime(line), status: 'Open' }));
          return [...trades, ...selected];
        }).map((match) => ({ ...match, gameTime: scheduledMatchTime(match) }))
          .filter((match) => { const time = Date.parse(match.gameTime || ''); return Number.isFinite(time) && time >= Date.now(); })
          .sort((a, b) => Date.parse(a.gameTime) - Date.parse(b.gameTime));
        setUpcomingMatches(upcoming);
      }
      if (!cancelled) {
        const dashboardRecords = all.filter((item) => !['dashboard-record', 'play-box'].includes(item.source) && !isFinalScoreboardGame(item)).map((item) => {
          const analyzedAt = finalInterrogationTimestamp(item);
          const scoreboard = scoreboardForRecord(item);
          const scoreboardUnverified = scoreboard?.verified === false ||
            normalizedScoreboardStatus(scoreboard?.status) === 'UNKNOWN';
          const stale = item.isQualifiedCandidate === true &&
            (analyzedAt == null || Date.now() - analyzedAt >= 2 * 60 * 60 * 1000);
          return { ...item, analysisBlocked: stale, scoreboardBlocked: item.isQualifiedCandidate === true && scoreboardUnverified };
        });
        setRecords(dashboardRecords);
        // A successful single-line review promotes that ticker to the record's
        // canonical rung. Restore the slider to that same rung after returning
        // from AI Predictions instead of retaining the pre-review slider index.
        setRecordRungIndex((old) => {
          const next = { ...old };
          for (const record of dashboardRecords) {
            const index = Array.isArray(record.ladderLines)
              ? record.ladderLines.findIndex((rung) => rung?.ticker === record.ticker)
              : -1;
            if (index >= 0) next[record.id] = index;
          }
          return next;
        });
      }
    })().catch(() => { if (!cancelled) setRecords([]); });
    return () => { cancelled = true; };
  }, [dataFolder, refreshKey]);

  useEffect(() => {
    const timer = window.setInterval(() => setDashboardClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!focusRecordId || !records.length) return;
    const target = records.find((record) => record.id === focusRecordId);
    if (!target) return;
    const bucketKey = expectedResolutionBucket(target).key;
    setRecordsExpanded(true);
    setRecordBucketExpanded((old) => ({ ...old, [bucketKey]: true }));
  }, [focusRecordId, records]);

  useEffect(() => {
    if (!focusRecordId || !recordsExpanded) return undefined;
    const target = records.find((record) => record.id === focusRecordId);
    if (!target) return undefined;
    const bucketKey = expectedResolutionBucket(target).key;
    if (!recordBucketExpanded[bucketKey]) return undefined;
    const firstFrame = window.requestAnimationFrame(() => {
      const secondFrame = window.requestAnimationFrame(() => {
        document.getElementById('dashboard-record-' + focusRecordId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        onFocusRecordHandled?.();
      });
      return () => window.cancelAnimationFrame(secondFrame);
    });
    return () => window.cancelAnimationFrame(firstFrame);
  }, [focusRecordId, records, recordsExpanded, recordBucketExpanded, onFocusRecordHandled]);

  useEffect(() => {
    const timer = window.setInterval(() => setRecords((old) => old.map((item) => {
      if (!item.isQualifiedCandidate) return item;
      const analyzedAt = finalInterrogationTimestamp(item);
      const scoreboard = scoreboardForRecord(item);
      const scoreboardUnverified = scoreboard?.verified === false ||
        normalizedScoreboardStatus(scoreboard?.status) === 'UNKNOWN';
      const stale = analyzedAt == null || Date.now() - analyzedAt >= 2 * 60 * 60 * 1000;
      return { ...item, analysisBlocked: stale, scoreboardBlocked: scoreboardUnverified };
    })), 15000);
    return () => window.clearInterval(timer);
  }, []);

  async function updateDashboardPiece(profile, patch) {
    try {
      const updated = await updateSeasonProfile(dataFolder.handle, profile.id, patch);
      setSeasonProfiles((old) => old.map((item) => item.id === updated.id ? updated : item));
      onActivity?.('SEASON_UPDATE', updated.name + ' updated');
    } catch (e) { console.error(e); }
  }
  async function startDashboardWeek(profile) { onStartWeek?.(profile); }
  async function placeDashboardRecord(record) {
    const profile = seasonProfiles.find((item) => item.id === selectedPieceByRecord[record.id]);
    if (!profile) { setRecordActionMessage((old) => ({ ...old, [record.id]: 'Select a season piece first.' })); return; }
    if (profile.paperMode !== true && !kalshiConnected) { setRecordActionMessage((old) => ({ ...old, [record.id]: 'Connect Kalshi before queuing a live order.' })); return; }
    if (profile.activePlayer === false || String(profile.status || 'active').toLowerCase() !== 'active') {
      setRecordActionMessage((old) => ({ ...old, [record.id]: 'This season piece is inactive.' })); return;
    }
    const allocation = Number(profile.originalAllocation ?? profile.initialBalance ?? profile.balance ?? profile.quotaValue);
    const price = Number(record.price);
    if (!(allocation > 0) || !(price > 0 && price < 100) || !record.ticker) {
      setRecordActionMessage((old) => ({ ...old, [record.id]: 'Missing valid allocation, saved price, or market ticker.' })); return;
    }
    setPlacingRecordId(record.id);
    setRecordActionMessage((old) => ({ ...old, [record.id]: '' }));
    try {
      await onAddToPlayBox?.(profile, {
        id: record.id, sourceRecordId: record.id, ticker: record.ticker,
        event: record.event || record.matchup || '', team: String(record.team || record.market || '').replace(/\s+over\s+.*$/i, '').trim(),
        league: record.league || String(record.ticker || '').match(/^KX([A-Z]+)TEAMTOTAL-/i)?.[1] || '', line: record.line ?? null, side: record.side || '',
        market: record.market || '', matchup: record.matchup || '',
        gameTime: record.gameTime || record.occurrenceTime || null, occurrenceTime: record.occurrenceTime || record.gameTime || null, closeTime: record.closeTime || record.expectedExpiration || null, expectedExpiration: record.expectedExpiration || null, eventTime: record.eventTime || null,
        price, probability: (Number(record.modelProbability ?? record.probability) || 0) > 1 ? (Number(record.modelProbability ?? record.probability) / 100) : (Number(record.modelProbability ?? record.probability) || 0),
        marketProbability: record.marketProbability ?? null, modelProbability: record.modelProbability ?? ((Number(record.probability) || 0) > 1 ? Number(record.probability) / 100 : record.probability) ?? null,
        edge: record.edge ?? null, finalInterrogation: record.finalInterrogation || null,
        resolutionDetails: record.finalInterrogation || record.context || null,
        source: 'dashboard-record',
      });
      setRecordActionMessage((old) => ({ ...old, [record.id]: 'Added to Play Box · ' + profile.name }));
      onActivity?.('PLAY_BOX_ADD', 'Dashboard selection queued · ' + (record.market || record.matchup) + ' · ' + profile.name);
    } catch (error) {
      setRecordActionMessage((old) => ({ ...old, [record.id]: error.message || 'Could not add this selection to Play Box.' }));
    } finally { setPlacingRecordId(''); }
  }

  const isMoneyLineRecord = (record) => record.marketType === 'moneyline-record' || /^KX[A-Z0-9]+GAME-/.test(String(record.ticker || '')) || /money.?line|game winner|to win/i.test(String(record.market || ''));
  const moneyLineRecords = records.filter(isMoneyLineRecord);
  const regularRecords = records.filter((record) => !isMoneyLineRecord(record));
  const qualifiedLadders = groupQualifiedReviewLadders(regularRecords);
  const ordinaryRecords = regularRecords.filter((record) => !record.isQualifiedCandidate);
  const moneyLineLadders = groupQualifiedReviewLadders(moneyLineRecords);
  const ordinaryMoneyLineRecords = moneyLineRecords.filter((record) => !record.isQualifiedCandidate);
  const bucketedQualifiedLadders = bucketByExpectedResolution(qualifiedLadders, (ladder) => ladder.lines[0] || {});
  const bucketedMoneyLineLadders = bucketByExpectedResolution(moneyLineLadders, (ladder) => ladder.lines[0] || {});
  const bucketedOrdinaryRecords = bucketByExpectedResolution(ordinaryRecords);
  const bucketedOrdinaryMoneyLineRecords = bucketByExpectedResolution(ordinaryMoneyLineRecords);
  const renderRecordRow = (r) => {
    const ladderLines = Array.isArray(r.ladderLines) ? r.ladderLines : [];
    const originalIndex = Math.max(0, ladderLines.findIndex((item) => item.ticker === r.ticker));
    const selectedIndex = Math.max(0, Math.min(
      Number.isInteger(recordRungIndex[r.id]) ? recordRungIndex[r.id] : originalIndex,
      Math.max(0, ladderLines.length - 1)
    ));
    const selectedRung = ladderLines[selectedIndex] || null;
    const isOriginalRung = !selectedRung || selectedRung.ticker === r.ticker;
    const selectedAskRaw = selectedRung
      ? (String(r.side || 'YES').toUpperCase() === 'NO'
          ? (isOriginalRung ? (r.noAsk ?? selectedRung.noAsk) : selectedRung.noAsk)
          : (isOriginalRung ? (r.yesAsk ?? selectedRung.yesAsk) : selectedRung.yesAsk))
      : (String(r.side || 'YES').toUpperCase() === 'NO' ? r.noAsk : r.yesAsk);
    const selectedAsk = selectedAskRaw != null && Number.isFinite(Number(selectedAskRaw)) ? Number(selectedAskRaw) : null;
    const savedRungProbabilityRaw = selectedRung?.modelAnalysis?.prediction?.probabilityYes ?? selectedRung?.modelProbabilityYes;
    const savedRungProbabilityYes = savedRungProbabilityRaw == null ? NaN : Number(savedRungProbabilityRaw);
    const rungProbability = Number.isFinite(savedRungProbabilityYes) && savedRungProbabilityYes > 0 && savedRungProbabilityYes <= 1
      ? (String(r.side || 'YES').toUpperCase() === 'NO' ? 1 - savedRungProbabilityYes : savedRungProbabilityYes)
      : selectedRung?.sideProbability != null && Number(selectedRung.sideProbability) > 0 && Number(selectedRung.sideProbability) <= 1
        ? Number(selectedRung.sideProbability) : null;
    const selectedRungFinalInterrogation = selectedRung?.finalInterrogation || (isOriginalRung ? r.finalInterrogation : null);
    const selectedRungInterrogatedAt = selectedRung?.finalInterrogatedAt || selectedRung?.singleLineAnalyzedAt ||
      selectedRung?.finalInterrogation?.interrogatedAt || selectedRung?.finalInterrogation?.completedAt ||
      selectedRung?.finalInterrogation?.timestamp ||
      (isOriginalRung ? (r.finalInterrogatedAt || r.singleLineAnalyzedAt || r.finalInterrogation?.interrogatedAt || r.finalInterrogation?.completedAt || r.finalInterrogation?.timestamp) : null);
    const selectedRungInterrogatedMs = Date.parse(selectedRungInterrogatedAt || '');
    const persistedPlacementReviewAt = selectedRung?.placementReviewClearedAt || (isOriginalRung ? r.placementReviewClearedAt : null);
    const persistedPlacementReviewMs = Date.parse(persistedPlacementReviewAt || '');
    const persistedPlacementReviewFresh = Number.isFinite(persistedPlacementReviewMs) && Date.now() - persistedPlacementReviewMs < 2 * 60 * 60 * 1000;
    const reviewCompletionFresh = reviewCompletion?.recordId === r.id &&
      String(reviewCompletion.side || '').toUpperCase() === String(r.side || 'YES').toUpperCase() &&
      Number.isFinite(Number(reviewCompletion.completedAt)) && Date.now() - Number(reviewCompletion.completedAt) < 2 * 60 * 60 * 1000;
    const reviewCompletedForSelectedRung = reviewCompletionFresh && (
      reviewCompletion.mode === 'full-ladder-update' || reviewCompletion.ticker === (selectedRung?.ticker || r.ticker)
    );
    const selectedRungIsStale = !reviewCompletedForSelectedRung && !persistedPlacementReviewFresh &&
      (!Number.isFinite(selectedRungInterrogatedMs) || Date.now() - selectedRungInterrogatedMs > 2 * 60 * 60 * 1000);
    const savedFinalProbabilityRaw = selectedRung?.finalSideProbability != null
      ? Number(selectedRung.finalSideProbability)
      : (isOriginalRung && r.finalSideProbability != null ? Number(r.finalSideProbability) : NaN);
    const hasEvaluatedFinalProbability = (
      selectedRung
        ? (selectedRung.finalProbabilityEvaluated === true || selectedRungFinalInterrogation?.interrogation?.probabilityEvaluated === true)
        : (r.finalProbabilityEvaluated === true || r.finalInterrogation?.interrogation?.probabilityEvaluated === true)
    ) && Number.isFinite(savedFinalProbabilityRaw) && savedFinalProbabilityRaw >= 0 && savedFinalProbabilityRaw <= 1;
    const savedFinalProbability = hasEvaluatedFinalProbability ? savedFinalProbabilityRaw : null;
    // A legacy placeholder or an eligibility-only review must never override
    // the probability actually saved for this rung by AnalyzeMarket.
    const storedRecordProbabilityRaw = r.modelProbability ?? r.probability;
    const storedRecordProbabilityNumber = storedRecordProbabilityRaw == null ? NaN : Number(storedRecordProbabilityRaw);
    const storedRecordProbability = Number.isFinite(storedRecordProbabilityNumber)
      ? (storedRecordProbabilityNumber > 1 ? storedRecordProbabilityNumber / 100 : storedRecordProbabilityNumber)
      : null;
    // A zero inserted as a missing-value default is not a measured model
    // probability. Keep it unavailable unless Final Interrogation explicitly
    // evaluated and saved a zero (handled above).
    const usableStoredRecordProbability = storedRecordProbability != null &&
      storedRecordProbability > 0 && storedRecordProbability <= 1
      ? storedRecordProbability : null;
    const modelProbabilityValue = savedFinalProbability != null
      ? savedFinalProbability
      : rungProbability != null && Number.isFinite(rungProbability) && rungProbability >= 0 && rungProbability <= 1
        ? rungProbability
         : usableStoredRecordProbability != null
          ? usableStoredRecordProbability
          : null;
    const displayRecord = {
      ...r,
      ticker: selectedRung?.ticker || r.ticker,
      line: selectedRung?.line ?? r.line,
      price: selectedAsk != null ? Math.round(selectedAsk * 100) : Number(r.price),
      yesAsk: isOriginalRung ? (r.yesAsk ?? selectedRung?.yesAsk) : selectedRung?.yesAsk,
      noAsk: isOriginalRung ? (r.noAsk ?? selectedRung?.noAsk) : selectedRung?.noAsk,
      modelProbability: modelProbabilityValue,
      finalSideProbability: savedFinalProbability,
      marketProbability: selectedAsk ?? r.marketProbability,
      payoutMultiple: selectedAsk != null && selectedAsk > 0 ? 1 / selectedAsk : r.payoutMultiple,
      analysisBlocked: selectedRung ? selectedRungIsStale : (reviewCompletedForSelectedRung ? false : r.analysisBlocked),
      analysisNeedsReviewForSelectedRung: !!selectedRung && !isOriginalRung && selectedRungIsStale,
      finalVerdict: isOriginalRung ? r.finalVerdict : (selectedRung?.finalVerdict || 'REVIEW'),
      finalInterrogation: isOriginalRung ? r.finalInterrogation : selectedRungFinalInterrogation,
    };
    const price = Number(displayRecord.price);
    // The currently selected side's executable ask is authoritative; never let a
    // stale saved multiplier override a fresh rung quote.
    const payout = selectedAsk != null && selectedAsk > 0
      ? (1 / selectedAsk).toFixed(2) + 'x'
      : price > 0 ? (100 / price).toFixed(2) + 'x' : '—';
    const yesQuoteText = displayRecord.yesAsk != null ? Math.round(Number(displayRecord.yesAsk) * 100) + '¢' : '—';
    const noQuoteText = displayRecord.noAsk != null ? Math.round(Number(displayRecord.noAsk) * 100) + '¢' : '—';
    const eligiblePieces = seasonProfiles.filter((p) =>
      p.activePlayer !== false &&
      String(p.status || 'active').toLowerCase() === 'active' &&
      (p.paperMode === true) === paperMode &&
      Number(p.originalAllocation ?? p.initialBalance ?? p.balance ?? p.quotaValue) > 0 &&
      pieceCommitments[p.id] !== true &&
      !playBox.some((item) => item.profileId === p.id)
    );
    const selectedId = selectedPieceByRecord[r.id] || '';
    const selectedPiece = eligiblePieces.find((p) => p.id === selectedId);
    const committed = selectedPiece ? pieceCommitments[selectedPiece.id] === true : false;
    const alreadyCommittedInMode = committedLines.some((trade) =>
      trade.paper === paperMode &&
      trade.ticker === displayRecord.ticker &&
      trade.side === String(displayRecord.side || '').toUpperCase()
    );
    const queuedForPiece = playBox.some((item) => item.profileId === selectedId && item.sourceRecordId === r.id);
    // Review is advisory: verdict, analysis age, and scoreboard-verification
    // labels do not independently prevent staging a bet. Placement safeguards
    // below still block duplicate commitments and invalid/ineligible orders.
    const needsSingleLineReview = !!displayRecord.isQualifiedCandidate && (displayRecord.analysisNeedsReviewForSelectedRung || displayRecord.analysisBlocked);
    const reviewProfile = selectedPiece || seasonProfiles.find((p) => p.id === r.seasonPieceId) || seasonProfiles.find((p) => p.activePlayer !== false) || null;
    const canReviewSelection = !!reviewProfile && !!dataFolder?.handle;
    const canQueueSelection = !!selectedPiece && !committed && !alreadyCommittedInMode && !queuedForPiece && !!displayRecord.ticker && price > 0 && price < 100 && (selectedPiece.paperMode === true || kalshiConnected);
    return <tr key={r.id}>
      <td>{r.isQualifiedCandidate ? <>{displayRecord.line ?? '—'}{ladderLines.length > 0 && <div className="record-ladder-slider" style={{display:'flex',alignItems:'center',gap:6,marginTop:5}}><input type="range" min="0" max={Math.max(0,ladderLines.length - 1)} step="1" value={selectedIndex} onChange={(event) => setRecordRungIndex((old) => ({ ...old, [r.id]: Number(event.target.value) }))} aria-label={'Select ladder rung for ' + (r.matchup || r.team || r.ticker)}/><small>{displayRecord.side} · {displayRecord.line}</small></div>}{r.buyoutArrow && <small className={`buyout-trend ${r.buyoutArrow === '↑' ? 'up' : r.buyoutArrow === '↓' ? 'down' : ''}`}>{r.buyoutArrow} {Number(r.buyoutChangePoints || 0).toFixed(1)} pts</small>}{r.buyoutSignal && <strong className={`buyout-flag ${r.buyoutSignal}`}>! {String(r.buyoutSignal).toUpperCase()} · {r.slowPaceExplanation || 'Pacing review pending'}</strong>}</> : new Date(r.timestamp).toLocaleString()}</td>
      {!r.isQualifiedCandidate && <td>{r.matchup}</td>}
      {!r.isQualifiedCandidate && <td>{r.market}</td>}
      <td><div className="record-side-toggle">
        <span className={String(displayRecord.side || 'YES').toUpperCase() === 'YES' ? 'record-side-active' : ''}>YES</span>
        <button
          type="button"
          className="secondary-btn record-side-flip"
          aria-label={'Flip ' + (displayRecord.side || 'YES') + ' side for ' + (r.matchup || r.ticker)}
          title="Flip this record between YES and NO"
          onClick={async () => {
            const currentSide = String(displayRecord.side || r.side || 'YES').toUpperCase();
            const nextSide = currentSide === 'YES' ? 'NO' : 'YES';
            const oppositeAskRaw = selectedRung
              ? (nextSide === 'NO'
                  ? (isOriginalRung ? (r.noAsk ?? selectedRung.noAsk) : selectedRung.noAsk)
                  : (isOriginalRung ? (r.yesAsk ?? selectedRung.yesAsk) : selectedRung.yesAsk))
              : (nextSide === 'NO' ? r.noAsk : r.yesAsk);
            const oppositeAsk = oppositeAskRaw != null && Number.isFinite(Number(oppositeAskRaw)) ? Number(oppositeAskRaw) : null;
            const flippedProbability = modelProbabilityValue != null ? Math.max(0, Math.min(1, 1 - modelProbabilityValue)) : null;
            const patch = {
              side: nextSide,
              ...(oppositeAsk != null ? { price: Math.round(oppositeAsk * 100), marketProbability: oppositeAsk, payoutMultiple: oppositeAsk > 0 ? 1 / oppositeAsk : null, quoteUpdatedAt: new Date().toISOString() } : {}),
              ...(flippedProbability != null ? { probability: flippedProbability, modelProbability: flippedProbability, finalSideProbability: hasEvaluatedFinalProbability ? 1 - savedFinalProbability : null } : {}),
              ...(r.isQualifiedCandidate ? { finalVerdict: 'REVIEW', analysisBlocked: true, sideFlippedAt: new Date().toISOString() } : {}),
            };
            try {
              const persisted = await updateTradeRecord(dataFolder.handle, r.id, patch);
              if (!persisted) throw new Error('Record could not be found in saved dashboard data.');
              setRecords((old) => old.map((item) => item.id === r.id ? { ...item, ...persisted, ...patch } : item));
              setRecordActionMessage((old) => ({ ...old, [r.id]: 'Side changed to ' + nextSide + (r.isQualifiedCandidate ? ' · run a fresh single-line analysis before placing.' : '') }));
              onActivity?.('RECORD_SIDE_FLIPPED', 'Dashboard record side changed to ' + nextSide + ' · ' + (r.market || r.matchup || r.ticker));
            } catch (error) {
              setRecordActionMessage((old) => ({ ...old, [r.id]: error.message || 'Could not change record side.' }));
            }
          }}
        >Flip</button>
        <span className={String(displayRecord.side || 'YES').toUpperCase() === 'NO' ? 'record-side-active' : ''}>NO</span>
      </div></td>
      <td>{Number.isFinite(modelProbabilityValue) ? Math.round(modelProbabilityValue * 100) + '%' : '—'}</td>
      <td><span title="Current YES and NO asks">YES {yesQuoteText} · NO {noQuoteText}</span><small className="record-selected-price">Selected {displayRecord.side} · {displayRecord.price}¢</small></td><td>{payout}</td>
      <td><span className="status-pill">{displayRecord.isQualifiedCandidate ? (displayRecord.analysisNeedsReviewForSelectedRung ? 'REVIEW · RUNG NOT ANALYZED' : displayRecord.analysisBlocked ? 'BLOCKED · ANALYSIS STALE' : displayRecord.scoreboardBlocked ? 'REVIEW · SCOREBOARD UNVERIFIED' : (displayRecord.finalVerdict || 'OPEN')) : (displayRecord.status || 'open')}</span></td>
      <td><div className="record-place-control">
        <select value={selectedId} onChange={(event) => setSelectedPieceByRecord((old) => ({ ...old, [r.id]: event.target.value }))}>
          <option value="">Select piece</option>
          {eligiblePieces.map((p) => <option key={p.id} value={p.id}>{p.name + ' · ' + (p.paperMode ? 'Paper' : 'Live') + ' · ' + String.fromCharCode(36) + Number(p.originalAllocation ?? p.initialBalance ?? p.balance ?? p.quotaValue).toFixed(2)}</option>)}
        </select>
        <button className="secondary-btn" disabled={placingRecordId === r.id || (needsSingleLineReview ? !canReviewSelection : !canQueueSelection)} onClick={() => needsSingleLineReview ? onRunSingleLineAnalysis?.(reviewProfile, { ...displayRecord, ...(selectedRung ? { ticker: selectedRung.ticker, line: selectedRung.line, yesAsk: selectedRung.yesAsk ?? displayRecord.yesAsk, noAsk: selectedRung.noAsk ?? displayRecord.noAsk } : {}), side: displayRecord.side || r.side || 'YES' }) : placeDashboardRecord(displayRecord)}>{placingRecordId === r.id ? 'Adding…' : queuedForPiece ? 'In Play Box' : alreadyCommittedInMode ? 'Already placed' : committed ? 'Piece committed' : needsSingleLineReview ? 'Review' : selectedPiece ? 'Add to Play Box' : 'Select piece'}</button>
        {displayRecord.isQualifiedCandidate && (needsSingleLineReview || displayRecord.scoreboardBlocked || String(displayRecord.finalVerdict || '').toUpperCase() !== 'KEEP') && <small className="record-action-message">{needsSingleLineReview ? 'Run Review to refresh this rung. When it returns, this action switches to Add to Play Box; the verdict itself does not lock placement.' : displayRecord.scoreboardBlocked ? 'The live scoreboard is unverified. This review status is advisory, not a placement lock.' : 'Final Interrogation did not return KEEP. This verdict is advisory, not a placement lock.'}</small>}
        {recordActionMessage[r.id] && <small className="record-action-message">{recordActionMessage[r.id]}</small>}
        {committed && <small className="record-action-message">Piece already committed this week.</small>}
        {queuedForPiece && <small className="record-action-message">This piece is in the Play Box.</small>}
        {alreadyCommittedInMode && <small className="record-action-message">Already committed · {paperMode ? 'Paper' : 'Live'}.</small>}
      </div></td>
      <td><button className="danger-text-btn" onClick={async () => { await deleteTrade(dataFolder.handle, r.id); setRecords((old) => old.filter((item) => item.id !== r.id)); onActivity?.('RECORD_REMOVED', 'Record removed · ' + (r.market || r.matchup)); }}>Remove</button></td>
    </tr>;
  };

  // Warm the local market cache when Dashboard opens; the scanner viewer stays collapsed.
  useEffect(() => {
    const root = dataFolder?.handle;
    if (!root) return;
    let cancelled = false;
    (async () => {
      const fresh = await isCacheFresh(root);
      if (fresh) return;
      const markets = await fetchSportsMarkets();
      if (!cancelled && markets.length) await appendCacheBatch(root, markets);
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [dataFolder]);
  return <>
    <div className="page-heading">
      <div><div className="eyebrow">OVERVIEW</div><h1>Dashboard</h1><p>Your sports-market intelligence at a glance.</p></div>
      <button className="secondary-btn"><RefreshCw size={15}/> Refresh data</button>
    </div>
    {paperMode ? (
      <div className="notice"><div className="notice-icon"><ShieldCheck size={19}/></div><div><b>Paper mode is active</b><span>All predictions are simulated. No real-money orders are being placed.</span></div><span className="live-dot"></span></div>
    ) : (
      <div className="notice notice-live"><div className="notice-icon live"><ShieldAlert size={19}/></div><div><b>Live mode is active</b><span>Recommendations are treated as real trades. Paper mode is off.</span></div><span className="live-dot live"></span></div>
    )}
    <div className="stats-grid">
      <StatCard title="Probability win % · played games" value={"YES " + (predictionProbabilityStats.playedYes == null ? "—" : (predictionProbabilityStats.playedYes * 100).toFixed(1) + "%") + " · NO " + (predictionProbabilityStats.playedNo == null ? "—" : (predictionProbabilityStats.playedNo * 100).toFixed(1) + "%")} note={"(Highest payout @ this probability)\nTotal Matches · YES " + (predictionProbabilityStats.totalYes == null ? "—" : (predictionProbabilityStats.totalYes * 100).toFixed(1) + "%") + " / NO " + (predictionProbabilityStats.totalNo == null ? "—" : (predictionProbabilityStats.totalNo * 100).toFixed(1) + "%") + " · " + predictionProbabilityStats.totalCount + " predicted ladders"} icon={Radar}/>
      <StatCard title="Paper predictions" value="0" note="No predictions recorded yet" icon={BrainCircuit} tone="purple"/>
      <StatCard title="Verified win rate" value="—" note="Requires resolved predictions" icon={Target} tone="green"/>
      <StatCard title="Simulated P/L" value="$0.00" note="No simulated trades yet" icon={ChartNoAxesCombined} tone="blue"/>
    </div>
    <div className="content-grid">
      <section className="panel play-box-panel">
        <div className="panel-heading"><div><h2>Play Box · {playBox.length}</h2><p>Selections are staged here. No bets are committed until you commit the full box.</p></div><button className="primary-btn" disabled={!playBox.length || committingPlayBox} onClick={onCommitPlayBox}>{committingPlayBox ? 'Committing…' : 'Commit Play Box'}</button></div>
        {playBox.length ? (
          <div className="table-wrap"><table><thead><tr><th>PIECE</th><th>MATCHUP</th><th>CONTRACT</th><th>ALLOCATION / COMBINED TOTAL</th><th>STATUS</th><th></th></tr></thead><tbody>{playBox.map((item) => <tr key={item.id}><td>{item.pieceName}</td><td>{item.matchup || item.event}</td><td>{item.side} {item.line} · {item.ticker}</td><td>$ {Number(item.allocation || 0).toFixed(2)} · Combined line total: $ {playBox.filter((entry) => entry.ticker === item.ticker && entry.side === item.side && entry.line === item.line && entry.paper === item.paper).reduce((sum, entry) => sum + Number(entry.allocation || 0), 0).toFixed(2)}</td><td><span className="status-pill">In Play Box · {item.paper ? 'Paper' : 'Live'}</span></td><td><button className="danger-text-btn" onClick={async () => { try { await onRemoveFromPlayBox?.(item); } catch (error) { window.alert(error.message || 'Could not remove Play Box item.'); } }}>Remove</button></td></tr>)}</tbody></table></div>
        ) : <div className="empty-state"><b>Play Box is empty</b><span>Add selections from Dashboard records or the AI piece selection.</span></div>}
        <div className="panel-heading dashboard-records-heading records-section-heading">
          <div><h2>Records · {records.length}</h2><p>Qualified-review candidates grouped into matchup ladders. Rebuilt after each piece starts its week.</p></div>
          <div className="record-panel-actions">
            {playBox.length > 0 && <button className="secondary-btn" onClick={() => setRecordsExpanded(false)}>Go to Playbox</button>}
            <button className="secondary-btn" aria-expanded={recordsExpanded} onClick={() => setRecordsExpanded((value) => !value)}>{recordsExpanded ? 'Collapse Records' : 'Expand Records'}</button>
          </div>
        </div>
        {recordsExpanded && <>
        {records.length ? (
          <div className="records-ladder-list" style={{display:'grid',gap:14}}>
            {bucketedQualifiedLadders.map((bucket) => <React.Fragment key={bucket.key}>
              <section className="panel resolution-bucket-heading records-resolution-bucket"><div className="panel-heading"><div><h3>{bucket.label}</h3><p>{bucket.items.length} saved record{bucket.items.length === 1 ? '' : 's'} · expected-resolution window</p></div><button className="secondary-btn" aria-expanded={!!recordBucketExpanded[bucket.key]} onClick={() => setRecordBucketExpanded((old) => ({ ...old, [bucket.key]: !old[bucket.key] }))}>{recordBucketExpanded[bucket.key] ? 'Collapse bucket' : 'Expand bucket'}</button></div></section>
              {recordBucketExpanded[bucket.key] && <div className="resolution-bucket-scroll records-bucket-scroll">{bucket.items.map((ladder) => {
                const first = ladder.lines[0];
                const sourcePiece = seasonProfiles.find((piece) => piece.id === first.seasonPieceId);
                const headerLadderLines = Array.isArray(first.ladderLines) ? first.ladderLines : [];
                const headerOriginalIndex = Math.max(0, headerLadderLines.findIndex((item) => item.ticker === first.ticker));
                const headerSelectedIndex = Math.max(0, Math.min(
                  Number.isInteger(recordRungIndex[first.id]) ? recordRungIndex[first.id] : headerOriginalIndex,
                  Math.max(0, headerLadderLines.length - 1)
                ));
                const headerSelectedRung = headerLadderLines[headerSelectedIndex] || null;
                const headerUpdateCompleted = reviewCompletion?.recordId === first.id &&
                  reviewCompletion.mode === 'full-ladder-update' &&
                  String(reviewCompletion.side || '').toUpperCase() === String(first.side || 'YES').toUpperCase() &&
                  Number.isFinite(Number(reviewCompletion.completedAt)) && Date.now() - Number(reviewCompletion.completedAt) < 2 * 60 * 60 * 1000;
                const headerReviewRecord = headerSelectedRung ? {
                  ...first, ticker: headerSelectedRung.ticker, line: headerSelectedRung.line,
                  yesAsk: headerSelectedRung.yesAsk ?? first.yesAsk,
                  noAsk: headerSelectedRung.noAsk ?? first.noAsk,
                } : first;
                return <section className="panel qualified-record-ladder" id={'dashboard-record-' + first.id} key={ladder.key} style={{padding:14}}>
                  <div className="panel-heading" style={{marginBottom:10}}>
                    <div>
                      <h3 style={{margin:0}}>{first.matchup || first.event || first.market || 'Qualified matchup'}</h3>
                      <p style={{marginTop:4}}>{first.league || String(first.ticker || '').match(/^KX([A-Z]+)TEAMTOTAL-/i)?.[1] || 'Team total'} · {first.season ? 'Season ' + first.season : ''}{first.week ? ' · ' + first.week : ''}{sourcePiece ? ' · ' + sourcePiece.name : ''} · {ladder.lines.length} qualified rungs</p>
                    </div>
                    <div className="qualified-ladder-controls">
                      <small className="qualified-ladder-elapsed" title={finalInterrogationTimestamp(first) == null ? 'No Final Interrogation timestamp saved' : new Date(finalInterrogationTimestamp(first)).toLocaleString()}>Last Final Interrogation · {formatElapsedSince(finalInterrogationTimestamp(first), dashboardClock)}</small>
                      <button className="secondary-btn qualified-ladder-update" disabled={!first.isQualifiedCandidate || !dataFolder?.handle} title={headerUpdateCompleted ? 'Full ladder model analysis and Final Interrogation completed' : 'Reanalyze every rung and rerun Final Interrogation'} onClick={() => onRunSingleLineAnalysis?.(sourcePiece || seasonProfiles.find((piece) => piece.id === first.seasonPieceId) || seasonProfiles.find((piece) => piece.activePlayer !== false) || null, headerReviewRecord, { fullLadder: true })}><RefreshCw size={13}/> {headerUpdateCompleted ? 'Updated' : 'Update'}</button>
                      <span className={`dashboard-event-status ${dashboardEventStatusClass(first)}`}>{dashboardEventStatus(first, dashboardClock)}</span><span className="status-pill">Qualified review ladder</span>
                    </div>
                  </div>
                  <div className="table-wrap"><table>
                    <thead><tr><th>LINE</th><th>SIDE</th><th>MODEL / FINAL PROB.</th><th>PRICE</th><th>PAYOUT</th><th>VERDICT</th><th>PLACE BET</th><th>ACTION</th></tr></thead>
                    <tbody>{ladder.lines.map(renderRecordRow)}</tbody>
                  </table></div>
                  <details className="verdict-reason-disclosure">
                    <summary>Display Reason</summary>
                    <div className="verdict-reason-scroll">{verdictReasonForRecord(first)}</div>
                  </details>
                </section>;
              })}</div>}
            </React.Fragment>)}
            {bucketedOrdinaryRecords.map((bucket) => <section className="panel" key={'other-' + bucket.key} style={{padding:14}}>
              <div className="panel-heading"><div><h3 style={{margin:0}}>Other records · {bucket.label}</h3><p>{bucket.items.length} non-qualified prediction records in this resolution window.</p></div><button className="secondary-btn" aria-expanded={!!recordBucketExpanded['other-' + bucket.key]} onClick={() => setRecordBucketExpanded((old) => ({ ...old, ['other-' + bucket.key]: !old['other-' + bucket.key] }))}>{recordBucketExpanded['other-' + bucket.key] ? 'Collapse bucket' : 'Expand bucket'}</button></div>
              {recordBucketExpanded['other-' + bucket.key] && <div className="table-wrap bucket-record-table-scroll"><table>
                <thead><tr><th>RECORDED</th><th>MATCHUP</th><th>MARKET</th><th>SIDE</th><th>MODEL PROB.</th><th>PRICE</th><th>PAYOUT</th><th>STATUS</th><th>PLACE BET</th><th>ACTION</th></tr></thead>
                <tbody>{bucket.items.map(renderRecordRow)}</tbody>
              </table></div>}
            </section>)}
          </div>
        ) : <div className="empty-state"><div className="empty-icon"><ClipboardList size={22}/></div><b>No records yet</b><span>Run an analysis to populate this Records box with qualified matchup ladders.</span><div style={{display:'flex',gap:10,justifyContent:'center',flexWrap:'wrap',marginTop:12}}><button className="primary-btn" onClick={() => onNavigate?.('AI Predictions')}><BrainCircuit size={15}/> Run Analysis</button>{seasonProfiles.length === 0 && <button className="secondary-btn" onClick={() => onNavigate?.('Season Manager')}><ClipboardList size={15}/> Season Manager</button>}</div></div>}
        <div className="table-foot"><span>Saved locally in your season/week records</span><span>{qualifiedLadders.length} ladders · {records.length} records</span></div>
        </>}
        <div className="money-line-records-section">
          <div className="panel-heading dashboard-records-heading money-line-section-heading"><div><h3>Money-Line-Records · {moneyLineRecords.length}</h3><p>Game-winner and money-line records, separate from the main matchup ladders.</p></div>
            <button className="secondary-btn" aria-expanded={moneyLineRecordsExpanded} onClick={() => setMoneyLineRecordsExpanded((value) => !value)}>{moneyLineRecordsExpanded ? 'Collapse Money-Line-Records' : 'Expand Money-Line-Records'}</button></div>
          {moneyLineRecordsExpanded && (moneyLineRecords.length ? <div className="records-ladder-list" style={{display:'grid',gap:14}}>
            {bucketedMoneyLineLadders.map((bucket) => <React.Fragment key={'moneyline-' + bucket.key}>
              <section className="panel resolution-bucket-heading money-line-resolution-bucket"><div className="panel-heading"><div><h3>{bucket.label}</h3><p>{bucket.items.length} Money-Line record{bucket.items.length === 1 ? '' : 's'} · expected-resolution window</p></div><button className="secondary-btn" aria-expanded={!!moneyLineBucketExpanded[bucket.key]} onClick={() => setMoneyLineBucketExpanded((old) => ({ ...old, [bucket.key]: !old[bucket.key] }))}>{moneyLineBucketExpanded[bucket.key] ? 'Collapse bucket' : 'Expand bucket'}</button></div></section>
              {moneyLineBucketExpanded[bucket.key] && <div className="resolution-bucket-scroll money-line-bucket-scroll">{bucket.items.map((ladder) => <section className="panel qualified-record-ladder" key={ladder.key} style={{padding:14}}><div className="panel-heading"><div><h3 style={{margin:0}}>{ladder.lines[0].matchup || ladder.lines[0].event || ladder.lines[0].market || 'Money-line matchup'}</h3><p>{ladder.lines.length} qualified money-line records</p></div><span className={`dashboard-event-status ${dashboardEventStatusClass(ladder.lines[0])}`}>{dashboardEventStatus(ladder.lines[0], dashboardClock)}</span></div>
                <div className="table-wrap"><table><thead><tr><th>LINE</th><th>SIDE</th><th>MODEL / FINAL PROB.</th><th>PRICE</th><th>PAYOUT</th><th>VERDICT</th><th>PLACE BET</th><th>ACTION</th></tr></thead><tbody>{ladder.lines.map(renderRecordRow)}</tbody></table></div>
                <details className="verdict-reason-disclosure"><summary>Display Reason</summary><div className="verdict-reason-scroll">{verdictReasonForRecord(ladder.lines[0])}</div></details>
              </section>)}</div>}
            </React.Fragment>)}
            {bucketedOrdinaryMoneyLineRecords.map((bucket) => <section className="panel" key={'other-moneyline-' + bucket.key} style={{padding:14}}><div className="panel-heading"><h3>Other money-line records · {bucket.label}</h3></div><div className="table-wrap bucket-record-table-scroll"><table><thead><tr><th>RECORDED</th><th>MATCHUP</th><th>MARKET</th><th>SIDE</th><th>MODEL PROB.</th><th>PRICE</th><th>PAYOUT</th><th>STATUS</th><th>PLACE BET</th><th>ACTION</th></tr></thead><tbody>{bucket.items.map(renderRecordRow)}</tbody></table></div></section>)}
          </div> : <div className="empty-state"><b>No money-line records yet</b><span>Game-winner records will appear here.</span></div>)}
        </div>
      </section>
    </div>
    <section className="season-pieces-section">
      <div className="season-pieces-heading"><div><h2>Season pieces</h2><p>Shared season-piece entries. Open a piece to edit its strategy and message it.</p></div><span>{seasonProfiles.filter((item) => item.activePlayer !== false).length} active</span></div>
      {seasonProfiles.length ? <div className="season-pieces-grid game-day-piece-carousel">{seasonProfiles.map((profile) => <SeasonPieceEntry
        key={profile.id}
        profile={profile}
        earnings={pieceEarnings[profile.id] || 0}
        onUpdate={updateDashboardPiece}
        onStartWeek={startDashboardWeek}
        onAnalyze={onAnalyzePiece}
        onNavigate={onNavigate}
      />)}</div> : <div className="season-pieces-empty">No season pieces yet. Create your first one in Season Manager.</div>}
    </section>
    <section className="panel dashboard-upcoming-matches">
      <div className="panel-heading"><div><h2>Upcoming matches · {upcomingMatches.length}</h2><p>One entry per season-piece matchup. Committed replaces its earlier open selection.</p></div></div>
      {upcomingMatches.length ? <div className="dashboard-upcoming-carousel">{upcomingMatches.map((match) => <article className="dashboard-upcoming-card" key={match.id || match.ticker}>
        <small>{match.profileName || 'Season piece'} · {match.status || 'Scheduled'}</small><b>{match.matchup || match.event || match.team || match.market || match.ticker}</b>
        <span>{match.market || match.side || 'Matchup'}{match.line != null ? ' · ' + match.line : ''}</span><time>{new Date(match.gameTime || match.occurrenceTime || match.eventTime).toLocaleString()}</time>
      </article>)}</div> : <div className="empty-state"><b>No upcoming matches</b><span>Matches with a future start time will appear here when assigned to a season piece.</span></div>}
    </section>
    <LatestActivity dataFolder={dataFolder} filter={activityFilter} onFilterChange={onActivityFilter} key={refreshKey} />
  </>;
}

function Placeholder({ page }) {
  const item = nav.find(n => n.label === page);
  const Icon = item?.icon || Activity;
  const descriptions = {
    'Game Day': 'Track season-piece earnings, active players, scheduled games and weekly starts.',
    'Performance Analytics': 'Measure prediction accuracy, simulated returns and performance by sport.',
    'Prediction History': 'Inspect the append-only TXT prediction and results history.',
    'Configuration': 'Configure probability thresholds, payout targets, data sources and risk limits.',
    'System Logs': 'Review scanner runs, data-feed health and prediction-engine events.'
  };
  return <div className="placeholder panel"><div className="placeholder-icon"><Icon size={25}/></div><div className="eyebrow">WORKSPACE MODULE</div><h1>{page}</h1><p>{descriptions[page]}</p><div className="coming">Module shell ready · integration pending</div></div>;
}

export default function App() {
  const [active, setActive] = useState('Dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [dataFolder, setDataFolder] = useState(null);
  const [paperMode, setPaperMode] = useState(true);
  const [activityFilter, setActivityFilter] = useState('all');
  const [refreshKey, setRefreshKey] = useState(0);
  const [kalshiAccount, setKalshiAccount] = useState(null);
  const [scanRequest, setScanRequest] = useState(null);
  const [dashboardFocusRecordId, setDashboardFocusRecordId] = useState('');
  const [dashboardPieceSelections, setDashboardPieceSelections] = useState({});
  const [dashboardReviewCompletion, setDashboardReviewCompletion] = useState(null);
  const [playBox, setPlayBox] = useState([]);
  const [committingPlayBox, setCommittingPlayBox] = useState(false);
  const [autoPlayLock, setAutoPlayLock] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);


  useEffect(() => {
    const root = dataFolder?.handle;
    if (!root) { setNotifications([]); return; }
    readNotifications(root).then(setNotifications).catch(() => setNotifications([]));
  }, [dataFolder, refreshKey]);

  // Keep total active live-piece allocations within the verified Kalshi wallet.
  // Reserved pieces remain in the profile structure and can be restored manually.
  useEffect(() => {
    const root = dataFolder?.handle;
    if (!root || !kalshiAccount?.connected) return;
    let cancelled = false;
    (async () => {
      const releaseMonitor = await acquireDataFolderMonitor();
      if (!releaseMonitor || cancelled) { releaseMonitor?.(); return; }
      try {
        const balance = Math.max(0, Number(kalshiAccount.balanceDollars) || 0);
        const profiles = await listSeasonProfiles(root);
        const activeLive = profiles.filter((profile) =>
          profile.paperMode === false && profile.status !== 'reserve' &&
          String(profile.status || 'active') === 'active'
        );
        let committed = activeLive.reduce((sum, profile) =>
          sum + Math.max(0, Number(profile.originalAllocation ?? profile.initialBalance ?? profile.balance ?? profile.quotaValue) || 0), 0);
        const allocationCeiling = Math.max(0, balance - 0.01);
        if (committed <= allocationCeiling + 0.005) return;
        const newestFirst = [...activeLive].sort((a, b) =>
          Date.parse(b.createdAt || '') - Date.parse(a.createdAt || '') || Number(b.season) - Number(a.season));
        const moved = [];
        for (const profile of newestFirst) {
          if (cancelled || committed <= allocationCeiling + 0.005) break;
          const allocation = Math.max(0, Number(profile.originalAllocation ?? profile.initialBalance ?? profile.balance ?? profile.quotaValue) || 0);
          const updated = await reserveSeasonPiece(root, profile.id, 'Kalshi balance protection');
          committed -= allocation;
          moved.push(updated.name);
        }
        if (!cancelled && moved.length) {
          await addNotification(root, {
            type: 'balance', severity: 'warning',
            title: 'Live pieces moved to Reserve',
            message: moved.join(', ') + ' moved to Reserve because active live allocations exceeded the available Kalshi balance.',
            dedupeKey: 'balance-reserve-' + Math.round(balance * 100) + '-' + moved.join('|'),
          });
          setNotifications(await readNotifications(root));
          setRefreshKey((value) => value + 1);
        }
      } catch (error) { console.warn('Kalshi balance reserve enforcement failed:', error); }
      finally { releaseMonitor(); }
    })();
    return () => { cancelled = true; };
  }, [dataFolder, kalshiAccount?.connected, kalshiAccount?.balanceDollars, refreshKey]);

  useEffect(() => {
    if (!dataFolder?.handle) { setPlayBox([]); return; }
    readPlayBox(dataFolder.handle).then(setPlayBox).catch(() => setPlayBox([]));
  }, [dataFolder, refreshKey]);

  // Resolve paper selections and live orders every minute while the app is open.
  useEffect(() => {
    const root = dataFolder?.handle;
    if (!root) return undefined;
    let cancelled = false;
    let running = false;
    const checkResolutions = async () => {
      if (cancelled || running) return;
      const releaseMonitor = await acquireDataFolderMonitor();
      if (!releaseMonitor || cancelled) { releaseMonitor?.(); return; }
      running = true;
      let changed = false;
      try {
        await yieldToBrowser();
        const profiles = await listSeasonProfiles(root);
        // Enforce selection exclusion across every stored piece, not only active ones.
        const monitoredProfiles = [];
        for (const profile of profiles) {
          if (cancelled) break;
          await yieldToBrowser();
          const hasSelectedGame = Array.isArray(profile.selectedLines) && profile.selectedLines.some((line) => line?.ticker);
          if (hasSelectedGame && profile.activePlayer !== false) {
            monitoredProfiles.push(await updateSeasonProfile(root, profile.id, { activePlayer: false }));
            changed = true;
          } else {
            monitoredProfiles.push(profile);
          }
        }
        // Reserved pieces still own existing exposure and must remain monitored.
        const activeProfiles = monitoredProfiles;
        const tradesByProfile = await Promise.all(activeProfiles.map(async (profile) => [profile, await readSeasonTrades(root, profile)]));
        const work = [];
        for (const [profile, trades] of tradesByProfile) {
          for (const trade of trades) {
            if (!trade.ticker || ['closed','resolved','lost','won','unfilled','cancelled','canceled'].includes(String(trade.status || '').toLowerCase()) ||
                String(trade.resolutionStatus || '').toLowerCase() === 'resolved') continue;
            work.push({ profile, trade, paper: trade.paper === true });
          }
          // Only committed trades are monitored; Play Box selections are not exposure.
        }

        const live = work.filter((entry) => !entry.paper && entry.trade.orderId);
        const orderById = new Map();
        if (live.length) {
          try {
            const statuses = await fetchKalshiOrderStatuses(root, live.map(({ trade }) => trade.orderId));
            statuses.forEach((order) => orderById.set(order.orderId, order));
          } catch (error) {
            console.warn('Kalshi live fill verification failed:', error);
          }
        }

        // Refresh authoritative Kalshi market status/result first. A settled YES/NO
        // result takes precedence; scoreboard FINAL is the fallback for closed markets
        // whose settlement result has not propagated yet.
        const dashboardRecords = await readDashboardRecords(root);
        const underReviewRecords = dashboardRecords.filter((record) => record.isQualifiedCandidate === true && (
          String(record.finalVerdict || '').toUpperCase() === 'REVIEW' ||
          ['review', 'under-review', 'under review', 'qualified-review'].includes(String(record.status || '').toLowerCase())
        ));
        const moneyLineMonitorRecords = dashboardRecords.filter((record) =>
          record.isQualifiedCandidate === true &&
          record.marketType === 'moneyline-record' &&
          record.ticker &&
          !['resolved', 'settled', 'final', 'won', 'lost'].includes(String(record.status || '').toLowerCase())
        );
        const tickers = [...new Set([...work.map(({ trade }) => trade.ticker), ...underReviewRecords.map((record) => record.ticker), ...moneyLineMonitorRecords.map((record) => record.ticker)].filter(Boolean))];
        const marketByTicker = new Map();
        try {
          const markets = await fetchMarketResolutions(tickers);
          markets.forEach((market) => marketByTicker.set(market.ticker, market));
          // Keep the shared market cache aligned with every monitored ticker,
          // including committed rungs that were not in the scanner's last batch.
          if (!cancelled && markets.length) await upsertCacheMarkets(root, markets);
        } catch (error) {
          console.warn('Kalshi market resolution lookup failed:', error);
        }

        // Read actual wallet holdings; never treat a public quote as proof of a wallet position.
        let walletPositionsByTicker = new Map();
        try {
          const walletPositions = await fetchKalshiPositions(root);
          walletPositionsByTicker = new Map(walletPositions.map((position) => [String(position.ticker || ''), position]));
        } catch (error) {
          console.warn('Kalshi wallet position synchronization unavailable:', error);
        }
        // Kalshi positions identify the exact contract by ticker; the ticker encodes
        // the game/market threshold (including the points rung). Match direction
        // separately. Never compare allocation to market exposure: fees and fills
        // make those dollar values differ from the season-piece allocation.
        const walletMatchKeys = new Set();
        const commitmentGroups = new Map();
        for (const entry of work) {
          const side = String(entry.trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
          const ticker = String(entry.trade.ticker || '');
          const key = ticker + '|' + side + '|' + (entry.paper ? 'paper' : 'live');
          commitmentGroups.set(key, (commitmentGroups.get(key) || 0) + Math.max(0, Number(entry.trade.stake ?? entry.trade.allocation ?? 0)));
          const position = walletPositionsByTicker.get(ticker);
          if (!position) continue;
          const contracts = Number(position.position_fp ?? position.position ?? 0);
          const walletSide = contracts < 0 ? 'NO' : contracts > 0 ? 'YES' : '';
          // Paper mirrors match by exact market ticker (game + points threshold)
          // and side. A live commitment additionally requires its accepted Kalshi
          // order ID, which is saved from the placement response.
          if (walletSide === side && contracts !== 0 && (entry.paper || Boolean(entry.trade.orderId))) {
            walletMatchKeys.add(key);
          }
        }

        const historicalRecords = await readAllRecords(root);
        const scoreGamesByKey = new Map();
        for (const record of historicalRecords) {
          if (!record.ticker || !record.team || !record.opponent || !record.league || ['WON', 'LOST'].includes(String(record.resolvedOutcome || '').toUpperCase())) continue;
          const key = recordGameKey(record);
          if (!scoreGamesByKey.has(key)) scoreGamesByKey.set(key, {
            ticker: record.ticker, league: record.league, team: record.team, opponent: record.opponent,
            gameTime: record.gameTime || record.occurrenceTime || record.eventStartTime || '',
            line: record.marketType === 'moneyline-record' ? null : record.line,
            side: record.side || 'YES', marketType: record.marketType || 'team-total',
          });
        }
        const scoreKeyByTicker = new Map([...scoreGamesByKey.entries()].map(([key, game]) => [game.ticker, key]));
        const scoreboardByGameKey = new Map();
        try {
          const scoreResults = await fetchGameScoreResolutions([...scoreGamesByKey.values()]);
          scoreResults.forEach((result) => {
            const key = scoreKeyByTicker.get(result.ticker);
            if (key && result.verified && result.event) scoreboardByGameKey.set(key, { ...result.event, status: result.status || result.event.status });
          });
        } catch (error) {
          console.warn('Dashboard record scoreboard refresh failed:', error);
        }
        const finalGroups = new Map();
        const finalizedRecordIds = new Set();
        const scoreboardStatusByRecordId = new Map();
        for (const record of historicalRecords) {
          const refreshedScoreboard = scoreboardByGameKey.get(recordGameKey(record));
          const scoreboard = refreshedScoreboard || scoreboardForRecord(record);
          const scoreboardStatus = String(scoreboard?.status || record.scoreboardStatus || '').toUpperCase();
          if (refreshedScoreboard && ['PRE', 'LIVE', 'FINAL'].includes(scoreboardStatus)) {
            const statusPatch = { scoreboardStatus, scoreboard };
            scoreboardStatusByRecordId.set(record.id, statusPatch);
            if (record.isQualifiedCandidate === true) {
              await updateQualifiedCandidate(root, record.id, statusPatch).catch(() => {});
            }
          }
          const scoreboardFinal = scoreboardStatus === 'FINAL';
          const marketStatus = String(marketByTicker.get(record.ticker)?.status || record.status || '').toLowerCase();
          const marketFinal = ['resolved', 'settled', 'final', 'won', 'lost'].includes(marketStatus);
          if (!scoreboardFinal && !marketFinal) continue;
          finalizedRecordIds.add(record.id);
          const yesProbability = record.finalProbabilityEvaluated === true && record.finalProbabilityYes != null
            ? Number(record.finalProbabilityYes)
            : record.finalInterrogation?.interrogation?.probabilityEvaluated === true
              ? Number(record.finalInterrogation.interrogation.probabilityYes) : NaN;
          const sideProbability = Number.isFinite(yesProbability) && yesProbability >= 0 && yesProbability <= 1
            ? (String(record.side || 'YES').toUpperCase() === 'NO' ? 1 - yesProbability : yesProbability) : NaN;
          const patch = { status: 'final', scoreboardStatus: scoreboardFinal ? 'FINAL' : (record.scoreboardStatus || null), scoreboard: scoreboardFinal ? scoreboard : (record.scoreboard || null), resolvedAt: record.resolvedAt || new Date().toISOString() };
          if (Number.isFinite(sideProbability) && record.initialFinalSideProbability == null) {
            patch.initialFinalSideProbability = sideProbability;
            patch.initialFinalProbabilityYes = yesProbability;
            patch.initialProbabilityCapturedAt = record.finalInterrogatedAt || record.timestamp;
          }
          await updateQualifiedCandidate(root, record.id, patch).catch(() => {});
          const score = scoreboardFinal ? scoreForRecordTeam(scoreboard, record.team, record.opponent) : NaN;
          const opponentScore = scoreboardFinal ? scoreForRecordTeam(scoreboard, record.opponent, record.team) : NaN;
          if (scoreboardFinal && Number.isFinite(score) && Number.isFinite(opponentScore)) {
            const marketType = record.marketType === 'moneyline-record' ? 'moneyline-record' : 'team-total';
            const eventKey = scoreboard?.eventId || record.event || record.matchup || record.ticker;
            const groupKey = [eventKey, record.seasonPieceId || '', record.team || '', marketType].join('|');
            const group = finalGroups.get(groupKey) || [];
            group.push({ ...record, scoreboard, score, opponentScore, initialFinalSideProbability: record.initialFinalSideProbability ?? (Number.isFinite(sideProbability) ? sideProbability : null) });
            finalGroups.set(groupKey, group);
          }
        }
        for (const group of finalGroups.values()) {
          const evaluated = group.map((record) => {
            const side = String(record.side || 'YES').toUpperCase();
            let won = false;
            if (record.marketType === 'moneyline-record') {
              const teamWon = record.score > record.opponentScore;
              won = side === 'NO' ? record.score < record.opponentScore : teamWon;
            } else {
              const line = Number(record.line);
              if (Number.isFinite(line)) won = side === 'NO' ? record.score <= line : record.score > line;
            }
            const line = Number(record.line);
            return { ...record, won, distance: Number.isFinite(line) ? Math.abs(record.score - line) : Infinity };
          });
          const winners = evaluated.filter((record) => record.won && record.initialFinalSideProbability != null && Number.isFinite(Number(record.initialFinalSideProbability)));
          winners.sort((left, right) => left.distance - right.distance || Number(right.initialFinalSideProbability) - Number(left.initialFinalSideProbability));
          const closestWinner = winners[0] || null;
          for (const record of evaluated) await updateQualifiedCandidate(root, record.id, {
            resolvedOutcome: record.won ? 'WON' : 'LOST',
            resolvedTeamScore: record.score, resolvedOpponentScore: record.opponentScore,
            resolvedWinningTicker: closestWinner?.ticker || null,
            resolvedWinningLine: closestWinner?.line ?? null,
            resolvedWinningProbability: closestWinner ? Number(closestWinner.initialFinalSideProbability) : null,
            resolvedWinningSide: closestWinner?.side || null, scoreboardStatus: 'FINAL',
          }).catch(() => {});
        }
        if (scoreboardStatusByRecordId.size || finalizedRecordIds.size) {
          setRecords((old) => old
            .filter((record) => !finalizedRecordIds.has(record.id))
            .map((record) => ({ ...record, ...(scoreboardStatusByRecordId.get(record.id) || {}) })));
        }
        const latestRecords = await readAllRecords(root);
        const latestProfiles = await listSeasonProfiles(root);
        const latestTrades = (await Promise.all(latestProfiles.map((profile) => readSeasonTrades(root, profile)))).flat();
        setPredictionProbabilityStats(compilePredictionProbabilityStats(latestRecords, latestTrades));
        const buyoutState = await readBuyoutMonitorState(root);
        let buyoutStateChanged = false;
        const monitorItems = [
          ...work.filter((entry) => entry.paper || (
            entry.trade.orderId && (
              Number(entry.trade.fillCount) > 0 ||
              Number(orderById.get(entry.trade.orderId)?.fill_count) > 0 ||
              walletPositionsByTicker.has(String(entry.trade.ticker || ''))
            )
          )).map((entry) => ({ source: 'trade', trade: entry.trade, profile: entry.profile })),
          ...underReviewRecords.filter((record) =>
            !isFinalScoreboardGame(record) &&
            !['closed', 'resolved', 'settled', 'final', 'won', 'lost'].includes(String(marketByTicker.get(record.ticker)?.status || '').toLowerCase())
          ).map((record) => ({ source: 'record', trade: record, profile: monitoredProfiles.find((p) => p.id === record.seasonPieceId) || null })),
          ...moneyLineMonitorRecords.filter((record) =>
            !underReviewRecords.some((review) => review.id === record.id) &&
            !isFinalScoreboardGame(record) &&
            !['closed', 'resolved', 'settled', 'final', 'won', 'lost'].includes(String(marketByTicker.get(record.ticker)?.status || '').toLowerCase())
          ).map((record) => ({ source: 'record', trade: record, profile: monitoredProfiles.find((p) => p.id === record.seasonPieceId) || null })),
        ];
        for (const item of monitorItems) {
          if (cancelled) break;
          await yieldToBrowser();
          const trade = item.trade;
          const quoteMarket = marketByTicker.get(trade.ticker);
          if (!quoteMarket) continue;
          const side = String(trade.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
          const rawAsk = side === 'NO' ? quoteMarket.noAsk : quoteMarket.yesAsk;
          const rawBid = side === 'NO' ? quoteMarket.noBid : quoteMarket.yesBid;
          const ask = rawAsk == null || rawAsk === '' ? NaN : Number(rawAsk);
          const bid = rawBid == null || rawBid === '' ? NaN : Number(rawBid);
          const askValid = Number.isFinite(ask) && ask > 0 && ask < 1;
          const bidValid = Number.isFinite(bid) && bid >= 0 && bid < 1;
          // A missing/closed ask must not suppress a valid bid-side position update.
          if (!askValid && !bidValid) continue;
          const buyoutQuote = bidValid ? bid : ask;
          const payoutMultiple = askValid ? 1 / ask : null;
          const key = String(trade.ticker) + '|' + side;
          const previous = buyoutState[key] || {};
          const effectivePayoutMultiple = payoutMultiple ?? (Number(previous.payoutMultiple) || (buyoutQuote > 0 ? 1 / buyoutQuote : 1));
          const previousWindowAt = Date.parse(previous.windowStartedAt || '');
          const windowExpired = !Number.isFinite(previousWindowAt) || Date.now() - previousWindowAt >= 2 * 60 * 60 * 1000;
          const windowStartQuote = windowExpired ? (previous.buyoutQuote == null ? buyoutQuote : Number(previous.buyoutQuote)) : Number(previous.windowStartQuote ?? previous.buyoutQuote ?? buyoutQuote);
          const delta = buyoutQuote - windowStartQuote;
          const deltaPoints = delta * 100;
          const changePoints = windowExpired ? 0 : Math.abs(deltaPoints) > 0.0001 ? deltaPoints : Number(previous.changePoints) || 0;
          const arrow = windowExpired ? '→' : delta > 0.0001 ? '↑' : delta < -0.0001 ? '↓' : (previous.arrow || '→');
          const probabilityRaw = trade.finalSideProbability ?? trade.modelProbability ?? trade.probability;
          let probability = probabilityRaw == null ? null : (Number(probabilityRaw) > 1 ? Number(probabilityRaw) / 100 : Number(probabilityRaw));
          const originalAllocation = Math.max(0, Number(item.profile?.originalAllocation ?? item.profile?.balance ?? 0));
          const currentWorth = Math.max(0, Number(item.profile?.currentWorth ?? originalAllocation));
          const worthRatio = originalAllocation > 0 ? currentWorth / originalAllocation : 1;
          const worthCondition = worthRatio >= 3 ? '3x' : worthRatio >= 2 ? '2x' : worthRatio >= 1 ? 'break-even' : 'pre-even';
          const riskSetting = item.profile?.riskByWorthCondition?.[worthCondition] || item.profile?.riskPreference || trade.risk || 'balanced';
          const probabilityFloor = trade.marketType === 'moneyline-record' ? 0.90 : (riskSetting === 'probability' ? 0.97 : riskSetting === 'value' ? 0.93 : 0.95);
          const highProbability = Number.isFinite(probability) && probability >= probabilityFloor;
          const signal = highProbability && effectivePayoutMultiple >= 1.03 && deltaPoints >= 5
            ? (deltaPoints >= 6 ? 'alert' : 'warning') : '';
          const previousSignalAt = Date.parse(previous.lastSignalAt || '');
          const previousSignalFresh = Number.isFinite(previousSignalAt) && Date.now() - previousSignalAt < 2 * 60 * 60 * 1000;
          const positionStake = Math.max(0, Number(trade.stake ?? trade.allocation ?? 0));
          const entryPrice = Number(trade.price ?? (Number(trade.marketProbability) * 100)) / 100;
          const commitmentKey = String(trade.ticker) + '|' + side + '|' + (trade.paper === true ? 'paper' : 'live');
          const walletPosition = walletPositionsByTicker.get(String(trade.ticker));
          const walletContracts = Number(walletPosition?.position_fp ?? walletPosition?.position ?? 0);
          const walletExposure = Math.abs(Number(walletPosition?.market_exposure_dollars ?? walletPosition?.market_exposure ?? 0));
          const walletSide = walletContracts < 0 ? 'NO' : walletContracts > 0 ? 'YES' : '';
          const walletMatched = walletMatchKeys.has(commitmentKey) && walletSide === side && walletContracts !== 0 &&
            (trade.paper === true || Boolean(trade.orderId));
          const groupStake = Math.max(0, Number(commitmentGroups.get(commitmentKey) || positionStake));
          const allocationRatio = groupStake > 0 ? Math.min(1, positionStake / groupStake) : 1;
          const walletPositionValue = walletMatched && Number.isFinite(bid) && bid >= 0 ? Math.round(Math.abs(walletContracts) * bid * allocationRatio * 100) / 100 : null;
          const paperPositionValue = positionStake > 0 && entryPrice > 0
            ? Math.round(positionStake * (buyoutQuote / entryPrice) * 100) / 100
            : positionStake > 0 ? Math.round(positionStake * effectivePayoutMultiple * 100) / 100 : null;
          const positionValue = walletPositionValue ?? (trade.paper === true ? paperPositionValue : null);
          const maxPayout = walletMatched ? Math.round(Math.abs(walletContracts) * allocationRatio * 100) / 100
            : (trade.paper === true && entryPrice > 0 ? Math.round((positionStake / entryPrice) * 100) / 100 : null);
          const positionCostBasis = walletMatched && walletExposure > 0 ? walletExposure * allocationRatio : positionStake;
          const walletFees = walletMatched ? Math.max(0, Number(walletPosition.fees_paid_dollars ?? 0)) * allocationRatio : 0;
          const updatedMetadata = {
            buyoutQuote, buyoutPayoutMultiple: effectivePayoutMultiple, buyoutChangePoints: changePoints,
            buyoutPositionValue: positionValue,
            buyoutPositionDiff: positionValue == null ? null : Math.round((positionValue - positionCostBasis - walletFees) * 100) / 100,
            buyoutMaxPayout: maxPayout,
            buyoutCostBasis: positionCostBasis,
            buyoutWalletMatched: walletMatched,
            buyoutWalletOrderId: walletMatched && trade.paper !== true ? (trade.orderId || null) : null,
            buyoutWalletMatchType: walletMatched ? (trade.paper === true ? 'ticker-side-points-threshold' : 'kalshi-order-id') : null,
            buyoutWalletPositionUpdatedAt: walletMatched ? new Date().toISOString() : null,
            buyoutPositionCheckedAt: new Date().toISOString(),
            buyoutArrow: arrow, buyoutSignal: signal || (previousSignalFresh ? previous.lastSignal : ''),
            slowPaceExplanation: previousSignalFresh ? (previous.lastExplanation || 'Pacing review pending') : '',
            buyoutCheckedAt: new Date().toISOString(),
          };
          buyoutState[key] = { ...previous, buyoutQuote, payoutMultiple: effectivePayoutMultiple, arrow, changePoints, windowStartQuote, windowStartedAt: windowExpired ? new Date().toISOString() : previous.windowStartedAt };
          buyoutStateChanged = true;
          if (item.source === 'trade') await updateTradeRecord(root, trade.id, updatedMetadata).catch(() => {});
          else await updateQualifiedCandidate(root, trade.id, updatedMetadata).catch(() => {});

          if (!signal) continue;
          const lastSignalAt = Date.parse(previous.lastSignalAt || '');
          const alreadyNotified = previous.lastSignal === signal && Number.isFinite(lastSignalAt) && Date.now() - lastSignalAt < 2 * 60 * 60 * 1000;
          if (alreadyNotified) continue;

          let explanation = 'Live pace data unavailable';
          try {
            await yieldToBrowser();
            const league = String(trade.league || String(trade.ticker).match(/^KX(NFL|NBA|MLB)/)?.[1] || '').toUpperCase();
            const team = trade.team || trade.marketTeam || '';
            const opponent = trade.opponent || '';
            const gameTime = trade.occurrenceTime || trade.gameTime || '';
            if (team && opponent && ['NFL', 'NBA', 'MLB'].includes(league)) {
              const statsSeason = league === 'MLB' ? gameTime : new Date().getFullYear();
              const statsKey = teamStatsCacheKey({ league, team, opponent, season: statsSeason, seasonType: '2' });
              let statsEntry = await getCachedTeamStats(root, statsKey, 2 * 60 * 60 * 1000);
              if (!statsEntry) {
                const freshStats = league === 'MLB'
                  ? await fetchMLBTeamStatistics({ team, opponent, gameTime })
                  : await fetchTeamStatistics({ league, team, opponent, season: statsSeason, seasonType: '2' });
                statsEntry = await setCachedTeamStats(root, statsKey, freshStats);
              }
              const stats = statsEntry?.data;
              if (stats?.team && stats?.opponent) {
                const marketInput = {
                  ticker: trade.ticker, title: trade.market || trade.matchup || trade.ticker,
                  league, team, opponent, line: trade.line ?? null,
                  marketType: trade.marketType === 'moneyline-record' || /^KX(NFL|NBA|MLB)GAME-/.test(String(trade.ticker)) ? 'moneyline' : 'team-total',
                  yesAsk: quoteMarket.yesAsk, noAsk: quoteMarket.noAsk, yesBid: quoteMarket.yesBid, noBid: quoteMarket.noBid,
                  occurrenceTime: gameTime, gameTime, closeTime: trade.closeTime || trade.expectedExpiration || quoteMarket.closeTime || '',
                  expectedExpiration: trade.expectedExpiration || quoteMarket.expirationTime || '',
                  status: quoteMarket.status || 'open', marketStatus: quoteMarket.status || 'open',
                  eventTicker: trade.event || '',
                };
                // A payout warning/alert is a re-analysis trigger, not just a pace annotation.
                // Rebuild the base probability from current ESPN inputs, then interrogate it again.
                const freshAnalysis = await analyzeMarket({
                  market: marketInput,
                  teamStats: { ...stats.team, modelInputs: stats.modelInputs, recentGames: stats.recentGames, dataQuality: stats.dataQuality },
                  opponentStats: stats.opponent,
                  context: { trigger: 'payout-movement-' + signal, currentPayoutMultiple: payoutMultiple, payoutChangePoints: changePoints, scoreboardContext: 'Re-evaluate with current event status and score; do not assume pregame.' },
                  pieceInstruction: 'PAYOUT MOVEMENT ' + signal.toUpperCase() + ': Recalculate the selected proposition probability from current evidence. Do not use payout movement as probability evidence.',
                });
                const refreshedProbabilityYes = Number(freshAnalysis.prediction.probabilityYes);
                const refreshedSideProbability = side === 'YES' ? refreshedProbabilityYes : 1 - refreshedProbabilityYes;
                await yieldToBrowser();
                const review = await finalInterrogateCandidate({
                  candidate: { ticker: trade.ticker, side, probability: refreshedSideProbability, ask, payoutMultiple, line: trade.line ?? null, league, team, opponent },
                  market: marketInput,
                  teamStats: { ...stats.team, modelInputs: stats.modelInputs, recentGames: stats.recentGames, dataQuality: stats.dataQuality },
                  opponentStats: stats.opponent,
                  baselinePrediction: freshAnalysis.prediction,
                  pieceInstruction: 'BUYOUT ALERT REANALYSIS: Reassess probability using current event state, score, pace, and available statistics. Return the refreshed probability; explain any slow-pace concern in five words or fewer.',
                  season: stats.season || new Date().getFullYear(), root, allowLiveMonitor: true,
                });
                const monitorInterrogation = review?.interrogation || {};
                await appendSystemLogs(root, [{
                  time: new Date().toLocaleTimeString(),
                  message: 'FINAL INTERROGATION · mode=monitor-reanalysis · trigger=' + signal +
                    ' · ticker=' + trade.ticker + ' · matchup=' + (trade.matchup || trade.market || '') +
                    ' · side=' + side + ' · baseline=' + (refreshedSideProbability * 100).toFixed(1) + '%' +
                    ' · final=' + (Number.isFinite(Number(monitorInterrogation.probabilityYes)) ? (Number(side === 'YES' ? monitorInterrogation.probabilityYes : 1 - monitorInterrogation.probabilityYes) * 100).toFixed(1) + '%' : 'not-evaluated') +
                    ' · verdict=' + (review?.verdict || 'REVIEW') +
                    ' · details=' + JSON.stringify({
                      matchupGrade: monitorInterrogation.matchupGrade || null,
                      summary: monitorInterrogation.summary || monitorInterrogation.verdictReason || '',
                      reasoning: monitorInterrogation.reasoning || [],
                      risks: monitorInterrogation.risks || [],
                      missingData: monitorInterrogation.missingData || [],
                      scoreboard: monitorInterrogation.scoreboard || null,
                      injuryContext: monitorInterrogation.injuryContext || monitorInterrogation.injuryImpact || null,
                      opponentPercentile: monitorInterrogation.opponentPercentile ?? null,
                      motivationAdjustmentPoints: monitorInterrogation.motivationAdjustmentPoints ?? null,
                    }),
                }]).catch((logError) => console.warn('Could not save Final Interrogation diagnostic:', logError));
                const finalProbabilityYes = Number(review?.interrogation?.probabilityYes);
                const finalSideProbability = Number.isFinite(finalProbabilityYes)
                  ? (side === 'YES' ? finalProbabilityYes : 1 - finalProbabilityYes)
                  : refreshedSideProbability;
                probability = finalSideProbability;
                const probabilityPatch = {
                  modelProbability: refreshedSideProbability,
                  probability: refreshedSideProbability,
                  finalSideProbability,
                  finalInterrogation: review,
                  finalVerdict: review.verdict,
                  finalInterrogatedAt: new Date().toISOString(),
                  singleLineAnalyzedAt: new Date().toISOString(),
                  analysisBlocked: false,
                  analysisTrigger: 'payout-movement-' + signal,
                };
                await yieldToBrowser();
                if (item.source === 'trade') await updateTradeRecord(root, trade.id, probabilityPatch);
                else await updateQualifiedCandidate(root, trade.id, probabilityPatch);
                explanation = String(review?.interrogation?.slowPaceExplanation || '').trim() || 'Probability refreshed from current evidence';
                explanation = explanation.split(/\s+/).slice(0, 5).join(' ');
              }
            }
          } catch (error) {
            if (signal) await appendSystemLogs(root, [{
              time: new Date().toLocaleTimeString(),
              message: 'FINAL INTERROGATION FAILED · mode=monitor-reanalysis · trigger=' + signal +
                ' · ticker=' + trade.ticker + ' · matchup=' + (trade.matchup || trade.market || '') +
                ' · error=' + (error.message || String(error)),
            }]).catch((logError) => console.warn('Could not save Final Interrogation diagnostic:', logError));
            console.warn('Payout-triggered probability reanalysis failed:', error);
          }
          const severity = signal === 'alert' ? 'alert' : 'warning';
          changed = true;
          const changeText = (changePoints >= 0 ? '+' : '') + changePoints.toFixed(1) + ' pts';
          await addNotification(root, {
            type: 'buyout', severity,
            title: (severity === 'alert' ? 'BUYOUT ALERT' : 'BUYOUT WARNING') + ' · ' + (trade.matchup || trade.market || trade.ticker),
            message: side + ' buyout ' + arrow + ' ' + changeText + ' · payout ' + payoutMultiple.toFixed(2) + 'x · model ' + (probability * 100).toFixed(1) + '%',
            explanation, ticker: trade.ticker, side, probability, payoutMultiple, changePoints,
            dedupeKey: 'buyout-' + key + '-' + severity + '-' + Math.floor(Date.now() / (2 * 60 * 60 * 1000)),
          });
          buyoutState[key] = { ...buyoutState[key], lastSignal: signal, lastSignalAt: new Date().toISOString(), lastExplanation: explanation };
          if (item.source === 'trade') await updateTradeRecord(root, trade.id, { ...updatedMetadata, buyoutSignal: signal, slowPaceExplanation: explanation }).catch(() => {});
          else await updateQualifiedCandidate(root, trade.id, { ...updatedMetadata, buyoutSignal: signal, slowPaceExplanation: explanation }).catch(() => {});
        }
        if (buyoutStateChanged) await writeBuyoutMonitorState(root, buyoutState);
        const refreshedNotifications = await readNotifications(root);
        if (refreshedNotifications.length) setNotifications(refreshedNotifications);

        const scoreGames = work.map(({ trade }) => {
          const marketTeam = String(trade.market || '').match(/^(.+?)\s+(?:over|under)\s+[\d.]+/i)?.[1]?.trim() || '';
          const marketLine = String(trade.market || '').match(/(?:over|under)\s+([\d.]+)/i)?.[1];
          return {
            ticker: trade.ticker,
            league: trade.league || String(trade.ticker || '').match(/^KX(NFL|NBA|MLB)/i)?.[1] || '',
            team: trade.team || marketTeam,
            opponent: trade.opponent || inferredOpponentFromMatchup(trade),
            line: trade.line ?? (marketLine ? Number(marketLine) : null),
            side: trade.side,
            gameTime: trade.gameTime || trade.occurrenceTime || trade.eventTime ||
              trade.resolutionDetails?.scoreboard?.eventStartTime || null,
          };
        });
        const scoreByTicker = new Map();
        try {
          const scores = await fetchGameScoreResolutions(scoreGames);
          scores.forEach((score) => scoreByTicker.set(score.ticker, score));
        } catch (error) {
          console.warn('Game score lookup failed:', error);
        }

        for (const entry of work) {
          if (cancelled) break;
          await yieldToBrowser();
          const { profile, trade, paper } = entry;
          const market = marketByTicker.get(trade.ticker);
          const score = scoreByTicker.get(trade.ticker);
          const marketStatus = String(market?.status || '').toLowerCase();
          const marketResult = String(market?.result || '').toLowerCase();
          let won = null;
          let resolutionSource = '';
          let result = '';
          if (['yes','no'].includes(marketResult)) {
            const actualYes = marketResult === 'yes';
            won = String(trade.side).toUpperCase() === 'YES' ? actualYes : !actualYes;
            result = marketResult;
            resolutionSource = 'kalshi-market-settlement';
          } else if (score?.verified && score?.resolved && score.status === 'FINAL' && typeof score.won === 'boolean') {
            won = score.won;
            result = score.actualYes ? 'yes' : 'no';
            resolutionSource = 'verified-final-score';
          }

          if (!paper) {
            const order = orderById.get(trade.orderId);
            if (order && !order.error) {
              const fillCount = Number(order.fill_count) || 0;
              const remainingCount = Number(order.remaining_count) || 0;
              await updateTradeRecord(root, trade.id, {
                fillCount, remainingCount, kalshiOrderStatus: order.status,
                orderLifecycle: fillCount > 0 && remainingCount > 0 ? 'partially-filled' :
                  fillCount > 0 ? 'filled' :
                  /cancel|expire|reject/i.test(String(order.status || '')) ? 'unfilled' : 'open',
              });
              trade.fillCount = fillCount;
              trade.remainingCount = remainingCount;
              trade.kalshiOrderStatus = order.status;
              if (fillCount <= 0 && /cancel|expire|reject/i.test(String(order.status || ''))) {
                await updateTradeRecord(root, trade.id, { status: 'unfilled', resolutionStatus: 'not-applicable', walletReturnConfirmed: false });
                await updateSeasonProfile(root, profile.id, {
                  activePlayer: ['reserve', 'inactive', 'split'].includes(profile.status) ? false : true,
                  status: ['reserve', 'inactive', 'split'].includes(profile.status) ? profile.status : 'active',
                  selectedLines: [],
                  selectionResolution: { ...(profile.selectionResolution || {}), status: 'unfilled', phase: 'order-ended-unfilled', message: 'Live order ended without any filled contracts.' },
                });
                changed = true;
                continue;
              }
              if (fillCount <= 0) continue;
            } else {
              // Never infer live exposure from an accepted order alone. Wait until fills
              // can be verified from Kalshi before scoring or retiring the piece.
              continue;
            }
          }

          if (typeof won !== 'boolean') continue;
          const resolvedAt = new Date().toISOString();
          // Settlement value is in dollars: each winning contract returns $1.
          // Shared-order contributors receive their proportional contract return.
          const payout = calculateTradeSettlementReturn({ won, ...trade, paper });
          const resolvedTrade = await updateTradeRecord(root, trade.id, {
            status: won ? 'closed' : 'lost', outcome: won ? 'won' : 'lost',
            resolutionStatus: 'resolved', resolutionResult: result,
            resolutionMarketStatus: marketStatus || score?.status || 'FINAL',
            resolutionSource, scoreVerified: resolutionSource === 'verified-final-score',
            scoreEventId: score?.event?.eventId || null, scoreEventName: score?.event?.eventName || null,
            scoreTeam: score?.team || trade.team, scoreOpponent: score?.opponent || trade.opponent,
            scoreTeamPoints: score?.teamScore ?? null, scoreOpponentPoints: score?.opponentScore ?? null,
            scoreLine: trade.line, scoreSide: trade.side, scoreComparison: score?.comparison || ('Kalshi settled ' + result),
            scoreboardStatus: score?.status || (resolutionSource === 'verified-final-score' ? 'FINAL' : trade.scoreboardStatus || null),
            scoreboard: score?.event || trade.scoreboard || trade.resolutionDetails?.scoreboard || null,
            resolutionDetails: score?.event
              ? { ...(trade.resolutionDetails || {}), scoreboard: score.event }
              : trade.resolutionDetails || null,
            resolvedAt, walletReturnConfirmed: won, walletReturnedAmount: payout, payout,
          });
          if (!resolvedTrade) continue;
          const profileTrades = (await readSeasonTrades(root, profile)).map((item) => item.id === trade.id ? resolvedTrade : item);
          if (won) {
            const earnedWorth = confirmedWalletReturns(profileTrades);
            let updated = await updateSeasonProfile(root, profile.id, {
              activePlayer: ['reserve', 'inactive', 'split'].includes(profile.status) ? false : true,
              status: ['reserve', 'inactive', 'split'].includes(profile.status) ? profile.status : 'active',
              currentWorth: Math.round(earnedWorth * 100) / 100,
              selectedLines: [],
              lastPayout: payout, lastResolvedAt: resolvedAt,
              lastResolvedMatch: trade.matchup || trade.market || trade.ticker,
              selectionResolution: { ...(profile.selectionResolution || {}), status: 'won', phase: 'market-settled', resolvedAt, payout, result, resolutionSource, message: 'Selected position settled in the piece’s favor.' },
            });
            updated = await advanceSeasonWeek(root, updated);
          } else {
            const updated = await updateSeasonProfile(root, profile.id, {
              activePlayer: false, status: 'inactive',
              currentWorth: confirmedWalletReturns(profileTrades), selectedLines: [],
              inactiveSince: resolvedAt,
              inactiveReason: (score?.comparison || ('Kalshi market settled ' + result)) + '; selected ' + String(trade.side).toUpperCase() + ' did not win.',
              selectionResolution: { ...(profile.selectionResolution || {}), status: 'lost', phase: 'market-settled', resolvedAt, result, resolutionSource, message: 'Selected position did not win.' },
            });
            await archiveInactivePiece(root, updated, profileTrades, updated.inactiveReason);
            break;
          }
          changed = true;
        }
      } catch (error) {
        console.warn('Season resolution check failed:', error);
      } finally {
        running = false;
        releaseMonitor();
        if (!cancelled && changed) {
          await yieldToBrowser();
          setRefreshKey((value) => value + 1);
        }
      }
    };
    checkResolutions();
    const timer = window.setInterval(checkResolutions, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [dataFolder, kalshiAccount?.connected]);

  // Money-Line Records have a lightweight quote monitor: refresh both YES and NO
  // asks/bids for each record’s selected ticker every 60 seconds. Do not rerun model analysis,
  // final interrogation, or any scoring/eligibility checks here.
  useEffect(() => {
    const root = dataFolder?.handle;
    if (!root) return undefined;
    let cancelled = false;
    let running = false;
    const refreshMoneyLinePayouts = async () => {
      if (cancelled || running) return;
      const releaseMonitor = await acquireDataFolderMonitor();
      if (!releaseMonitor || cancelled) { releaseMonitor?.(); return; }
      running = true;
      try {
        const records = await readDashboardRecords(root);
        const moneyLineRecords = records.filter((record) =>
          record.isQualifiedCandidate === true &&
          record.marketType === 'moneyline-record' &&
          record.ticker &&
          !['closed', 'resolved', 'settled', 'final', 'won', 'lost'].includes(String(record.status || '').toLowerCase()) && !['closed', 'resolved', 'settled', 'final', 'won', 'lost'].includes(String(marketByTicker.get(record.ticker)?.status || '').toLowerCase()) && !isFinalScoreboardGame(record)
        );
        if (!moneyLineRecords.length) return;
        const markets = await fetchSportsMarkets();
        if (cancelled) return;
        const marketByTicker = new Map(markets.map((market) => [market.ticker, market]));
        let payoutChanged = false;
        for (const record of moneyLineRecords) {
          if (cancelled) break;
          await yieldToBrowser();
          const market = marketByTicker.get(record.ticker);
          if (!market) continue;
          const side = String(record.side || 'YES').toUpperCase() === 'NO' ? 'NO' : 'YES';
          const yesAsk = Number(market.yesAsk);
          const noAsk = Number(market.noAsk);
          const selectedAsk = side === 'NO' ? noAsk : yesAsk;
          if (!Number.isFinite(selectedAsk) || selectedAsk <= 0 || selectedAsk >= 1) continue;
          const patch = {
            yesAsk: Number.isFinite(yesAsk) && yesAsk > 0 && yesAsk < 1 ? yesAsk : record.yesAsk ?? null,
            noAsk: Number.isFinite(noAsk) && noAsk > 0 && noAsk < 1 ? noAsk : record.noAsk ?? null,
            yesBid: Number.isFinite(Number(market.yesBid)) ? Number(market.yesBid) : record.yesBid ?? null,
            noBid: Number.isFinite(Number(market.noBid)) ? Number(market.noBid) : record.noBid ?? null,
            quoteUpdatedAt: new Date().toISOString(),
            price: Math.round(selectedAsk * 100),
            marketProbability: selectedAsk,
            payoutMultiple: 1 / selectedAsk,
          };
          const changed = ['yesAsk','noAsk','yesBid','noBid','price','payoutMultiple'].some((key) =>
            patch[key] != null && (record[key] == null || !Number.isFinite(Number(record[key])) || Math.abs(Number(record[key]) - Number(patch[key])) > 0.0001)
          );
          if (!changed) continue;
          await updateQualifiedCandidate(root, record.id, patch);
          payoutChanged = true;
        }
        if (payoutChanged && !cancelled) setRefreshKey((value) => value + 1);
      } catch (error) {
        console.warn('Money-Line Records payout refresh failed:', error);
      } finally {
        running = false;
        releaseMonitor();
      }
    };
    refreshMoneyLinePayouts();
    const timer = window.setInterval(refreshMoneyLinePayouts, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [dataFolder]);

  const groups = ['WORKSPACE'];
  const filtered = nav;

  useEffect(() => {
    if (!dataFolder?.handle) return;
    readSettings(dataFolder.handle).then(async (s) => {
      const nextMode = kalshiAccount?.connected ? !!s.paperMode : true;
      setPaperMode(nextMode);
      if (!kalshiAccount?.connected && !s.paperMode) await writeSettings(dataFolder.handle, { paperMode: true });
    }).catch(() => {});
  }, [dataFolder, kalshiAccount]);

  const handlePaperToggle = useCallback(async (next) => {
    if (!kalshiAccount?.connected && next === false) return;
    setPaperMode(next);
    if (dataFolder?.handle) {
      try { await writeSettings(dataFolder.handle, { paperMode: next }); } catch {}
    }
    // Reload Dashboard records and piece commitments for the newly selected mode.
    setRefreshKey((value) => value + 1);
  }, [dataFolder, kalshiAccount]);

  const handleActivity = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const ladderKeyFor = (item) => [String(item.ticker || '').replace(/-[^-]+$/, '') || item.event || item.matchup || '', item.team || '', item.league || ''].join('|').toLowerCase();
  const handleAddToPlayBox = useCallback(async (profile, selection) => {
    if (!dataFolder?.handle || !profile?.id) throw new Error('Connect a data folder and select a season piece first.');
    if (profile.paperMode !== true && !kalshiAccount?.connected) throw new Error('Connect your Kalshi account before queuing a live order.');
    const latestProfiles = await listSeasonProfiles(dataFolder.handle);
    const latestProfile = latestProfiles.find((item) => item.id === profile.id);
    if (!latestProfile) throw new Error('Season piece no longer exists.');
    if (latestProfile.activePlayer === false || latestProfile.selectedLines?.some((line) => line?.ticker)) {
      throw new Error(profile.name + ' already has a selected game or is inactive. Remove its existing Play Box selection before placing another bet.');
    }
    const current = await readPlayBox(dataFolder.handle);
    if (current.some((item) => item.profileId === profile.id)) throw new Error(profile.name + ' already has a selection in the Play Box.');
    const ladderKey = ladderKeyFor(selection);
    const conflictingLine = current.find((item) => ladderKeyFor(item) === ladderKey && (String(item.ticker) !== String(selection.ticker) || String(item.side) !== String(selection.side)));
    if (conflictingLine) throw new Error('This ladder already has a different line or side in the Play Box. Kalshi orders are grouped only for the same contract.');
    const trades = await readSeasonTrades(dataFolder.handle, profile);
    const week = profile.nextScheduledWeek || 'week1';
    if (hasCommittedSeasonPiece(profile, trades)) {
      throw new Error('This piece already has a committed bet and cannot be added to the Play Box.');
    }
    const item = {
      ...selection,
      id: 'play-' + (globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(16).slice(2)),
      profileId: profile.id, pieceName: profile.name, season: profile.season, week,
      paper: profile.paperMode === true, allocation: Math.round(Number(profile.originalAllocation ?? profile.initialBalance ?? profile.balance ?? profile.quotaValue) * 100) / 100,
      addedAt: new Date().toISOString(), ladderKey,
    };
    const next = [...current, item];
    const previousSelection = profile.selectedLines || [];
    const previousActivePlayer = profile.activePlayer !== false;
    const previousResolution = profile.selectionResolution || {};
    const selectedLine = { predictionKey: selection.predictionKey || null, ticker: selection.ticker, event: selection.event || selection.matchup || '', team: selection.team || '', opponent: selection.opponent || '', league: selection.league || '', line: selection.line ?? null, side: selection.side || '', gameTime: selection.gameTime || selection.occurrenceTime || null, occurrenceTime: selection.occurrenceTime || selection.gameTime || null, closeTime: selection.closeTime || selection.expectedExpiration || null, expectedExpiration: selection.expectedExpiration || null, eventTime: selection.eventTime || null, week, playBoxItemId: item.id, playBoxStatus: 'in-play-box', sourceRecordId: selection.sourceRecordId || null };
    await updateSeasonProfile(dataFolder.handle, profile.id, { activePlayer: false, selectedLines: [selectedLine], selectionResolution: { ...previousResolution, status: 'in-play-box', phase: 'queued-for-batch-commit', resolvedAt: new Date().toISOString(), week, selectedGames: 1, message: 'Selection staged in Play Box; no bet has been committed.' } });
    try { await writePlayBox(dataFolder.handle, next); }
    catch (error) {
      await updateSeasonProfile(dataFolder.handle, profile.id, { activePlayer: previousActivePlayer, selectedLines: previousSelection, selectionResolution: previousResolution });
      throw error;
    }
    setPlayBox(next);
    handleActivity();
    return item;
  }, [dataFolder, handleActivity, kalshiAccount]);

  const handleRemoveFromPlayBox = useCallback(async (item) => {
    if (!dataFolder?.handle) return;
    const current = await readPlayBox(dataFolder.handle);
    const next = current.filter((entry) => entry.id !== item.id);
    const profiles = await listSeasonProfiles(dataFolder.handle);
    const profile = profiles.find((entry) => entry.id === item.profileId);
    const shouldClear = profile?.selectedLines?.[0]?.playBoxItemId === item.id && profile.selectedLines[0].playBoxStatus === 'in-play-box';
    if (shouldClear) {
      await updateSeasonProfile(dataFolder.handle, profile.id, { activePlayer: true, selectedLines: [], selectionResolution: { ...(profile.selectionResolution || {}), status: 'none', phase: 'removed-from-play-box', selectedGames: 0, message: 'Selection removed from Play Box.' } });
    }
    try { await writePlayBox(dataFolder.handle, next); }
    catch (error) {
      if (shouldClear) await updateSeasonProfile(dataFolder.handle, profile.id, { activePlayer: profile.activePlayer !== false, selectedLines: profile.selectedLines, selectionResolution: profile.selectionResolution || {} });
      throw error;
    }
    setPlayBox(next); handleActivity();
  }, [dataFolder, handleActivity]);

  const handleCommitPlayBox = useCallback(async () => {
    if (!dataFolder?.handle || !playBox.length || committingPlayBox) return;
    if (playBox.some((item) => item.paper !== true) && !kalshiAccount?.connected) {
      window.alert('Connect Kalshi before committing live Play Box items. No live orders were sent.');
      return;
    }
    const liveQueuedAllocation = playBox.filter((item) => item.paper !== true).reduce((sum, item) => sum + Math.max(0, Number(item.allocation) || 0), 0);
    const liveWalletBalance = Math.max(0, Number(kalshiAccount?.balanceDollars) || 0);
    if (liveQueuedAllocation > Math.max(0, liveWalletBalance - 0.01) + 0.005) {
      window.alert('The live Play Box allocation (' + liveQueuedAllocation.toFixed(2) + ') would consume the available Kalshi balance (' + liveWalletBalance.toFixed(2) + '). Move pieces to Reserve or reduce the queued allocation so a positive balance remains.');
      return;
    }
    const ladderContracts = new Map();
    for (const item of playBox) {
      const ladderKey = item.ladderKey || ladderKeyFor(item);
      const contract = String(item.ticker) + '|' + String(item.side);
      const previous = ladderContracts.get(ladderKey);
      if (previous && previous !== contract) {
        window.alert('Play Box contains two different lines or sides on the same ladder. Remove one before committing.');
        return;
      }
      ladderContracts.set(ladderKey, contract);
      if (!item.ticker || !['YES', 'NO'].includes(String(item.side).toUpperCase()) || !(Number(item.allocation) > 0)) {
        window.alert('Play Box contains an incomplete contract or allocation. No bets were committed.');
        return;
      }
    }
    const groups = new Map();
    for (const item of playBox) {
      const key = [item.paper ? 'paper' : 'live', item.ticker, item.side, item.line].join('|');
      const group = groups.get(key) || [];
      group.push(item); groups.set(key, group);
    }
    const hashId = (value) => {
      let hash = 2166136261;
      for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
      return 'agt-' + (hash >>> 0).toString(16);
    };
    setCommittingPlayBox(true);
    try {
      const liveGroups = [...groups.entries()].filter(([, items]) => items[0].paper !== true);
      const liveRequests = liveGroups.filter(([, items]) => !items.every((item) => item.kalshiOrderId)).map(([key, items]) => {
        const totalStake = items.reduce((sum, item) => sum + Number(item.allocation || 0), 0);
        const cost = Number(items[0].marketProbability ?? (Number(items[0].price) / 100));
        if (!(cost > 0 && cost < 1)) throw new Error('Missing saved executable ask for ' + items[0].ticker);
        const count = Math.floor((totalStake / cost) * 100) / 100;
        if (!(count >= 0.01)) throw new Error('Combined allocation is too small to buy 0.01 contracts for ' + items[0].ticker);
        const yesBookPrice = items[0].side === 'NO' ? 1 - cost : cost;
        const clientOrderId = hashId(key + '|' + items.map((item) => item.id).sort().join('|'));
        return {
          key, items, clientOrderId, totalStake,
          order: { ticker: items[0].ticker, client_order_id: clientOrderId, side: items[0].side === 'NO' ? 'ask' : 'bid', count: count.toFixed(2), price: yesBookPrice.toFixed(4) },
        };
      });
      const liveResults = liveRequests.length ? await submitKalshiOrders(dataFolder.handle, liveRequests.map((item) => item.order)) : [];
      const liveResultById = new Map(liveResults.map((result) => [result.client_order_id, result]));
      const confirmedQueue = playBox.map((item) => {
        const request = liveRequests.find((entry) => entry.items.some((candidate) => candidate.id === item.id));
        const result = request ? liveResultById.get(request.clientOrderId) : null;
        return result?.submitted && result?.order_id
          ? { ...item, kalshiOrderId: result.order_id, kalshiClientOrderId: result.client_order_id, kalshiOrderConfirmation: result }
          : item;
      });
      if (confirmedQueue.some((item, index) => item !== playBox[index])) {
        await writePlayBox(dataFolder.handle, confirmedQueue);
        setPlayBox(confirmedQueue);
      }
      const successfulIds = new Set();
      const failedGroups = [];
      for (const [key, items] of groups) {
        const isPaper = items[0].paper === true;
        const liveRequest = liveRequests.find((entry) => entry.key === key);
        const savedOrder = items.every((item) => item.kalshiOrderId) ? items[0] : null;
        const liveResult = savedOrder ? { submitted: true, order_id: savedOrder.kalshiOrderId, client_order_id: savedOrder.kalshiClientOrderId, ...(savedOrder.kalshiOrderConfirmation || {}) } : liveRequest ? liveResultById.get(liveRequest.clientOrderId) : null;
        if (!isPaper && (!liveResult?.submitted || !liveResult?.order_id)) {
          failedGroups.push({ key, error: liveResult?.error || 'Kalshi did not confirm an order ID.' });
          continue;
        }
        const orderGroupId = liveRequest?.clientOrderId || items[0].kalshiClientOrderId || hashId(key + '|' + items.map((item) => item.id).sort().join('|'));
        const totalStake = Math.round(items.reduce((sum, item) => sum + Number(item.allocation || 0), 0) * 100) / 100;
        const sharedResolution = items[0].resolutionDetails || items[0].finalInterrogation || null;
        for (const item of items) {
          const profiles = await listSeasonProfiles(dataFolder.handle);
          const profile = profiles.find((entry) => entry.id === item.profileId);
          if (!profile) throw new Error('Season piece not found during commit: ' + item.pieceName);
          const existing = await readSeasonTrades(dataFolder.handle, profile);
          const tradeId = 'playbox-trade-' + item.id;
          if (!existing.some((trade) => trade.id === tradeId)) {
            await appendTrade(dataFolder.handle, item.season, item.week, {
              id: tradeId, timestamp: new Date().toISOString(), matchup: item.matchup || item.event || '', market: item.market || item.team || '', side: item.side,
              price: Number(item.price) || Number(item.marketProbability) * 100, probability: Math.round(Number(item.probability ?? item.modelProbability ?? 0) * 100),
              stake: Number(item.allocation) || 0, paper: isPaper, status: isPaper ? 'open' : 'submitted', ticker: item.ticker, line: item.line, team: item.team || '', opponent: item.opponent || profile.selectedLines?.[0]?.opponent || '', league: item.league || '', gameTime: item.gameTime || profile.selectedLines?.[0]?.gameTime || null, occurrenceTime: item.occurrenceTime || profile.selectedLines?.[0]?.occurrenceTime || null, closeTime: item.closeTime || profile.selectedLines?.[0]?.closeTime || null, expectedExpiration: item.expectedExpiration || profile.selectedLines?.[0]?.expectedExpiration || null, eventTime: item.eventTime || profile.selectedLines?.[0]?.eventTime || null,
              marketProbability: item.marketProbability ?? (Number(item.price) / 100), modelProbability: item.modelProbability ?? item.probability ?? null,
              edge: item.edge ?? null, seasonPieceId: profile.id, week: item.week, sourceRecordId: item.sourceRecordId || null,
              payoutMultiple: Number(item.price) > 0 ? 100 / Number(item.price) : null, source: 'play-box', orderGroupId,
              playBoxItemId: item.id, resolutionDetails: sharedResolution, combinedOrderStake: totalStake,
              orderId: liveResult?.order_id || null, clientOrderId: liveRequest?.clientOrderId || items[0].kalshiClientOrderId || null,
              fillCount: liveResult?.fill_count ?? null, remainingCount: liveResult?.remaining_count ?? null,
            });
          }
          const line = { ...(profile.selectedLines?.[0] || {}), ticker: item.ticker, event: item.event || item.matchup || '', team: item.team || '', opponent: item.opponent || profile.selectedLines?.[0]?.opponent || '', league: item.league || '', line: item.line, side: item.side, gameTime: item.gameTime || profile.selectedLines?.[0]?.gameTime || null, occurrenceTime: item.occurrenceTime || profile.selectedLines?.[0]?.occurrenceTime || null, closeTime: item.closeTime || profile.selectedLines?.[0]?.closeTime || null, expectedExpiration: item.expectedExpiration || profile.selectedLines?.[0]?.expectedExpiration || null, eventTime: item.eventTime || profile.selectedLines?.[0]?.eventTime || null, week: item.week, playBoxItemId: item.id, playBoxStatus: 'committed', orderGroupId, placedTradeId: tradeId, orderId: liveResult?.order_id || null, resolutionDetails: sharedResolution };
          await updateSeasonProfile(dataFolder.handle, profile.id, { selectedLines: [line], selectionResolution: { ...(profile.selectionResolution || {}), status: 'committed', phase: isPaper ? 'paper-order-confirmed' : 'kalshi-order-confirmed', resolvedAt: new Date().toISOString(), week: item.week, selectedGames: 1, orderGroupId, orderId: liveResult?.order_id || null, combinedOrderStake: totalStake, message: (isPaper ? 'Paper bet committed.' : 'Kalshi order accepted.') + ' Shared order group: ' + orderGroupId } });
          successfulIds.add(item.id);
        }
      }
      const remaining = playBox.filter((item) => !successfulIds.has(item.id));
      await writePlayBox(dataFolder.handle, remaining);
      setPlayBox(remaining);
      handleActivity();
      if (failedGroups.length) window.alert(failedGroups.length + ' order group(s) were not confirmed. Successful groups were committed; failed selections remain in the Play Box. ' + failedGroups.map((item) => item.error).join(' | '));
    } catch (error) {
      window.alert('Play Box commit stopped: ' + (error.message || String(error)) + '. Items not confirmed remain queued.');
    } finally { setCommittingPlayBox(false); }
  }, [dataFolder, playBox, committingPlayBox, handleActivity, kalshiAccount, ladderKeyFor]);

  const handleScanResolved = useCallback(async (result = {}) => {
    if (result.autoPlay === true && dataFolder?.handle && result.profileId) {
      try {
        const profiles = await listSeasonProfiles(dataFolder.handle);
        const profile = profiles.find((item) => item.id === result.profileId);
        if (profile) {
          const attempts = Math.max(0, Number(profile.autoAttempts) || 0);
          const patch = result.selected
            ? { autoAttempts: 0, autoTimeoutUntil: null, autoLastResult: 'selected' }
            : attempts >= 3
              ? { autoAttempts: 0, autoTimeoutUntil: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(), autoLastResult: result.reason || 'no-selection' }
              : { autoLastResult: result.reason || 'no-selection' };
          await updateSeasonProfile(dataFolder.handle, profile.id, patch);
        }
      } catch (error) { console.warn('Auto-play attempt state could not be saved:', error); }
    }
    if (result.reason === 'single-line-analysis-complete' && ['single-line', 'full-ladder-update'].includes(scanRequest?.mode)) {
      setDashboardReviewCompletion({
        recordId: scanRequest.targetRecordId,
        ticker: scanRequest.targetTicker,
        side: String(scanRequest.targetSide || 'YES').toUpperCase(),
        mode: scanRequest.mode,
        completedAt: Date.now(),
      });
    }
    setAutoPlayLock(false); setScanRequest(null);
    const postAction = result.postAction || scanRequest?.postAction || { type: 'default' };
    // Post-actions are explicit, request-scoped events. Their cache carries the
    // record and refresh behavior needed after the asynchronous analysis finishes.
    if (postAction.type === 'return-to-dashboard') {
      const cache = postAction.cache || {};
      const targetRecordId = cache.targetRecordId || result.targetRecordId || scanRequest?.targetRecordId;
      if (targetRecordId) setDashboardFocusRecordId(targetRecordId);
      if (cache.refreshDashboard !== false) setRefreshKey((value) => value + 1);
      setActive('Dashboard');
    } else if (postAction.type === 'default' && scanRequest?.mode !== 'analysis-only' && scanRequest?.mode !== 'single-line') {
      // Preserve the established return behavior for weekly selection and auto-play.
      setActive('Dashboard');
    }
    handleActivity();
  }, [dataFolder, handleActivity, scanRequest]);

  const handleStartWeek = useCallback(async (profile, { auto = false, analysisOnly = false } = {}) => {
    if (!dataFolder?.handle || !profile) return;
    try {
      // Reset Dashboard records before advancing the piece or starting its scan.
      await clearDashboardRecords(dataFolder.handle);
      const existingTrades = await readSeasonTrades(dataFolder.handle, profile);
      const scheduledProfile = existingTrades.length === 0 && profile.nextScheduledWeek !== 'week1'
        ? await updateSeasonProfile(dataFolder.handle, profile.id, { nextScheduledWeek: 'week1' })
        : profile;
      handleActivity();
      setAutoPlayLock(auto);
      setScanRequest({ profileId: scheduledProfile.id, requestId: scheduledProfile.id + '-' + Date.now(), autoPlay: auto, mode: analysisOnly ? 'analysis-only' : 'weekly-selection' });
      setActive('AI Predictions');
    } catch (e) {
      console.error(e);
    }
  }, [dataFolder, handleActivity]);

  const handleAnalyzePiece = useCallback((profile) => handleStartWeek(profile, { analysisOnly: true }), [handleStartWeek]);

  const handleRunActivePieceAnalysis = useCallback((profile) => {
    if (!dataFolder?.handle || !profile) return;
    setAutoPlayLock(false);
    setScanRequest({ profileId: profile.id, requestId: 'analysis-only-' + profile.id + '-' + Date.now(), mode: 'analysis-only' });
    setActive('AI Predictions');
  }, [dataFolder]);

  const handleWorkspaceNavigation = useCallback(async (label) => {
    setActive(label);
    setSidebarOpen(false);
    if (label !== 'AI Predictions' || !dataFolder?.handle || scanRequest?.requestId) return;
    try {
      const profiles = await listSeasonProfiles(dataFolder.handle);
      const activeProfiles = profiles.filter((profile) =>
        profile.activePlayer !== false &&
        String(profile.status || 'active').toLowerCase() === 'active' &&
        !profile.selectedLines?.some((line) => line?.ticker)
      );
      const currentSeason = await latestSeason(dataFolder.handle);
      const profile = activeProfiles.find((item) => item.id === 'season-' + currentSeason) ||
        [...activeProfiles].sort((a, b) =>
          Number(b.season || 0) - Number(a.season || 0) ||
          Date.parse(b.createdAt || '') - Date.parse(a.createdAt || '')
        )[0];
      if (profile) handleRunActivePieceAnalysis(profile);
    } catch (error) {
      console.warn('Could not start automatic active-piece analysis:', error);
    }
  }, [dataFolder, scanRequest?.requestId, handleRunActivePieceAnalysis]);

  const handleDashboardRecordSaved = useCallback((recordId) => {
    if (!recordId) return;
    setDashboardFocusRecordId(recordId);
    setRefreshKey((value) => value + 1);
    setActive('Dashboard');
  }, []);

  const handleRunSingleLineAnalysis = useCallback(async (profile, record, { fullLadder = false } = {}) => {
    if (!record || !dataFolder?.handle) return;
    setAutoPlayLock(false);
    let resolvedProfile = profile;
    if (!resolvedProfile?.id) {
      try {
        const profiles = await listSeasonProfiles(dataFolder.handle);
        resolvedProfile = profiles.find((item) => item.id === record.seasonPieceId) || profiles.find((item) => item.activePlayer !== false) || profiles[0] || null;
      } catch (error) {
        console.error('Could not resolve the season piece for Dashboard analysis:', error);
      }
    }
    if (!resolvedProfile?.id) {
      window.alert('Cannot start analysis because no season piece profile is available. Open Season Manager and restore or create a season piece first.');
      return;
    }
    // Dashboard unmounts while the review runs. Preserve the selected piece at
    // App level so the returning Dashboard can immediately stage the reviewed rung.
    setDashboardPieceSelections((old) => ({ ...old, [record.id]: resolvedProfile.id }));
    setDashboardReviewCompletion((old) => old?.recordId === record.id ? null : old);
    const requestMode = fullLadder ? 'full-ladder-update' : 'single-line';
    const requestId = requestMode + '-' + resolvedProfile.id + '-' + record.id + '-' + record.ticker + '-' + Date.now();
    setScanRequest({ profileId: resolvedProfile.id, requestId, mode: requestMode, targetRecordId: record.id, targetTicker: record.ticker, targetSide: record.side, postAction: { type: 'return-to-dashboard', cache: { targetRecordId: record.id, refreshDashboard: true } } });
    setActive('AI Predictions');
  }, [dataFolder]);

  // Auto mode selects one eligible active piece at random every minute.
  useEffect(() => {
    const root = dataFolder?.handle;
    if (!root) return undefined;
    let cancelled = false;
    let running = false;
    const tick = async () => {
      if (cancelled || running || autoPlayLock || scanRequest || committingPlayBox) return;
      const releaseMonitor = await acquireDataFolderMonitor();
      if (!releaseMonitor || cancelled) { releaseMonitor?.(); return; }
      running = true;
      try {
        const profiles = await listSeasonProfiles(root);
        const queue = await readPlayBox(root);
        const candidates = [];
        for (let profile of profiles) {
          if (profile.auto !== true || profile.activePlayer === false || String(profile.status || 'active').toLowerCase() !== 'active') continue;
          const timeout = Date.parse(profile.autoTimeoutUntil || '');
          if (Number.isFinite(timeout) && timeout > Date.now()) continue;
          if (Number.isFinite(timeout) && timeout <= Date.now()) {
            profile = await updateSeasonProfile(root, profile.id, { autoAttempts: 0, autoTimeoutUntil: null });
          }
          if (queue.some((item) => item.profileId === profile.id)) continue;
          const trades = await readSeasonTrades(root, profile);
          if (hasCommittedSeasonPiece(profile, trades)) continue;
          candidates.push(profile);
        }
        if (candidates.length) {
          const profile = candidates[Math.floor(Math.random() * candidates.length)];
          const attempts = (Number(profile.autoAttempts) || 0) + 1;
          const attempted = await updateSeasonProfile(root, profile.id, { autoAttempts: attempts, autoLastAttemptAt: new Date().toISOString() });
          await handleStartWeek({ ...attempted, auto: true, autoAttempts: attempts }, { auto: true });
        }
      } catch (error) { console.warn('Auto-play scheduler failed:', error); }
      finally { running = false; releaseMonitor(); }
    };
    const timer = window.setInterval(tick, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [dataFolder, autoPlayLock, scanRequest, committingPlayBox, refreshKey, handleStartWeek]);

  return <div className="app-shell">
    <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
      <div className="brand"><div className="brand-mark"><Activity size={21}/></div><div className="brand-text"><b>AngelicG Trader</b><small>THE RL SPORTS BOOK</small></div><button className="mobile-close" onClick={() => setSidebarOpen(false)}><X size={18}/></button></div>
      <nav>{groups.map(group => {
        const items = filtered.filter(n => n.group === group);
        return items.length ? <div className="nav-group" key={group}><div className="nav-label">{group}</div>{items.map(item => { const Icon = item.icon; return <button key={item.label} className={`nav-item ${active === item.label ? 'active' : ''}`} disabled={autoPlayLock} onClick={() => { handleWorkspaceNavigation(item.label); }}><Icon size={17}/><span>{item.label}</span>{active === item.label && <span className="active-bar"/>}</button>; })}</div> : null;
      })}</nav>
      <div className="sidebar-bottom">
        <div className={`mode-card ${paperMode ? '' : 'live'}`}>
          <div className="mode-head">
            <span className={`live-dot ${paperMode ? '' : 'live'}`}></span>
            <b>{paperMode ? 'Paper trading mode' : 'Live trading mode'}</b>
          </div>
          <p>{paperMode ? 'Simulation only. Real orders disabled.' : 'Live recommendations. Real orders enabled.'}</p>
        </div>
        <div className="user-row"><div className="avatar">A</div><div><b>Local workspace</b><small>Development environment</small></div><Settings size={16}/></div>
      </div>
    </aside>
    {sidebarOpen && <div className="mobile-overlay" onClick={() => setSidebarOpen(false)}></div>}
    <main className="main">
      <header className="topbar">
        <button className="mobile-menu" disabled={autoPlayLock} onClick={() => setSidebarOpen(true)}><Menu size={19}/></button>
        <div className="breadcrumb">Workspace <ChevronRight size={14}/><b>{active}</b></div>
        <div className="top-actions">
          {kalshiAccount && <div className="header-kalshi-account"><b>{kalshiAccount.accountName}</b><span>${Number(kalshiAccount.balanceDollars || 0).toFixed(2)}</span></div>}
          <PaperModeToggle enabled={paperMode} onChange={handlePaperToggle} disabled={!dataFolder?.handle || !kalshiAccount?.connected} />
          <a className="header-doc-btn" title="Documentation" href="https://github.com/FOneEleven/AngelicGTrader/blob/main/README.md" target="_blank" rel="noreferrer"><FileText size={16}/><span>Docs</span></a>
          <div className="notification-anchor">
            <button className={`icon-btn notification-bell ${notifications.some((item) => !item.checked) ? 'has-notifications' : ''}`} title="Notifications" aria-label="Notifications" aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen((value) => !value)}>
              <Bell size={17}/>{notifications.some((item) => !item.checked) && <span className="notification-count">{notifications.filter((item) => !item.checked).length}</span>}
            </button>
            {notificationsOpen && <div className="notification-dropdown">
              <div className="notification-dropdown-head"><b>Notifications</b><span>{notifications.filter((item) => !item.checked).length} unchecked</span><button className="text-btn" onClick={() => setNotificationsOpen(false)}>Close</button></div>
              <div className="notification-list">
                {notifications.length ? notifications.map((item) => <article className={`notification-item ${item.checked ? 'checked' : ''} ${item.severity || 'info'}`} key={item.id}>
                  <div className="notification-item-title"><b>{item.title || item.type || 'Notification'}</b><small>{new Date(item.createdAt).toLocaleString()}</small></div>
                  <p>{item.message}</p>
                  {item.explanation && <small className="notification-explanation">{item.explanation}</small>}
                  {!item.checked && <button className="text-btn" onClick={async () => { await markNotificationChecked(dataFolder.handle, item.id); setNotifications(await readNotifications(dataFolder.handle)); }}>Mark checked</button>}
                  {item.checked && <small className="notification-checked-label">Checked</small>}
                </article>) : <div className="empty-state">No notifications.</div>}
              </div>
            </div>}
          </div>
        </div>
      </header>
      {autoPlayLock && <div className="auto-play-lock-banner"><RefreshCw size={17} className="spin"/><b>Auto play is resolving.</b> Please wait while the season piece completes its selection. Navigation is disabled.</div>}
      <div className="page-content">
        {active === 'Dashboard' && (
          <>
            <DataFolderConnect onFolderReady={setDataFolder} onDataCleared={() => setRefreshKey((value) => value + 1)} onAccountChange={(account) => { setKalshiAccount(account); if (!account?.connected) handlePaperToggle(true); }} />
            <Dashboard dataFolder={dataFolder} pieceSelections={dashboardPieceSelections} reviewCompletion={dashboardReviewCompletion} activityFilter={activityFilter} onActivityFilter={setActivityFilter} refreshKey={refreshKey} paperMode={paperMode} onNavigate={setActive} onActivity={handleActivity} onStartWeek={handleStartWeek} onAnalyzePiece={handleAnalyzePiece} onRunSingleLineAnalysis={handleRunSingleLineAnalysis} focusRecordId={dashboardFocusRecordId} onFocusRecordHandled={() => setDashboardFocusRecordId('')} playBox={playBox} onAddToPlayBox={handleAddToPlayBox} onRemoveFromPlayBox={handleRemoveFromPlayBox} onCommitPlayBox={handleCommitPlayBox} committingPlayBox={committingPlayBox} kalshiConnected={!!kalshiAccount?.connected} />
          </>
        )}
        {active === 'Live Market Scanner' && (
          <LiveMarketScanner dataFolder={dataFolder} onActivity={handleActivity} onNavigate={setActive} />
        )}
        {active === 'AI Predictions' && (
          <AIPredictions dataFolder={dataFolder} onActivity={handleActivity} onNavigate={setActive} scanRequest={scanRequest} onQueueSelection={handleAddToPlayBox} onScanResolved={handleScanResolved} onAnalyzePiece={handleRunActivePieceAnalysis} onDashboardRecordSaved={handleDashboardRecordSaved} autoPlayActive={autoPlayLock} />
        )}
        {active === 'Prediction History' && (
          <PredictionHistory dataFolder={dataFolder} refreshKey={refreshKey} onQueueSelection={handleAddToPlayBox} onActivity={handleActivity} />
        )}
        {active === 'System Logs' && <SystemLogs dataFolder={dataFolder} />}
        {active === 'Game Day' && (
          <GameDay dataFolder={dataFolder} refreshKey={refreshKey} onActivity={handleActivity} onStartWeek={handleStartWeek} onNavigate={setActive} />
        )}
        {active === 'Season Manager' && (
          <Recommendations dataFolder={dataFolder} refreshKey={refreshKey} paperMode={paperMode} kalshiAccount={kalshiAccount} onModeChange={handlePaperToggle} onActivity={handleActivity} onStartWeek={handleStartWeek} onNavigate={setActive} />
        )}
        {active !== 'Dashboard'
          && active !== 'Live Market Scanner'
          && active !== 'AI Predictions'
          && active !== 'Season Manager'
          && active !== 'Game Day'
          && active !== 'Prediction History'
          && active !== 'System Logs'
          && <Placeholder page={active} />}
      </div>
      <footer>
        <span>AngelicGTrader · Local development build</span>
        <span className={paperMode ? '' : 'live'}>{paperMode ? 'Paper mode' : 'Live mode'} <i className={`footer-dot ${paperMode ? '' : 'live'}`}></i></span>
      </footer>
    </main>
  </div>;
}
