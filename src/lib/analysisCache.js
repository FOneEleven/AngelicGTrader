// Persistent OpenAI analysis cache in meta/ai-analysis-cache.txt.
import { META } from './dataFolder';

const FILE = 'ai-analysis-cache.txt';
export const AI_ANALYSIS_TTL_MS = 12 * 60 * 60 * 1000;
let cacheWriteQueue = Promise.resolve();

async function readText(root) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  try {
    const file = await dir.getFileHandle(FILE);
    return await (await file.getFile()).text();
  } catch { return ''; }
}
async function writeText(root, text) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let writer;
    try {
      // Reacquire both handles for each attempt so a stale File System Access
      // handle is never reused after another operation changes the file.
      const dir = await root.getDirectoryHandle(META, { create: true });
      const file = await dir.getFileHandle(FILE, { create: true });
      writer = await file.createWritable();
      await writer.write(text);
      await writer.close();
      return;
    } catch (error) {
      lastError = error;
      try { await writer?.abort(); } catch { /* best-effort rollback */ }
      const conflict = error?.name === 'InvalidStateError' ||
        /state has changed since it was read|cached in an interface object/i.test(error?.message || '');
      if (!conflict || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
  throw lastError;
}
export async function readAnalysisCache(root) {
  const text = await readText(root);
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
export async function getCachedAnalysis(root, key, maxAgeMs = AI_ANALYSIS_TTL_MS) {
  const cache = await readAnalysisCache(root);
  const entry = cache[key];
  if (!entry?.cachedAt || !entry?.data) return null;
  const age = Date.now() - Date.parse(entry.cachedAt);
  return Number.isFinite(age) && age >= 0 && age <= maxAgeMs ? entry : null;
}
export async function setCachedAnalyses(root, entries) {
  if (!Array.isArray(entries) || !entries.length) return [];
  const commit = async () => {
    const cache = await readAnalysisCache(root);
    const cachedAt = new Date().toISOString();
    const written = [];
    for (const [key, data] of entries) {
      if (!key || !data) continue;
      cache[key] = { cachedAt, data };
      written.push(cache[key]);
    }
    if (written.length) await writeText(root, JSON.stringify(cache, null, 2) + '\n');
    return written;
  };
  const run = () => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request('angelicgtrader-ai-analysis-cache', commit);
    }
    return commit();
  };
  const pending = cacheWriteQueue.then(run, run);
  cacheWriteQueue = pending.catch(() => {});
  return pending;
}
export async function setCachedAnalysis(root, key, data) {
  const [entry] = await setCachedAnalyses(root, [[key, data]]);
  return entry;
}
