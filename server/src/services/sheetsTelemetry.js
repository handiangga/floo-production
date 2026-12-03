import { mkdir, appendFile, readdir, rm, stat, writeFile, lstat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';

const eventNames=new Set(['sheets_read','sheets_cache_hit','sheets_cache_miss','sheets_error','sheets_retry',
  'sheets_rate_limited','sheets_sync','sheets_deduplicated','sheets_stale_fallback','sheets_http_request','sheets_http_result']);
const statuses=new Set(['success','failed','stale']);
export function createSheetsLogger({directory,now=Date.now,consoleLog=event=>console.info(JSON.stringify(event)),maxBytes=50*1024*1024,retentionDays=7}) {
  let queue=Promise.resolve(),pending=0,lastCleanup=0,warned=false,overflowMarked=false,truncatedDay;
  function log(input) {
    if(!eventNames.has(input.event)) return;
    const record={at:new Date(now()).toISOString(),event:input.event};
    if(['Shopee','TikTok','WhatsApp'].includes(input.channel)) record.channel=input.channel;
    if(/^\d{4}-\d{2}$/.test(input.period||'')) record.period=input.period;
    if(Array.isArray(input.periods)) record.periods=input.periods.filter(p=>/^\d{4}-\d{2}$/.test(p));
    if(statuses.has(input.status)) record.status=input.status;
    if(['metadata.get','values.batchGet','formats.get','test'].includes(input.operation)) record.operation=input.operation;
    if(['invalid_grant','unauthorized','forbidden','quota','timeout','network','upstream','unavailable'].includes(input.kind)) record.kind=input.kind;
    for(const key of ['durationMs','countLastMinute','count','attempt','retry','waitMs','httpStatus']) if(Number.isFinite(input[key])) record[key]=input[key];
    if(Number.isFinite(Date.parse(input.lastSuccessAt))) record.lastSuccessAt=new Date(input.lastSuccessAt).toISOString();
    consoleLog(record);
    const markIncomplete=async()=>writeFile(join(directory,'metrics-status.json'),JSON.stringify({at:record.at,incomplete:true}),{mode:0o600});
    if(pending>=1000) {
      if(!overflowMarked) { overflowMarked=true; queue=queue.then(markIncomplete).catch(()=>{}).finally(()=>{overflowMarked=false;}); }
      return;
    }
    pending++;
    queue=queue.then(async()=>{
      await mkdir(directory,{recursive:true,mode:0o700});
      if((await lstat(directory)).isSymbolicLink()) throw new Error('Metrics directory cannot be symlinked');
      if(now()-lastCleanup>3600000) {
        const cutoff=now()-Math.max(2,retentionDays)*86400000;
        for(const file of await readdir(directory)) if(/^sheets-metrics-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) {
          const date=Date.parse(file.slice(15,25)+'T00:00:00Z');
          if(date+86400000<cutoff) await rm(join(directory,file));
        }
        lastCleanup=now();
      }
      const file=join(directory,'sheets-metrics-'+record.at.slice(0,10)+'.jsonl');
      const size=await stat(file).then(s=>s.size).catch(()=>0);
      if(size>=maxBytes) { if(truncatedDay!==record.at.slice(0,10)){await markIncomplete();truncatedDay=record.at.slice(0,10);} return; }
      await appendFile(file,JSON.stringify(record)+'\n',{mode:0o600});
    }).catch(()=>{if(!warned){consoleLog({at:record.at,event:'sheets_metrics_unavailable'});warned=true;}}).finally(()=>{pending--;});
  }
  return {log,flush:()=>queue};
}
const defaultRoot=resolve(dirname(fileURLToPath(import.meta.url)),'../../.runtime/sheets');
const writer=createSheetsLogger({directory:join(env.sheetsCacheDir||defaultRoot,'observability')});
export const sheetsLog=writer.log;
