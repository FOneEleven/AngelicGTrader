// AngelicGTrader — season/week data model + activity log + paper trading.
import { WEEKS, META, ensureStructure } from './dataFolder';
import { calculateTradeSettlementReturn, confirmedWalletReturns } from './settlement.js';
export { calculateTradeSettlementReturn, confirmedWalletReturns } from './settlement.js';

const SEASON_PREFIX = 'season-';
const INDEX_FILE = 'index.txt';
const ACTIVITY_FILE = 'activity.txt';
const SETTINGS_FILE = 'settings.txt';
const AI_SELECTIONS_FILE = 'ai-prediction-selections.txt';
const PLAY_BOX_FILE = 'play-box.json';

// --- Season discovery ---

export async function listSeasons(root) {
  const seasons = [];
  for await (const [name, handle] of root.entries()) {
    if (handle.kind !== 'directory') continue;
    const m = name.match(/^season-(\d+)$/);
    if (m) seasons.push(Number(m[1]));
  }
  return seasons.sort((a, b) => a - b);
}

export async function latestSeason(root) {
  const seasons = await listSeasons(root);
  return seasons.length ? seasons[seasons.length - 1] : 0;
}

// --- Low-level text helpers ---

async function writeText(dirHandle, filename, text) {
  const file = await dirHandle.getFileHandle(filename, { create: true });
  const w = await file.createWritable();
  await w.write(text);
  await w.close();
}

async function readText(dirHandle, filename) {
  try {
    const file = await dirHandle.getFileHandle(filename);
    return await (await file.getFile()).text();
  } catch {
    return null;
  }
}

// --- Season / week creation ---

export async function createSeason(root, seasonNumber) {
  const seasonDir = await root.getDirectoryHandle(`${SEASON_PREFIX}${seasonNumber}`, { create: true });
  const now = new Date().toISOString();
  await writeText(seasonDir, 'season.txt',
    `# AngelicGTrader season\nseason: ${seasonNumber}\ncreated: ${now}\nstatus: active\n`);

  for (const week of WEEKS) {
    const weekDir = await seasonDir.getDirectoryHandle(week, { create: true });
    await writeText(weekDir, 'week.txt',
      `# AngelicGTrader week\nseason: ${seasonNumber}\nweek: ${week}\ncreated: ${now}\nstatus: open\n`);
  }
  return seasonNumber;
}

export async function ensureSeason(root, { forceNew = false } = {}) {
  const current = await latestSeason(root);
  if (!forceNew && current > 0) {
    return { season: current, created: false };
  }
  const next = current + 1;
  await createSeason(root, next);
  return { season: next, created: true };
}

// --- Index file ---

export async function writeIndex(root, { season, activeWeek = 'week1' }) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const now = new Date().toISOString();
  const text =
    `# AngelicGTrader index\n` +
    `updated: ${now}\n` +
    `active_season: ${season}\n` +
    `active_week: ${activeWeek}\n` +
    `weeks: ${WEEKS.join(',')}\n`;
  await writeText(metaDir, INDEX_FILE, text);
}

export async function readIndex(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, INDEX_FILE);
  if (!text) return null;
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^(\w+):\s*(.+)$/);
    if (m && !line.startsWith('#')) out[m[1]] = m[2].trim();
  }
  return out;
}

// --- Activity log ---

export async function appendActivity(root, type, message, options = {}) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const file = await metaDir.getFileHandle(ACTIVITY_FILE, { create: true });
  const existing = await (await file.getFile()).text().catch(() => '');
  const line = `${options.timestamp || new Date().toISOString()} | ${type} | ${message}\n`;
  const w = await file.createWritable();
  await w.write(existing + line);
  await w.close();
  return line.trim();
}

export async function readActivity(root, limit = 20) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, ACTIVITY_FILE);
  if (!text) return [];
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [timestamp, type, ...rest] = line.split(' | ');
      return { timestamp, type, message: rest.join(' | ') };
    })
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, limit);
}

// --- Paper mode settings ---

export async function readSettings(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, SETTINGS_FILE);
  const out = { paperMode: true };
  if (!text) return out;
  for (const line of text.split('\n')) {
    const m = line.match(/^(\w+):\s*(.+)$/);
    if (!m || line.startsWith('#')) continue;
    out[m[1]] = m[2] === 'true' ? true : m[2] === 'false' ? false : m[2].trim();
  }
  return out;
}

