import { readdir, readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';

export function envValue(content,key) {
  const line=content.split(/\r?\n/).find(line=>new RegExp('^\\s*(?:export\\s+)?'+key+'\\s*=').test(line));
  if(!line) return null;
  const value=line.slice(line.indexOf('=')+1).trim();
  if(value.startsWith('"')) { try{return JSON.parse(value);}catch{return value.slice(1,-1);} }
  if(value.startsWith("'")) return value.slice(1,-1);
  return value.split(/\s+#/)[0];
}
export async function sheetsReport(cfg,{now=Date.now(),hours=24}={}) {
  const environment=await readFile(join(cfg.app,'server/.env'),'utf8');
  const configured=envValue(environment,'SHEETS_CACHE_DIR');
  if(configured&&!isAbsolute(configured)) throw new Error('Metrics cache directory must be absolute');
  const directory=join(configured||join(cfg.app,'server/.runtime/sheets'),'observability');
  let names;
  try { names=await readdir(directory); } catch(e) {if(e.code==='ENOENT') return {available:false,note:'No metrics collected by this version; this is not evidence of zero errors.'};throw e;}
  const events=[],cutoff=now-Math.min(168,Math.max(1,hours))*3600000;
  let malformed=0;
  for(const name of names.filter(n=>/^sheets-metrics-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))) {
    for(const line of (await readFile(join(directory,name),'utf8')).split('\n').filter(Boolean)) {
      try { const event=JSON.parse(line); if(Date.parse(event.at)>=cutoff&&Date.parse(event.at)<=now) events.push(event); } catch { malformed++; }
    }
  }
  const count=event=>events.filter(x=>x.event===event).length;
  const actual=events.filter(x=>x.event==='sheets_http_request');
  const results=events.filter(x=>x.event==='sheets_http_result');
  const sync=events.filter(x=>x.event==='sheets_sync');
  const durations=sync.map(x=>x.durationMs).filter(Number.isFinite).sort((a,b)=>a-b);
  const successful={};
  for(const event of sync.filter(x=>x.status==='success'&&x.channel)) {
    if(!successful[event.channel]||event.lastSuccessAt>successful[event.channel]) successful[event.channel]=event.lastSuccessAt;
  }
  const status=await readFile(join(directory,'metrics-status.json'),'utf8').then(JSON.parse).catch(()=>null);
  return { available:events.length>0,from:new Date(cutoff).toISOString(),to:new Date(now).toISOString(),
    incomplete:malformed>0||Date.parse(status?.at)>=cutoff,
    actualReadRequests:actual.length,actualReadsLastMinute:actual.filter(x=>Date.parse(x.at)>now-60000).length,
    admittedAttempts:count('sheets_read'),maxAdmittedRollingMinute:Math.max(0,...events.filter(x=>x.event==='sheets_read').map(x=>x.countLastMinute||0)),
    cacheHits:count('sheets_cache_hit'),cacheMisses:count('sheets_cache_miss'),inProcessDeduplicated:count('sheets_deduplicated'),
    retries:count('sheets_retry'),limiterActivations:count('sheets_rate_limited'),
    http429:results.filter(x=>x.httpStatus===429).length,http401:results.filter(x=>x.httpStatus===401).length,
    http403:results.filter(x=>x.httpStatus===403).length,http5xx:results.filter(x=>x.httpStatus>=500).length,
    invalidGrant:events.filter(x=>x.event==='sheets_error'&&x.kind==='invalid_grant').length,
    syncSuccess:sync.filter(x=>x.status==='success').length,syncFailure:sync.filter(x=>x.status==='failed').length,
    staleFallbacks:count('sheets_stale_fallback'),lastSuccessfulSync:successful,
    durationMs:{min:durations[0]??null,max:durations.at(-1)??null,p95:durations[Math.max(0,Math.ceil(durations.length*.95)-1)]??null},
    recentErrors:events.filter(x=>x.event==='sheets_error'||x.event==='sheets_http_result'&&x.httpStatus>=400)
      .slice(-20).map(({at,kind,httpStatus,channel,period})=>({at,kind,httpStatus,channel,period}))
  };
}
