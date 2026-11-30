const META = 'meta';
const LEGACY_FILE = 'system-logs.txt';
const LOG_DIRECTORY = 'system-logs';
const LOG_PREFIX = 'system-log-';
const MAX_ENTRIES_PER_LOG = 3000;
const MIGRATION_MARKER = 'migration-v1.done';

async function readText(dirHandle, filename) {
  try {
    const file = await dirHandle.getFileHandle(filename);
    return await (await file.getFile()).text();
  } catch { return ''; }
}

function localDate(value) {
  const date = value instanceof Date ? value : new Date(value || '');
  const valid = Number.isFinite(date.getTime()) ? date : new Date();
  return [valid.getFullYear(), String(valid.getMonth() + 1).padStart(2, '0'), String(valid.getDate()).padStart(2, '0')].join('-');
}

function validDate(value) {
  return localDate(value);
}

function logFilename(number, date) {
  return LOG_PREFIX + String(number).padStart(4, '0') + '-' + date + '.json';
}

async function listLogFiles(logDir) {
  const files = [];
  for await (const [name, handle] of logDir.entries()) {
    if (handle.kind !== 'file') continue;
    const match = name.match(/^system-log-(\d+)-(\d{4}-\d{2}-\d{2})\.json$/);
    if (!match) continue;
    files.push({ number: Number(match[1]), date: match[2], name, handle });
  }
  return files.sort((a, b) => a.number - b.number);
}

async function readEntries(fileHandle) {
  try {
    const text = await (await fileHandle.getFile()).text();
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

async function writeEntries(logDir, filename, entries) {
  const file = await logDir.getFileHandle(filename, { create: true });
  const writer = await file.createWritable();
  await writer.write(JSON.stringify(entries, null, 2));
  await writer.close();
}

async function migrateLegacyLogs(metaDir, logDir) {
  if (await readText(logDir, MIGRATION_MARKER)) return;
  const legacyText = await readText(metaDir, LEGACY_FILE);
  let legacyEntries = [];
  try {
    const parsed = JSON.parse(legacyText);
    if (Array.isArray(parsed)) legacyEntries = parsed;
  } catch {}
  if (legacyEntries.length) {
    const byDate = new Map();
    for (const entry of legacyEntries) {
      const date = validDate(entry.timestamp);
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push(entry);
    }
    let number = 1;
    for (const [date, datedEntries] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      for (let offset = 0; offset < datedEntries.length; offset += MAX_ENTRIES_PER_LOG) {
        await writeEntries(logDir, logFilename(number++, date), datedEntries.slice(offset, offset + MAX_ENTRIES_PER_LOG));
      }
    }
    try { await metaDir.removeEntry(LEGACY_FILE); } catch {}
  }
  const marker = await logDir.getFileHandle(MIGRATION_MARKER, { create: true });
  const writer = await marker.createWritable();
  await writer.write(new Date().toISOString());
  await writer.close();
}

async function getLogStorage(root) {
  const metaDir = await root.getDirectoryHandle(META, { create: true });
  const logDir = await metaDir.getDirectoryHandle(LOG_DIRECTORY, { create: true });
  await migrateLegacyLogs(metaDir, logDir);
  return logDir;
}

export async function readSystemLogFiles(root) {
  if (!root) return [];
  const logDir = await getLogStorage(root);
  const files = await listLogFiles(logDir);
  const logs = [];
  for (const file of files) {
    logs.push({
      number: file.number,
      date: file.date,
      filename: file.name,
      entries: await readEntries(file.handle),
    });
  }
  const currentNumber = logs.length ? logs[logs.length - 1].number : null;
  return logs.map((log) => ({ ...log, isCurrent: log.number === currentNumber }));
}

// Backward-compatible flattened reader for any older caller.
export async function readSystemLogs(root) {
  const logs = await readSystemLogFiles(root);
  return logs.flatMap((log) => log.entries);
}

let writeQueue = Promise.resolve();

export function appendSystemLogs(root, entries) {
  const write = async () => {
    if (!root || !Array.isArray(entries) || !entries.length) return [];
    const logDir = await getLogStorage(root);
    const added = entries.map((entry) => {
      const timestamp = entry.timestamp || new Date().toISOString();
      return {
        id: 'log-' + Date.now() + '-' + Math.random().toString(16).slice(2),
        timestamp,
        time: entry.time || new Date(timestamp).toLocaleTimeString(),
        message: String(entry.message || ''),
      };
    });
    const files = await listLogFiles(logDir);
    let current = files[files.length - 1] || null;
    const today = localDate(new Date());
    let currentEntries = current ? await readEntries(current.handle) : [];
    if (!current || current.date !== today || currentEntries.length >= MAX_ENTRIES_PER_LOG) {
      const nextNumber = current ? current.number + 1 : 1;
      current = { number: nextNumber, date: today, name: logFilename(nextNumber, today) };
      currentEntries = [];
    }
    for (const entry of added) {
      if (currentEntries.length >= MAX_ENTRIES_PER_LOG) {
        await writeEntries(logDir, current.name, currentEntries);
        current = { number: current.number + 1, date: today, name: logFilename(current.number + 1, today) };
        currentEntries = [];
      }
      currentEntries.push(entry);
    }
    await writeEntries(logDir, current.name, currentEntries);
    return added;
  };
  const result = writeQueue.then(write, write);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}
