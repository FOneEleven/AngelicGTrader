import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, ScrollText } from 'lucide-react';
import { readSystemLogs } from '../lib/systemLogs';

export default function SystemLogs({ dataFolder }) {
  const [entries, setEntries] = useState([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (!dataFolder?.handle) { setEntries([]); return; }
    setLoading(true); setError('');
    try { setEntries((await readSystemLogs(dataFolder.handle)).reverse()); }
    catch (e) { setError(e.message || 'Could not read system logs.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [dataFolder]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? entries.filter((entry) => (entry.message || '').toLowerCase().includes(term) || (entry.time || '').toLowerCase().includes(term)) : entries;
  }, [entries, query]);

  return <div className="page-shell">
    <div className="page-heading">
      <div><div className="eyebrow">DIAGNOSTICS</div><h1>System Logs</h1><p>Persistent scanner, batch-analysis, selection, and resolution diagnostics saved in the connected data folder.</p></div>
      <button className="secondary-btn" onClick={load} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/>{loading ? 'Loading…' : 'Refresh logs'}</button>
    </div>
    {!dataFolder?.handle && <div className="notice"><b>Connect your data folder to view saved logs.</b></div>}
    {error && <div className="notice error-notice">{error}</div>}
    <section className="panel">
      <div className="panel-heading">
        <div><h2>Diagnostic history · {filtered.length}</h2><p>Includes the per-line reasons a selection passed or failed its strategy filters.</p></div>
        <label style={{display:'flex',alignItems:'center',gap:7}}><Search size={15}/><input value={query} onChange={(e)=>setQuery(e.target.value)} placeholder="Filter log messages…" style={{minWidth:220,padding:'8px 10px',border:'1px solid #303744',borderRadius:7,background:'#111720',color:'inherit'}}/></label>
      </div>
      {filtered.length ? <div style={{maxHeight:'68vh',overflowY:'auto',padding:'4px 16px 16px',fontFamily:'ui-monospace,SFMono-Regular,monospace',fontSize:11,lineHeight:1.65}}>
        {filtered.map((entry,index)=><div key={entry.id || entry.timestamp+'-'+index} style={{display:'grid',gridTemplateColumns:'155px minmax(0,1fr)',gap:12,padding:'6px 0',borderBottom:'1px solid #252c38'}}>
          <span style={{color:'#8994a5'}}>{entry.timestamp ? new Date(entry.timestamp).toLocaleString() : entry.time}</span>
          <span style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',color:/FAILED|ERROR|REJECT|STOP|NO SELECTION/i.test(entry.message) ? '#e6a09b' : '#cbd2dc'}}>{entry.message}</span>
        </div>)}
      </div> : <div className="empty-state"><div className="empty-icon"><ScrollText size={22}/></div><b>No saved diagnostic logs</b><span>Run a weekly selection or ladder analysis to populate this page.</span></div>}
    </section>
  </div>;
}