export async function writeSettings(root, settings) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const lines = ['# AngelicGTrader settings', `updated: ${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(settings)) lines.push(`${k}: ${v}`);
  await writeText(metaDir, SETTINGS_FILE, lines.join('\n') + '\n');
  return settings;
}

// --- Staged Play Box ---
// Queue entries are selections only; no trade or stake is committed until the
// user explicitly commits the entire Play Box.
export async function readPlayBox(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, PLAY_BOX_FILE);
  if (!text) return [];
  try { const parsed = JSON.parse(text); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

export async function writePlayBox(root, items) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const next = Array.isArray(items) ? items : [];
  await writeText(metaDir, PLAY_BOX_FILE, JSON.stringify(next, null, 2) + '\n');
  return next;
}

// --- Trade records ---

export async function appendTrade(root, season, week, trade) {
  const seasonDir = await root.getDirectoryHandle(`${SEASON_PREFIX}${season}`, { create: true });
  const weekDir = await seasonDir.getDirectoryHandle(week, { create: true });
  const filename = 'trades.txt';
  const file = await weekDir.getFileHandle(filename, { create: true });
  const existing = await (await file.getFile()).text().catch(() => '');
  const header = existing
    ? ''
    : '# id\ttimestamp\tmatchup\tmarket\tside\tprice\tprobability\tstake\tpaper\tstatus\tmetadata_json\n';
  const row = [
    trade.id,
    trade.timestamp,
    trade.matchup,
    trade.market,
    trade.side,
    trade.price,
    trade.probability,
    trade.stake,
    trade.paper ? 'paper' : 'live',
    trade.status || 'open',
    JSON.stringify({ strategy: trade.strategy ?? null, selectionStrategy: trade.selectionStrategy ?? null, riskPreference: trade.riskPreference ?? null, diversityMode: trade.diversityMode ?? null, ticker: trade.ticker ?? null, line: trade.line ?? null, team: trade.team ?? null, opponent: trade.opponent ?? null, league: trade.league ?? null, gameTime: trade.gameTime ?? null, occurrenceTime: trade.occurrenceTime ?? null, eventTime: trade.eventTime ?? null, closeTime: trade.closeTime ?? null, expectedExpiration: trade.expectedExpiration ?? null, marketProbability: trade.marketProbability ?? null, modelProbability: trade.modelProbability ?? null, edge: trade.edge ?? null, modelVersion: trade.modelVersion ?? null, context: trade.context ?? null, reasoning: trade.reasoning ?? null, seasonPieceId: trade.seasonPieceId ?? null, week: trade.week ?? week, earnings: trade.earnings ?? null, profit: trade.profit ?? null, outcome: trade.outcome ?? null, resolutionStatus: trade.resolutionStatus ?? null, walletReturnedAmount: trade.walletReturnedAmount ?? null, walletReturnConfirmed: trade.walletReturnConfirmed === true, walletConfirmedAt: trade.walletConfirmedAt ?? null, sourceRecordId: trade.sourceRecordId ?? null, payoutMultiple: trade.payoutMultiple ?? null, source: trade.source ?? null, isQualifiedCandidate: trade.isQualifiedCandidate === true, ladderLines: trade.ladderLines ?? null, team: trade.team ?? null, opponent: trade.opponent ?? null, league: trade.league ?? null, event: trade.event ?? null, gameTime: trade.gameTime ?? null, occurrenceTime: trade.occurrenceTime ?? null, eventTime: trade.eventTime ?? null, closeTime: trade.closeTime ?? null, expectedExpiration: trade.expectedExpiration ?? null, yesAsk: trade.yesAsk ?? null, noAsk: trade.noAsk ?? null, yesBid: trade.yesBid ?? null, noBid: trade.noBid ?? null, orderGroupId: trade.orderGroupId ?? null, playBoxItemId: trade.playBoxItemId ?? null, resolutionDetails: trade.resolutionDetails ?? null, combinedOrderStake: trade.combinedOrderStake ?? null, orderId: trade.orderId ?? null, clientOrderId: trade.clientOrderId ?? null, fillCount: trade.fillCount ?? null, remainingCount: trade.remainingCount ?? null }),
  ].join('\t') + '\n';
  const w = await file.createWritable();
  await w.write(existing + header + row);
  await w.close();

  // Canonical append-only index used by the Dashboard Records panel.
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const recordsFile = await metaDir.getFileHandle('records.txt', { create: true });
  const recordsExisting = await (await recordsFile.getFile()).text().catch(() => '');
  const recordsWriter = await recordsFile.createWritable();
  await recordsWriter.write(recordsExisting + (recordsExisting ? '' : header) + row);
  await recordsWriter.close();
  return trade;
}

// Remove a record from every season/week file and the canonical Dashboard index.
// Permanently remove one season piece and data explicitly owned by that piece.
export async function deleteSeasonPiece(root, profileId) {
  if (!root || !profileId) throw new Error('A data folder and season-piece ID are required.');
  const profiles = await listSeasonProfiles(root);
  const profile = profiles.find((item) => item.id === profileId);
  if (!profile) throw new Error('Season piece not found: ' + profileId);

  // Remove only trade rows explicitly attributed to this piece. Shared grouped
  // Kalshi orders are preserved; deleting a piece never cancels a live order.
  const ownedTrades = await readSeasonTrades(root, profile);
  for (const trade of ownedTrades) await deleteTrade(root, trade.id);

  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const recordsText = await readText(metaDir, 'records.txt');
  if (recordsText) {
    const kept = recordsText.split('\n').filter((line) => {
      if (!line || line.startsWith('#')) return true;
      const columns = line.split('\t');
      try { return JSON.parse(columns[10] || '{}').seasonPieceId !== profileId; }
      catch { return true; }
    });
    await writeText(metaDir, 'records.txt', kept.join('\n'));
  }

  const staged = await readPlayBox(root);
  await writePlayBox(root, staged.filter((item) =>
    item?.seasonPieceId !== profileId && item?.profileId !== profileId
  ));

  await writeText(metaDir, SEASON_PROFILES_FILE, JSON.stringify(
    profiles.filter((item) => item.id !== profileId), null, 2
  ) + '\n');

  // A season folder belongs to exactly one season piece.
  await root.removeEntry(SEASON_PREFIX + profile.season, { recursive: true });
  await appendActivity(root, 'PIECE_DELETED', profile.name + ' and its associated season data deleted');
  return profile;
}

export async function deleteTrade(root, tradeId) {
  if (!tradeId) return false;
  let removed = false;
  const seasons = await listSeasons(root);
  for (const season of seasons) {
    const seasonDir = await root.getDirectoryHandle(SEASON_PREFIX + season, { create: false });
    for (const week of WEEKS) {
      let weekDir;
      try { weekDir = await seasonDir.getDirectoryHandle(week, { create: false }); } catch { continue; }
      const text = await readText(weekDir, 'trades.txt');
      if (!text) continue;
      const lines = text.split('\n');
      const kept = lines.filter((line) => {
        if (!line || line.startsWith('#')) return true;
        const match = line.split('\t')[0] === tradeId;
        if (match) removed = true;
        return !match;
      });
      if (kept.length !== lines.length) await writeText(weekDir, 'trades.txt', kept.join('\n'));
    }
  }
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const records = await readText(metaDir, 'records.txt');
  if (records) {
    const lines = records.split('\n');
    const kept = lines.filter((line) => !line || line.startsWith('#') || line.split('\t')[0] !== tradeId);
    if (kept.length !== lines.length) { await writeText(metaDir, 'records.txt', kept.join('\n')); removed = true; }
  }
  return removed;
}

const SEASON_PROFILES_FILE = 'season-profiles.json';
export async function listSeasonProfiles(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, SEASON_PROFILES_FILE);
  if (!text) return [];
  try { const parsed = JSON.parse(text); return Array.isArray(parsed) ? parsed.map((profile) => ({ activePlayer: true, auto: false, strategy: 'midpoint', selectionStrategy: '', safe: false, selectedLines: [], quotaValue: Number(profile.balance) || 0, gridBand: 'pre-even', riskPreference: 'probability', diversityMode: 'allow-overlap', splitCount: 2, piecePrompt: '', pieceMessages: [], nextScheduledWeek: 'week1', ...profile })).sort((a, b) => Number(a.season) - Number(b.season)) : []; } catch { return []; }
}

export async function createSeasonProfile(root, profile) {
  const season = (await latestSeason(root)) + 1;
  await createSeason(root, season);
  const createdAt = new Date().toISOString();
  const saved = { ...profile, season, id: 'season-' + season, createdAt, status: 'active', activePlayer: true, auto: false, originalAllocation: Number(profile.originalAllocation ?? profile.initialBalance ?? profile.balance ?? profile.quotaValue) || 0, initialBalance: Number(profile.initialBalance ?? profile.balance ?? profile.quotaValue) || 0, strategy: profile.strategy || 'midpoint', selectionStrategy: profile.selectionStrategy || '', safe: profile.safe === true, selectedLines: Array.isArray(profile.selectedLines) ? profile.selectedLines : [], quotaValue: Number(profile.quotaValue ?? profile.balance) || 0, gridBand: profile.gridBand || 'pre-even', riskPreference: profile.riskPreference || 'probability', diversityMode: profile.diversityMode || 'allow-overlap', splitCount: Number(profile.splitCount) || 2, piecePrompt: profile.piecePrompt || '', pieceMessages: Array.isArray(profile.pieceMessages) ? profile.pieceMessages : [], nextScheduledWeek: 'week1', name: profile.name || ('Season ' + season + '-' + profile.nonce) };
  const seasonDir = await root.getDirectoryHandle(SEASON_PREFIX + season, { create: false });
  await writeText(seasonDir, 'season-profile.json', JSON.stringify(saved, null, 2) + '\n');
  const profiles = await listSeasonProfiles(root);
  profiles.push(saved);
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  await writeText(metaDir, SEASON_PROFILES_FILE, JSON.stringify(profiles, null, 2) + '\n');
  await appendActivity(root, 'SEASON_START', saved.name + ' created · ' + (saved.paperMode ? 'Paper' : 'Live') + ' season');
  return saved;
}



export async function reserveSeasonPiece(root, profileId, reason = 'manual') {
  const profile = (await listSeasonProfiles(root)).find((item) => item.id === profileId);
  if (!profile) throw new Error('Season piece not found: ' + profileId);
  if (profile.status === 'inactive') throw new Error('Retired pieces cannot be moved to reserve.');
  const updated = await updateSeasonProfile(root, profileId, {
    status: 'reserve', activePlayer: false, reservedAt: new Date().toISOString(),
    reserveReason: reason,
  });
  await appendActivity(root, 'PIECE_RESERVED', updated.name + ' moved to reserve · ' + reason);
  return updated;
}

export async function restoreSeasonPiece(root, profileId) {
  const profile = (await listSeasonProfiles(root)).find((item) => item.id === profileId);
  if (!profile) throw new Error('Season piece not found: ' + profileId);
  if (profile.status !== 'reserve') throw new Error('Only reserved pieces can be restored.');
  const hasPendingSelection = profile.selectedLines?.some((line) => line?.ticker);
  const updated = await updateSeasonProfile(root, profileId, {
    status: 'active', activePlayer: !hasPendingSelection, reservedAt: null, reserveReason: null,
    restoredAt: new Date().toISOString(),
  });
  await appendActivity(root, 'PIECE_RESTORED', updated.name + ' returned to Active');
  return updated;
}

const NOTIFICATIONS_FILE = 'notifications.json';
export async function readNotifications(root) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(dir, NOTIFICATIONS_FILE);
  if (!text) return [];
  try { const parsed = JSON.parse(text); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}
export async function writeNotifications(root, items) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  const next = Array.isArray(items) ? items : [];
  await writeText(dir, NOTIFICATIONS_FILE, JSON.stringify(next, null, 2) + '\n');
  return next;
}
export async function addNotification(root, notification) {
  const items = await readNotifications(root);
  const key = notification.dedupeKey || '';
  if (key && items.some((item) => item.dedupeKey === key && !item.checked)) return items;
  const next = [{ id: 'notice-' + Date.now() + '-' + Math.random().toString(16).slice(2), createdAt: new Date().toISOString(), checked: false, ...notification }, ...items].slice(0, 500);
  return writeNotifications(root, next);
}
export async function markNotificationChecked(root, notificationId) {
  const items = await readNotifications(root);
  return writeNotifications(root, items.map((item) => item.id === notificationId ? { ...item, checked: true, checkedAt: new Date().toISOString() } : item));
}
export async function readBuyoutMonitorState(root) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(dir, 'buyout-monitor.json');
  if (!text) return {};
  try { const parsed = JSON.parse(text); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; }
}
export async function writeBuyoutMonitorState(root, state) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  await writeText(dir, 'buyout-monitor.json', JSON.stringify(state || {}, null, 2) + '\\n');
  return state || {};
}

export async function updateSeasonProfile(root, profileId, patch) {
  const profiles = await listSeasonProfiles(root);
  const index = profiles.findIndex((profile) => profile.id === profileId);
  if (index < 0) throw new Error('Season piece not found: ' + profileId);
  const updated = { ...profiles[index], ...patch, updatedAt: new Date().toISOString() };
  profiles[index] = updated;
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  await writeText(metaDir, SEASON_PROFILES_FILE, JSON.stringify(profiles, null, 2) + '\n');
  const seasonDir = await root.getDirectoryHandle(SEASON_PREFIX + updated.season, { create: true });
  await writeText(seasonDir, 'season-profile.json', JSON.stringify(updated, null, 2) + '\n');
  return updated;
}

export async function readSeasonTrades(root, profile) {
  if (!profile) return [];
  const trades = [];
  for (const week of WEEKS) {
    const rows = await readTrades(root, profile.season, week);
    for (const trade of rows) {
      // Each Play Box contributor has its own trade row and seasonPieceId,
      // even when several pieces fund the same grouped Kalshi order.
      if (trade.seasonPieceId === profile.id) trades.push({ ...trade, week });
    }
  }
  return trades.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
}



const CASH_OUT_FILL_STATE_FILE = 'kalshi-cash-out-fills.json';

// Attribute Kalshi sell fills to this app's live committed positions. Shared
// Play Box orders are apportioned by each piece's share of the original stake.
export async function applyKalshiCashOutFills(root, fills = []) {
  if (!root || !Array.isArray(fills) || !fills.length) return { applied: 0, pnl: 0 };
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  let state = {};
  try { state = JSON.parse(await readText(metaDir, CASH_OUT_FILL_STATE_FILE) || '{}'); } catch {}
  const appliedIds = new Set(Array.isArray(state.appliedFillIds) ? state.appliedFillIds : []);
  const profiles = await listSeasonProfiles(root);
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const entries = [];
  for (const profile of profiles) {
    const trades = await readSeasonTrades(root, profile);
    for (const trade of trades) {
      if (trade.paper || !trade.ticker || !trade.orderId || !(Number(trade.fillCount) > 0)) continue;
      if (/^(closed|settled|resolved|won|lost)$/i.test(String(trade.status || '')) ||
          ['resolved', 'settled'].includes(String(trade.resolutionStatus || '').toLowerCase())) continue;
      const stake = Math.max(0, Number(trade.stake ?? trade.allocation) || 0);
      const combinedStake = Math.max(stake, Number(trade.combinedOrderStake) || stake);
      const filled = Math.max(0, Number(trade.fillCount) || 0) * (combinedStake > 0 ? stake / combinedStake : 0);
      const available = Math.max(0, filled - (Number(trade.cashOutContracts) || 0));
      if (available > 0) entries.push({ profileId: profile.id, trade, available });
    }
  }
  let applied = 0;
  let totalPnl = 0;
  const orderedFills = [...fills].sort((a, b) =>
    (Date.parse(a.created_time || a.created_at || '') || 0) - (Date.parse(b.created_time || b.created_at || '') || 0)
  );
  for (const fill of orderedFills) {
    const fillId = String(fill.fill_id || fill.trade_id || fill.id || '');
    if (!fillId || appliedIds.has(fillId) || String(fill.action || '').toLowerCase() !== 'sell') continue;
    const ticker = String(fill.ticker || '');
    const side = String(fill.side || '').toUpperCase();
    if (!ticker || !['YES', 'NO'].includes(side)) continue;
    const quantity = Number(fill.count_fp ?? fill.count ?? fill.quantity);
    if (!(quantity > 0)) continue;
    const rawPrice = side === 'YES' ? (fill.yes_price_dollars ?? fill.yes_price) : (fill.no_price_dollars ?? fill.no_price);
    let sellPrice = Number(rawPrice);
    if (!Number.isFinite(sellPrice)) continue;
    if (sellPrice > 1) sellPrice /= 100;
    if (sellPrice < 0 || sellPrice > 1) continue;

    const matches = entries.filter((entry) => entry.available > 0 &&
      String(entry.trade.ticker) === ticker && String(entry.trade.side || '').toUpperCase() === side);
    const totalAvailable = matches.reduce((sum, entry) => sum + entry.available, 0);
    if (!(totalAvailable > 0)) continue;
    const amountToAllocate = Math.min(quantity, totalAvailable);
    const allocations = matches.map((entry) => ({
      entry,
      qty: Math.min(entry.available, amountToAllocate * entry.available / totalAvailable),
    }));
    let allocated = allocations.reduce((sum, item) => sum + item.qty, 0);
    for (const item of allocations) {
      if (allocated >= amountToAllocate - 1e-8) break;
      const extra = Math.min(item.entry.available - item.qty, amountToAllocate - allocated);
      item.qty += extra;
      allocated += extra;
    }

    const profileChanges = new Map();
    let fillPnl = 0;
    for (const { entry, qty } of allocations) {
      if (!(qty > 0)) continue;
      const trade = entry.trade;
      const entryPrice = Number(trade.price ?? (Number(trade.marketProbability) * 100)) / 100;
      if (!(entryPrice >= 0 && entryPrice <= 1)) continue;
      const soldContracts = Math.round(qty * 10000) / 10000;
      const pnl = Math.round((sellPrice - entryPrice) * soldContracts * 100) / 100;
      await updateTradeRecord(root, trade.id, {
        cashOutContracts: Math.round(((Number(trade.cashOutContracts) || 0) + soldContracts) * 10000) / 10000,
        cashOutProceeds: Math.round(((Number(trade.cashOutProceeds) || 0) + soldContracts * sellPrice) * 100) / 100,
        cashOutCostBasis: Math.round(((Number(trade.cashOutCostBasis) || 0) + soldContracts * entryPrice) * 100) / 100,
        cashOutPnl: Math.round(((Number(trade.cashOutPnl) || 0) + pnl) * 100) / 100,
        cashOutFillIds: [...new Set([...(trade.cashOutFillIds || []), fillId])],
      });
      entry.available = Math.max(0, entry.available - soldContracts);
      fillPnl += pnl;
      const change = profileChanges.get(entry.profileId) || { pnl: 0, loss: 0 };
      change.pnl += pnl;
      if (pnl < 0) change.loss += Math.abs(pnl);
      profileChanges.set(entry.profileId, change);
    }
    for (const [profileId, change] of profileChanges) {
      const profile = profileById.get(profileId);
      if (!profile) continue;
      const updated = await updateSeasonProfile(root, profileId, {
        cashOutNetAdjustment: Math.round(((Number(profile.cashOutNetAdjustment) || 0) + change.pnl) * 100) / 100,
        // Realized losses lower the reusable allocation; gains never raise it.
        originalAllocation: Math.max(0, Math.round((Number(profile.originalAllocation ?? profile.initialBalance ?? profile.balance ?? 0) - change.loss) * 100) / 100),
      });
      profileById.set(profileId, updated);
    }
    appliedIds.add(fillId);
    applied += 1;
    totalPnl += fillPnl;
  }
  await writeText(metaDir, CASH_OUT_FILL_STATE_FILE, JSON.stringify({
    appliedFillIds: [...appliedIds], updatedAt: new Date().toISOString(),
  }, null, 2) + '\n');
  return { applied, pnl: Math.round(totalPnl * 100) / 100 };
}

export async function splitSeasonPiece(root, profile, requestedCount) {
  const count = Math.max(2, Math.min(20, Math.floor(Number(requestedCount) || 0)));
  if (!profile?.id || !Number.isFinite(Number(profile.balance)) || Number(profile.balance) <= 0) {
    throw new Error('This piece has no available value to split.');
  }
  if (profile.splitInto?.length || profile.activePlayer === false) {
    throw new Error('This piece is already inactive or has already been split.');
  }

  const totalValue = Math.round(Number(profile.balance) * 100) / 100;
  const baseCents = Math.floor(totalValue * 100 / count);
  const remainder = Math.round(totalValue * 100) - baseCents * count;
  const children = [];

  for (let i = 0; i < count; i += 1) {
    const childCents = baseCents + (i < remainder ? 1 : 0);
    const childValue = childCents / 100;
    const child = await createSeasonProfile(root, {
      ...profile,
      id: undefined,
      season: undefined,
      balance: childValue,
      initialBalance: childValue,
      originalAllocation: childValue,
      quotaValue: childValue,
      parentPieceId: profile.id,
      parentSeason: profile.season,
      splitIndex: i + 1,
      splitCount: count,
      splitInto: undefined,
      activePlayer: true,
      status: 'active',
      createdFromSplitAt: new Date().toISOString(),
      name: profile.name + ' · ' + (i + 1) + '/' + count,
    });
    children.push(child);
  }

  const updatedParent = await updateSeasonProfile(root, profile.id, {
    balance: 0,
    activePlayer: false,
    status: 'split',
    splitCount: count,
    splitInto: children.map((child) => child.id),
    splitAt: new Date().toISOString(),
  });

  return { parent: updatedParent, children };
}

export async function advanceSeasonWeek(root, profile) {
  const index = Math.max(0, WEEKS.indexOf(profile?.nextScheduledWeek || 'week1'));
  const nextScheduledWeek = WEEKS[Math.min(index + 1, WEEKS.length - 1)];
  return updateSeasonProfile(root, profile.id, { nextScheduledWeek });
}

export async function readTrades(root, season, week) {
  const seasonDir = await root.getDirectoryHandle(SEASON_PREFIX + season, { create: true });
  const weekDir = await seasonDir.getDirectoryHandle(week, { create: true });
  const text = await readText(weekDir, 'trades.txt');
  if (!text) return [];
  return text
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((line) => {
      const fields = line.split('\t');
      const [id, timestamp, matchup, market, side, price, probability, stake, paper, status] = fields;
      let metadata = {};
      try { metadata = fields.length > 10 ? JSON.parse(fields.slice(10).join('\t')) : {}; } catch { /* retain legacy row */ }
      return { id, timestamp, matchup, market, side, price, probability, stake, paper: paper === 'paper', status, ...metadata };
    });
}

export async function tradeSummary(root, season, week) {
  const trades = await readTrades(root, season, week);
  return {
    total: trades.length,
    paper: trades.filter((t) => t.paper).length,
    live: trades.filter((t) => !t.paper).length,
  };
}

// --- Bootstrap ---

export async function bootstrapDataFolder(root) {
  await ensureStructure(root);
  const { season, created } = await ensureSeason(root, { forceNew: false });
  await writeIndex(root, { season, activeWeek: 'week1' });

  if (created) {
    await appendActivity(root, 'SEASON_START', `Season ${season} started`);
  }
  return { season, created };
}

// Persist ladders explicitly added from Live Market Scanner.
export async function readAIPredictionSelections(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, AI_SELECTIONS_FILE);
  if (!text) return [];
  try { const parsed = JSON.parse(text); return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : []; }
  catch { return []; }
}

export async function writeAIPredictionSelections(root, selections) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const unique = [...new Set((selections || []).filter((v) => typeof v === 'string'))];
  await writeText(metaDir, AI_SELECTIONS_FILE, JSON.stringify(unique, null, 2) + '\n');
  return unique;
}


// Save every scanner-qualified candidate after its final matchup interrogation.
// These are review/history entries, not trades: they are not added to weekly trades
// and therefore cannot affect piece worth or wallet-return accounting.
const dashboardRecordWriteQueues = new WeakMap();

async function withDashboardRecordWriteLock(root, operation) {
  const previous = dashboardRecordWriteQueues.get(root) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  dashboardRecordWriteQueues.set(root, current);
  await previous.catch(() => {});
  try {
    return await operation();
  } finally {
    release();
    if (dashboardRecordWriteQueues.get(root) === current) dashboardRecordWriteQueues.delete(root);
  }
}

export async function appendQualifiedCandidate(root, candidate) {
  return withDashboardRecordWriteLock(root, async () => {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const file = await metaDir.getFileHandle('records.txt', { create: true });
  const existing = await (await file.getFile()).text().catch(() => '');
  const id = candidate.id || ('qualified-' + candidate.seasonPieceId + '-' + candidate.ticker + '-' + candidate.side);
  const row = [
    id, candidate.timestamp || new Date().toISOString(), candidate.matchup || '',
    candidate.market || '', candidate.side || '', Math.round(Number(candidate.price) || 0),
    Math.round((Number(candidate.probability) || 0) * 100), 0, 'paper',
    candidate.status || 'qualified-review',
    JSON.stringify({
      isQualifiedCandidate: true, source: candidate.source || 'qualified-candidate', ticker: candidate.ticker || null,
      marketType: candidate.marketType || 'team-total',
      league: candidate.league || null, team: candidate.team || null, opponent: candidate.opponent || null,
      gameTime: candidate.gameTime || null, occurrenceTime: candidate.occurrenceTime || candidate.gameTime || null,
      expectedExpiration: candidate.expectedExpiration || null, event: candidate.event || null,
      ladderLines: Array.isArray(candidate.ladderLines) ? candidate.ladderLines : null,
      line: candidate.line ?? null, marketProbability: candidate.marketProbability ?? null,
      modelProbability: candidate.probability ?? null, edge: candidate.edge ?? null,
      finalSideProbability: candidate.finalSideProbability ?? null, finalEdge: candidate.finalEdge ?? null,
      payoutMultiple: candidate.payoutMultiple ?? null, seasonPieceId: candidate.seasonPieceId || null,
      season: candidate.season ?? null, week: candidate.week || null,
      strategy: candidate.strategy || null, risk: candidate.risk || null,
      baselineAnalysis: candidate.baselineAnalysis || null,
      finalInterrogation: candidate.finalInterrogation || null,
      finalVerdict: candidate.finalVerdict || 'REVIEW',
      finalProbabilityYes: candidate.finalProbabilityYes ?? null,
      initialFinalProbabilityYes: candidate.initialFinalProbabilityYes ?? null,
      initialFinalSideProbability: candidate.initialFinalSideProbability ?? null,
      initialProbabilityCapturedAt: candidate.initialProbabilityCapturedAt ?? null,
      resolvedOutcome: candidate.resolvedOutcome ?? null,
      resolvedAt: candidate.resolvedAt ?? null,
      resolvedWinningTicker: candidate.resolvedWinningTicker ?? null,
      resolvedWinningLine: candidate.resolvedWinningLine ?? null,
      resolvedWinningProbability: candidate.resolvedWinningProbability ?? null,
      motivationAdjustmentPoints: candidate.finalInterrogation?.interrogation?.motivationAdjustmentPoints ?? 0,
      motivationAssessment: candidate.finalInterrogation?.interrogation?.motivationAssessment || 'Not supplied by final interrogation.',
    }),
  ].join('\t');
  const lines = existing.split('\n').filter(Boolean);
  const header = '# id\ttimestamp\tmatchup\tmarket\tside\tprice\tprobability\tstake\tpaper\tstatus\tmetadata_json';
  const withoutPrevious = lines.filter((line) => line.startsWith('#') || line.split('\t')[0] !== id);
  if (!withoutPrevious.some((line) => line.startsWith('#'))) withoutPrevious.unshift(header);
  const writer = await file.createWritable();
  await writer.write(withoutPrevious.join('\n') + '\n' + row + '\n');
  await writer.close();
  return { ...candidate, id, isQualifiedCandidate: true };
  });
}

// Update one qualified-review record in the canonical Dashboard feed without
// touching season trade files or wallet accounting.
export async function updateQualifiedCandidate(root, recordId, patch) {
  if (!recordId) throw new Error('A qualified-review record ID is required.');
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, 'records.txt');
  if (!text) return null;
  let updated = null;
  const lines = text.split('\n').map((line) => {
    if (!line || line.startsWith('#')) return line;
    const fields = line.split('\t');
    if (fields[0] !== recordId) return line;
    let metadata = {};
    try { metadata = fields.length > 10 ? JSON.parse(fields.slice(10).join('\t')) : {}; } catch {}
    const next = { ...metadata, ...patch };
    fields[9] = patch.status ?? fields[9];
    fields.splice(10, fields.length - 10, JSON.stringify(next));
    updated = { id: fields[0], timestamp: fields[1], matchup: fields[2], market: fields[3], side: fields[4], price: fields[5], probability: fields[6], stake: fields[7], paper: fields[8] === 'paper', status: fields[9], ...next };
    return fields.join('\t');
  });
  if (updated) await writeText(metaDir, 'records.txt', lines.join('\n'));
  return updated;
}

// Clear the Dashboard's canonical record feed when a new season-piece week starts.
// Weekly trade files are deliberately preserved for season accounting and history.
export async function clearDashboardRecords(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  await writeText(metaDir, 'dashboard-records-reset.txt', new Date().toISOString() + '\n');
  return true;
}

export async function readDashboardRecords(root) {
  const records = await readAllRecords(root);
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const resetValue = await readText(metaDir, 'dashboard-records-reset.txt');
  const resetAt = resetValue ? Date.parse(resetValue.trim()) : NaN;
  if (!Number.isFinite(resetAt)) return records;
  return records.filter((record) => {
    const timestamp = Date.parse(record.timestamp || '');
    return Number.isFinite(timestamp) && timestamp > resetAt;
  });
}

// Read the canonical record feed shared by every dashboard view.
export async function readAllRecords(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(metaDir, 'records.txt');
  if (!text) return [];
  return text.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => {
    const fields = line.split('\t');
    const [id, timestamp, matchup, market, side, price, probability, stake, paper, status] = fields;
    let metadata = {};
    try { metadata = fields.length > 10 ? JSON.parse(fields.slice(10).join('\t')) : {}; } catch {}
    return { id, timestamp, matchup, market, side, price, probability, stake, paper: paper === 'paper', status, ...metadata };
  }).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
}


// --- Resolution and inactive-piece archive ---
const INACTIVE_PIECES_FILE = 'inactive-pieces.json';

export async function readInactivePieces(root) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  const text = await readText(dir, INACTIVE_PIECES_FILE);
  if (!text) return [];
  try { const parsed = JSON.parse(text); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

export async function writeInactivePieces(root, pieces) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  const next = Array.isArray(pieces) ? pieces : [];
  await writeText(dir, INACTIVE_PIECES_FILE, JSON.stringify(next, null, 2) + '\n');
  return next;
}

export async function archiveInactivePiece(root, profile, trades, reason) {
  const currentWorth = Math.max(0, confirmedWalletReturns(trades || []) + (Number(profile.cashOutNetAdjustment) || 0));
  const snapshot = {
    ...profile, activePlayer: false, status: 'inactive', currentWorth,
    inactiveSince: profile.inactiveSince || new Date().toISOString(),
    inactiveReason: reason || 'Selected market did not satisfy the contract.',
    participatedMatches: (trades || []).map((trade) => ({
      id: trade.id, matchup: trade.matchup, market: trade.market, ticker: trade.ticker,
      line: trade.line, side: trade.side, outcome: trade.outcome || null,
      team: trade.scoreTeam || trade.team || null, opponent: trade.scoreOpponent || trade.opponent || null,
      teamScore: trade.scoreTeamPoints ?? null, opponentScore: trade.scoreOpponentPoints ?? null,
      scoreComparison: trade.scoreComparison || null,
      status: trade.status, stake: Number(trade.stake) || 0,
      payout: Number(trade.walletReturnedAmount) || 0,
      resolvedAt: trade.resolvedAt || null, week: trade.week,
    })),
  };
  const current = await readInactivePieces(root);
  const next = [...current.filter((item) => item.id !== snapshot.id), snapshot];
  await writeInactivePieces(root, next);
  return snapshot;
}

export async function removeInactivePiece(root, profileId) {
  const next = (await readInactivePieces(root)).filter((item) => item.id !== profileId);
  await writeInactivePieces(root, next);
  return next;
}

export async function updateTradeRecord(root, tradeId, patch) {
  if (!tradeId) throw new Error('A trade ID is required.');
  let updatedTrade = null;
  const seasons = await listSeasons(root);
  for (const season of seasons) {
    const seasonDir = await root.getDirectoryHandle(SEASON_PREFIX + season, { create: false });
    for (const week of WEEKS) {
      let weekDir;
      try { weekDir = await seasonDir.getDirectoryHandle(week, { create: false }); } catch { continue; }
      const text = await readText(weekDir, 'trades.txt');
      if (!text) continue;
      let changed = false;
      const lines = text.split('\n').map((line) => {
        if (!line || line.startsWith('#')) return line;
        const fields = line.split('\t');
        if (fields[0] !== tradeId) return line;
        let metadata = {};
        try { metadata = fields.length > 10 ? JSON.parse(fields.slice(10).join('\t')) : {}; } catch {}
        const next = { ...metadata, ...patch };
        fields[4] = patch.side ?? fields[4];
        fields[9] = patch.status ?? fields[9];
        fields.splice(10, fields.length - 10, JSON.stringify(next));
        updatedTrade = {
          id: fields[0], timestamp: fields[1], matchup: fields[2], market: fields[3],
          side: fields[4], price: fields[5], probability: fields[6], stake: fields[7],
          paper: fields[8] === 'paper', status: fields[9], ...next, week,
        };
        changed = true;
        return fields.join('\t');
      });
      if (changed) await writeText(weekDir, 'trades.txt', lines.join('\n'));
    }
  }
  const dir = await root.getDirectoryHandle(META, { create: true });
  const records = await readText(dir, 'records.txt');
  if (records) {
    const lines = records.split('\n').map((line) => {
      if (!line || line.startsWith('#')) return line;
      const fields = line.split('\t');
      if (fields[0] !== tradeId) return line;
      let metadata = {};
      try { metadata = fields.length > 10 ? JSON.parse(fields.slice(10).join('\t')) : {}; } catch {}
      fields[4] = patch.side ?? fields[4];
      fields[4] = patch.side ?? fields[4];
      fields[9] = patch.status ?? fields[9];
      fields.splice(10, fields.length - 10, JSON.stringify({ ...metadata, ...patch }));
      updatedTrade = { id: fields[0], timestamp: fields[1], matchup: fields[2], market: fields[3], side: fields[4], price: fields[5], probability: fields[6], stake: fields[7], paper: fields[8] === 'paper', status: fields[9], ...metadata, ...patch };
      return fields.join('\t');
    });
    await writeText(dir, 'records.txt', lines.join('\n'));
  }
  return updatedTrade;
}
