import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, Wallet, RefreshCw, Link2, Unlink, AlertCircle } from 'lucide-react';
import { appendActivity, applyKalshiCashOutFills } from '../lib/dataModel';

const API = 'https://angelicgtrader-dvhgf4dhc6hahqhs.westus3-01.azurewebsites.net/api/KalshiAccount';
const META_FILE = 'kalshi-connection.json';
const AZURE_ENCRYPTION_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAwzojGUp+VnFSok7Tv2fs
d/pOgvRcAnHaYHgro+yLINB8HESEf+SxLAzXQBwmPZQzvv/E8+uQMOkbxyPEoRIL
A/qqE5EXxO/mzOUbja1BGmOr0H6B0FZjAB+yZz64buqxzIrLkZddk1q4SoC9wIa1
UqvH9bIdZYeRde32F8SAZqjKuT0fyPYEQKZiadm5SjfWjGYapM7SPvyzdc8GgMRT
mTiA0fuIJVfrnC5ALM5xcfPDJNjpJ4JkEbm431UkU9bjoNAXrXkuLyPC7zVcFvzq
hvcK3H1VDDvf57BipJa8yXYRZbRGpzRyTXdH+NXXNXzfZpydJ+DuN1/hFj8Zxm4Z
2I5ThGZvaUVc3HJ+iuCIU7p7Rg/SJSKnSJPdbA/ak0sGiN1vVSAU7bs21BG4wVf3
Au8De12KuzchZVnxsRL33iPcUgXxI5wamIvUIo7IuM2Uq43OW4kHZ+ZtTwYa1tZ/
e+M+J4AWuRwGu4zl90T+NnoSP3tBm4mLcDqmoO/77nWvAgMBAAE=
-----END PUBLIC KEY-----`;

function pemBytes(pem) {
  const body = pem.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----|\s/g, '');
  const raw = atob(body);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
function toBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function encryptCredential(publicPem, privateKeyPem) {
  const publicKey = await crypto.subtle.importKey(
    'spki', pemBytes(publicPem), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']
  );
  const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const rawAesKey = await crypto.subtle.exportKey('raw', aesKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new TextEncoder().encode(privateKeyPem.trim()));
  const encryptedKey = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, rawAesKey);
  return {
    encryptedKey: toBase64(new Uint8Array(encryptedKey)),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
}
async function readConnection(root) {
  if (!root) return null;
  try {
    const dir = await root.getDirectoryHandle('meta');
    const file = await dir.getFileHandle(META_FILE);
    return JSON.parse(await (await file.getFile()).text());
  } catch { return null; }
}
async function saveConnection(root, value) {
  const dir = await root.getDirectoryHandle('meta', { create: true });
  const file = await dir.getFileHandle(META_FILE, { create: true });
  const writable = await file.createWritable();
  await writable.write(JSON.stringify(value, null, 2));
  await writable.close();
}
async function removeConnection(root) {
  const dir = await root.getDirectoryHandle('meta');
  await dir.removeEntry(META_FILE).catch(() => {});
}

export default function KalshiConnect({ dataFolderHandle, onAccountChange }) {
  const [saved, setSaved] = useState(null);
  const [keyId, setKeyId] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [nickname, setNickname] = useState('Kalshi Account');
  const [showForm, setShowForm] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [balance, setBalance] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const historySyncRef = useRef(new Map());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      onAccountChange?.(null);
      setSaved(null);
      setBalance(null);
      const connection = await readConnection(dataFolderHandle);
      if (!cancelled) {
        setSaved(connection);
        if (connection?.nickname) setNickname(connection.nickname);
        if (connection?.keyId && connection?.envelope) {
          try {
            await verifyAndLoad(connection);
            try { await importKalshiHistory(connection); }
            catch (historyError) { setError('Account connected; history sync failed: ' + historyError.message); }
          } catch (e) { setError(e.message || 'Saved Kalshi connection could not be verified.'); }
        }
      }
    })();
    return () => { cancelled = true; };
  }, [dataFolderHandle]);

  async function verifyAndLoad(connection) {
    const response = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ keyId: connection.keyId, envelope: connection.envelope }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.connected) {
      const detail = [result.stage, result.detail, result.error].filter(Boolean).join(' — ');
      throw new Error(detail || 'Kalshi account verification failed (HTTP ' + response.status + ').');
    }
    setBalance(result);
    onAccountChange?.({ connected: true, accountName: connection.nickname || 'Kalshi Account', balanceDollars: result.balanceDollars, portfolioValueDollars: result.portfolioValueDollars });
    return result;
  }

  async function connect() {
    setError('');
    setNotice('');
    if (!dataFolderHandle) { setError('Connect your local data folder first.'); return; }
    if (!keyId.trim() || !privateKey.includes('-----BEGIN PRIVATE KEY-----')) {
      setError('Enter the API Key ID and the complete Ed25519 private key PEM.');
      return;
    }
    setBusy(true);
    try {
      const envelope = await encryptCredential(AZURE_ENCRYPTION_PUBLIC_KEY, privateKey);
      const connection = {
        keyId: keyId.trim(),
        envelope,
        nickname: nickname.trim() || 'Kalshi Account',
        environment: 'production',
        connectedAt: new Date().toISOString(),
        encryption: 'RSA-OAEP-SHA256 + AES-256-GCM',
      };
      const result = await verifyAndLoad(connection);
      await saveConnection(dataFolderHandle, connection);
      setSaved(connection);
      try { await importKalshiHistory(connection); }
      catch (historyError) { setError('Account connected; trade history import failed: ' + historyError.message); }
      setPrivateKey('');
      setKeyId('');
      setShowForm(false);
      setShowGuide(false);
      setNotice('Kalshi account connected.');
      setBalance(result);
    } catch (e) {
      setError(e.message || 'Could not connect to Kalshi.');
    } finally { setBusy(false); }
  }

  async function importKalshiHistory(connection) {
    const accountId = connection.keyId;
    if (historySyncRef.current.has(accountId)) return historySyncRef.current.get(accountId);
    const task = (async () => {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ action: 'history', keyId: connection.keyId, envelope: connection.envelope }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(result.fills)) throw new Error(result.error || 'Kalshi history import failed.');
      const meta = await dataFolderHandle.getDirectoryHandle('meta', { create: true });
      const file = await meta.getFileHandle('kalshi-history.json', { create: true });
      let store = { accounts: {} };
      try { store = JSON.parse(await (await file.getFile()).text()); } catch {}
      const previous = store.accounts?.[accountId] || { nickname: connection.nickname, importedFillIds: [], fills: [] };
      const seen = new Set(previous.importedFillIds || []);
      const fresh = result.fills.filter((fill) => {
        const id = String(fill.fill_id || fill.trade_id || fill.id || '');
        return id && !seen.has(id);
      });
      for (const fill of fresh) {
        const id = String(fill.fill_id || fill.trade_id || fill.id);
        seen.add(id);
        previous.fills.push(fill);
        const rawTime = fill.created_time || fill.created_at || fill.ts || fill.created_ts;
        let timestamp = new Date().toISOString();
        if (rawTime != null) {
          const parsed = typeof rawTime === 'number' ? new Date(rawTime * 1000) : new Date(rawTime);
          if (!Number.isNaN(parsed.getTime())) timestamp = parsed.toISOString();
        }
        const quantity = fill.count_fp ?? fill.count ?? fill.quantity ?? '?';
        const side = [fill.action, fill.side].filter(Boolean).join(' ');
        const price = fill.yes_price_dollars ?? fill.no_price_dollars ?? fill.yes_price ?? fill.no_price;
        const description = (connection.nickname || 'Kalshi') + ' · ' + (fill.ticker || 'Market') + ' · ' + side + ' ' + quantity + (price != null ? ' @ ' + price : '');
        await appendActivity(dataFolderHandle, 'KALSHI_FILL', description, { timestamp });
      }
      previous.nickname = connection.nickname || 'Kalshi Account';
      previous.importedFillIds = Array.from(seen);
      previous.lastSyncedAt = new Date().toISOString();
      previous.apiResponses = result.apiResponses || [];
      previous.historyTruncated = !!result.truncated;
      store.accounts = { ...(store.accounts || {}), [accountId]: previous };
      const writer = await file.createWritable();
      await writer.write(JSON.stringify(store, null, 2));
      await writer.close();
      const cashOutSync = await applyKalshiCashOutFills(dataFolderHandle, result.fills);
      const cashOutMessage = cashOutSync.applied
        ? ` Applied ${cashOutSync.applied} early cash-out fill(s); piece P/L ${cashOutSync.pnl >= 0 ? '+' : ''}$${cashOutSync.pnl.toFixed(2)}.`
        : '';
      setNotice('Kalshi account connected. Imported ' + fresh.length + ' new fills.' + cashOutMessage + (result.truncated ? ' Pagination cap reached; additional older records need a separate backfill.' : ''));
      return fresh.length;
    })();
    historySyncRef.current.set(accountId, task);
    try { return await task; }
    finally { historySyncRef.current.delete(accountId); }
  }
  async function refresh() {
    if (!saved) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await verifyAndLoad(saved);
      await importKalshiHistory(saved);
    } catch (e) { setError(e.message || 'Could not refresh Kalshi balance.'); }
    finally { setBusy(false); }
  }

  async function disconnect() {
    if (!dataFolderHandle) return;
    await removeConnection(dataFolderHandle);
    setSaved(null); setBalance(null); setError(''); onAccountChange?.(null); setNotice('Local Kalshi connection removed. You can also revoke the API key in Kalshi settings.');
  }

  return <section className="kalshi-connect">
    <div className="kalshi-connect-head">
      <div className="kalshi-connect-title"><span className="kalshi-connect-icon"><Wallet size={19}/></span><div><h2>Kalshi account</h2><p>{saved ? 'Connected account' : 'Connect your Kalshi account'}</p></div></div>
      {saved ? <span className="kalshi-connected"><i/> Connected</span> : <span className="kalshi-disconnected">Not connected</span>}
    </div>
    {saved && balance ? <div className="kalshi-account-summary">
      <div><small>ACCOUNT</small><b>{saved.nickname || 'Kalshi Account'}</b><span>{balance.environment === 'demo' ? 'Demo account' : 'Production account'}</span></div>
      <div className="kalshi-balance"><small>AVAILABLE BALANCE</small><strong>${Number(balance.balanceDollars || 0).toFixed(2)}</strong><span>Portfolio value: ${Number(balance.portfolioValueDollars || 0).toFixed(2)}</span></div>
      <button className="secondary-btn" onClick={refresh} disabled={busy}><RefreshCw size={14}/> Refresh</button>
      <button className="secondary-btn" onClick={() => { setShowForm(true); setShowGuide(false); }}>Replace credentials</button>
      <button className="text-btn" onClick={disconnect}><Unlink size={14}/> Disconnect</button>
    </div> : saved ? <div className="kalshi-saved-row"><ShieldCheck size={17}/> Account connection saved. Refresh to verify the account and load its balance.<button className="secondary-btn" onClick={refresh} disabled={busy}>{busy ? 'Checking…' : 'Load balance'}</button><button className="secondary-btn" onClick={() => { setShowForm(true); setShowGuide(false); }}>Replace credentials</button></div> : <div className="kalshi-connect-actions">
      <button className="primary-btn" onClick={() => { setShowForm((v) => !v); setShowGuide(true); }} disabled={!dataFolderHandle}><Link2 size={15}/> Connect Kalshi</button>
      {!dataFolderHandle && <span>Connect the data folder first to save encrypted credentials locally.</span>}
      <button className="text-btn" onClick={() => setShowGuide((v) => !v)}>API key setup tutorial</button>
    </div>}
    {showGuide && <div className="kalshi-guide">
      <b>Creating the Kalshi API key</b>
      <ol>
        <li>Open <a href="https://kalshi.com/account/profile" target="_blank" rel="noreferrer">Kalshi account settings</a> and scroll to API Keys.</li>
        <li>Select <b>Create key</b>. Name it <b>AngelicGTrader</b>.</li>
        <li>Choose <b>Ed25519</b>. This is the key type this integration expects and the recommended signing algorithm.</li>
        <li>Use permissions that include account reads (balance) and, to submit live orders from the Play Box, <b>trade write</b>.</li>
        <li>Save the Key ID and download the private key PEM. Kalshi only displays the private key once.</li>
      </ol>
    </div>}
    {showForm && <div className="kalshi-form">
      <label>Account label<input value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="Kalshi Account"/></label>
      <label>API Key ID<input value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="Paste the Kalshi API Key ID"/></label>
      <label>Ed25519 private key<textarea value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} rows={5} placeholder="-----BEGIN PRIVATE KEY-----&#10;…&#10;-----END PRIVATE KEY-----" spellCheck="false"/></label>
      <div className="kalshi-form-actions"><button className="primary-btn" onClick={connect} disabled={busy}>{busy ? 'Verifying…' : 'Verify and save connection'}</button><button className="secondary-btn" onClick={() => { setShowForm(false); setPrivateKey(''); }}>Cancel</button></div>
    </div>}
    {error && <div className="kalshi-error"><AlertCircle size={15}/>{error}</div>}
    {notice && <div className="kalshi-notice"><ShieldCheck size={15}/>{notice}</div>}

  </section>;
}
 + cashOutSync.pnl.toFixed(2) + '.' : '') +
        (result.truncated ? ' Pagination cap reached; additional older records need a separate backfill.' : ''));
      return fresh.length;
    })();
    historySyncRef.current.set(accountId, task);
    try { return await task; }
    finally { historySyncRef.current.delete(accountId); }
  }
  async function refresh() {
    if (!saved) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await verifyAndLoad(saved);
      await importKalshiHistory(saved);
    } catch (e) { setError(e.message || 'Could not refresh Kalshi balance.'); }
    finally { setBusy(false); }
  }

  async function disconnect() {
    if (!dataFolderHandle) return;
    await removeConnection(dataFolderHandle);
    setSaved(null); setBalance(null); setError(''); onAccountChange?.(null); setNotice('Local Kalshi connection removed. You can also revoke the API key in Kalshi settings.');
  }

  return <section className="kalshi-connect">
    <div className="kalshi-connect-head">
      <div className="kalshi-connect-title"><span className="kalshi-connect-icon"><Wallet size={19}/></span><div><h2>Kalshi account</h2><p>{saved ? 'Connected account' : 'Connect your Kalshi account'}</p></div></div>
      {saved ? <span className="kalshi-connected"><i/> Connected</span> : <span className="kalshi-disconnected">Not connected</span>}
    </div>
    {saved && balance ? <div className="kalshi-account-summary">
      <div><small>ACCOUNT</small><b>{saved.nickname || 'Kalshi Account'}</b><span>{balance.environment === 'demo' ? 'Demo account' : 'Production account'}</span></div>
      <div className="kalshi-balance"><small>AVAILABLE BALANCE</small><strong>${Number(balance.balanceDollars || 0).toFixed(2)}</strong><span>Portfolio value: ${Number(balance.portfolioValueDollars || 0).toFixed(2)}</span></div>
      <button className="secondary-btn" onClick={refresh} disabled={busy}><RefreshCw size={14}/> Refresh</button>
      <button className="secondary-btn" onClick={() => { setShowForm(true); setShowGuide(false); }}>Replace credentials</button>
      <button className="text-btn" onClick={disconnect}><Unlink size={14}/> Disconnect</button>
    </div> : saved ? <div className="kalshi-saved-row"><ShieldCheck size={17}/> Account connection saved. Refresh to verify the account and load its balance.<button className="secondary-btn" onClick={refresh} disabled={busy}>{busy ? 'Checking…' : 'Load balance'}</button><button className="secondary-btn" onClick={() => { setShowForm(true); setShowGuide(false); }}>Replace credentials</button></div> : <div className="kalshi-connect-actions">
      <button className="primary-btn" onClick={() => { setShowForm((v) => !v); setShowGuide(true); }} disabled={!dataFolderHandle}><Link2 size={15}/> Connect Kalshi</button>
      {!dataFolderHandle && <span>Connect the data folder first to save encrypted credentials locally.</span>}
      <button className="text-btn" onClick={() => setShowGuide((v) => !v)}>API key setup tutorial</button>
    </div>}
    {showGuide && <div className="kalshi-guide">
      <b>Creating the Kalshi API key</b>
      <ol>
        <li>Open <a href="https://kalshi.com/account/profile" target="_blank" rel="noreferrer">Kalshi account settings</a> and scroll to API Keys.</li>
        <li>Select <b>Create key</b>. Name it <b>AngelicGTrader</b>.</li>
        <li>Choose <b>Ed25519</b>. This is the key type this integration expects and the recommended signing algorithm.</li>
        <li>Use permissions that include account reads (balance) and, to submit live orders from the Play Box, <b>trade write</b>.</li>
        <li>Save the Key ID and download the private key PEM. Kalshi only displays the private key once.</li>
      </ol>
    </div>}
    {showForm && <div className="kalshi-form">
      <label>Account label<input value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="Kalshi Account"/></label>
      <label>API Key ID<input value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="Paste the Kalshi API Key ID"/></label>
      <label>Ed25519 private key<textarea value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} rows={5} placeholder="-----BEGIN PRIVATE KEY-----&#10;…&#10;-----END PRIVATE KEY-----" spellCheck="false"/></label>
      <div className="kalshi-form-actions"><button className="primary-btn" onClick={connect} disabled={busy}>{busy ? 'Verifying…' : 'Verify and save connection'}</button><button className="secondary-btn" onClick={() => { setShowForm(false); setPrivateKey(''); }}>Cancel</button></div>
    </div>}
    {error && <div className="kalshi-error"><AlertCircle size={15}/>{error}</div>}
    {notice && <div className="kalshi-notice"><ShieldCheck size={15}/>{notice}</div>}

  </section>;
}
