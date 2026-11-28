const META = 'meta';
const FILE = 'system-logs.txt';
const MAX_LOGS = 5000;

async function readText(root) {
  const dir = await root.getDirectoryHandle(META, { create: true });
  try {
    const file = await dir.getFileHandle(FILE);
    return await (await file.getFile()).text();
  } catch { return ''; }
}

export async function readSystemLogs(root) {
  const text = await readText(root);
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

let writeQueue = Promise.resolve();

export function appendSystemLogs(root, entries) {
  const write = async () => {
    if (!root || !Array.isArray(entries) || !entries.length) return [];
    const dir = await root.getDirectoryHandle(META, { create: true });
    const file = await dir.getFileHandle(FILE, { create: true });
    const existingText = await (await file.getFile()).text().catch(() => '');
    let existing = [];
    try { const parsed = JSON.parse(existingText); if (Array.isArray(parsed)) existing = parsed; } catch {}
    const added = entries.map((entry) => ({
      id: 'log-' + Date.now() + '-' + Math.random().toString(16).slice(2),
      timestamp: new Date().toISOString(),
      time: entry.time || new Date().toLocaleTimeString(),
      message: String(entry.message || ''),
    }));
    const writer = await file.createWritable();
    await writer.write(JSON.stringify([...existing, ...added].slice(-MAX_LOGS), null, 2) + '\\n');
    await writer.close();
    return added;
  };
  const result = writeQueue.then(write, write);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}
