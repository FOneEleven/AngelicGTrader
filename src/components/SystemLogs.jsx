import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, ScrollText, ChevronLeft, ChevronRight } from 'lucide-react';
import { readSystemLogFiles } from '../lib/systemLogs';

export default function SystemLogs({ dataFolder }) {
  const [logs, setLogs] = useState([]);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (!dataFolder?.handle) { setLogs([]); setSelectedIndex(-1); return; }
    setLoading(true); setError('');
    try {
      const nextLogs = await readSystemLogFiles(dataFolder.handle);
      setLogs(nextLogs);
      setSelectedIndex(nextLogs.length - 1);
    } catch (e) { setError(e.message || 'Could not read system logs.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [dataFolder]);

  const selectedLog = selectedIndex >= 0 ? logs[selectedIndex] : null;
  const entries = useMemo(() => selectedLog ? [...selectedLog.entries].reverse() : [], [selectedLog]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? entries.filter((entry) => (entry.message || '').toLowerCase().includes(term) || (entry.time || '').toLowerCase().includes(term) || (entry.timestamp || '').toLowerCase().includes(term)) : entries;
  }, [entries, query]);

  const isCurrent = selectedLog?.isCurrent === true;
  const statusLabel = isCurrent ? 'CURRENT LOG' : 'PREVIOUS LOG';

  return <div className="page-shell">
    <div className="page-heading">
      <div><div className="eyebrow">DIAGNOSTICS</div><h1>System Logs</h1><p>Logs rotate at midnight or after 3,000 entries. Older logs remain available for review.</p></div>
      <button className="secondary-btn" onClick={load} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/>{loading ? 'Loading…' : 'Refresh logs'}</button>
    </div>
    {!dataFolder?.handle && <div className="notice"><b>Connect your data folder to view saved logs.</b></div>}
    {error && <div className="notice error-notice">{error}</div>}
    <section className="panel">
      <div className="panel-heading" style={{alignItems:'center',gap:12,flexWrap:'wrap'}}>
        <div>
          <h2>Diagnostic history · {filtered.length}</h2>
          <p>Includes scanner decisions, per-line qualification checks, and detailed Final Interrogation results.</p>
        </div>
        <label style={{display:'flex',alignItems:'center',gap:7}}><Search size={15}/><input value={query} onChange={(e)=>setQuery(e.target.value)} placeholder="Filter log messages…" style={{minWidth:220,padding:'8px 10px',border:'1px solid #303744',borderRadius:7,background:'#111720',color:'inherit'}}/></label>
      </div>
      {selectedLog && <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,flexWrap:'wrap',padding:'10px 14px',margin:'0 0 12px',border:'1px solid #34475c',borderRadius:9,background:'rgba(20,34,49,.55)'}}>
        <div>
          <b style={{fontVariantNumeric:'tabular-nums'}}>Log #{String(selectedLog.number).padStart(4,'0')} · {selectedLog.date}</b>
          <span style={{display:'inline-flex',marginLeft:9,padding:'3px 7px',borderRadius:5,fontSize:9,fontWeight:800,letterSpacing:'.06em',color:isCurrent?'#9be0b6':'#b7c5d7',background:isCurrent?'rgba(47,130,83,.2)':'rgba(103,122,145,.2)'}}>{statusLabel}</span>
          <small style={{display:'block',marginTop:4,color:'#91a0b2'}}>{selectedLog.entries.length.toLocaleString()} / 3,000 entries</small>
        </div>
        <div style={{display:'flex',alignItems:'center',gap:8}}>
          <button className="secondary-btn" onClick={()=>setSelectedIndex((index)=>Math.max(0,index-1))} disabled={loading || selectedIndex<=0}><ChevronLeft size={15}/>Previous log</button>
          <button className="secondary-btn" onClick={()=>setSelectedIndex((index)=>Math.min(logs.length-1,index+1))} disabled={loading || selectedIndex>=logs.length-1}>Next log<ChevronRight size={15}/></button>
        </div>
      </div>}
      {filtered.length ? <div style={{maxHeight:'68vh',overflowY:'auto',padding:'4px 16px 16px',fontFamily:'ui-monospace,SFMono-Regular,monospace',fontSize:11,lineHeight:1.65}}>
        {filtered.map((entry,index)=><div key={entry.id || entry.timestamp+'-'+index} style={{display:'grid',gridTemplateColumns:'155px minmax(0,1fr)',gap:12,padding:'6px 0',borderBottom:'1px solid #252c38'}}>
          <span style={{color:'#8994a5'}}>{entry.timestamp ? new Date(entry.timestamp).toLocaleString() : entry.time}</span>
          <span style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',color:/FAILED|ERROR|REJECT|STOP|NO SELECTION/i.test(entry.message) ? '#e6a09b' : '#cbd2dc'}}>{entry.message}</span>
        </div>)}
      </div> : <div className="empty-state"><div className="empty-icon"><ScrollText size={22}/></div><b>{selectedLog ? 'No matching diagnostic entries' : 'No saved diagnostic logs'}</b><span>{selectedLog ? 'Try a different filter or switch to another log.' : 'Run a weekly selection or ladder analysis to populate this page.'}</span></div>}
    </section>
  </div>;
}
