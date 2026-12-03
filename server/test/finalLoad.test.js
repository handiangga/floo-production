import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSheetsSync } from '../src/services/sheetsSync.js';
import { mockSheets, apiError } from '../test-support/mockSheets.js';

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'floo-load-'));t.after(()=>rm(root,{recursive:true,force:true}));
  let clock=Date.now(),calls=0,failure=()=>null;const events=[];
  const client=mockSheets({onRead:()=>calls++,failure:params=>failure(params)});
  const sync=createSheetsSync({root,sheetIds:{Shopee:'Shopee',TikTok:'TikTok',WhatsApp:'WhatsApp'},credentialIdentity:'simulation-only',
    clientFactory:()=>client,now:()=>clock,log:event=>events.push(event),gatewayOptions:{sleep:async()=>{},random:()=>.25}});
  return {sync,events,calls:()=>calls,advance:ms=>{clock+=ms;},fail:fn=>{failure=fn;}};
}
for(const users of [5,10,20,30,50])test(`mock load ${users} concurrent users: no Google read storm`,async t=>{
  const f=await fixture(t);
  const data=await Promise.all(Array.from({length:users},()=>f.sync.get('2026-12',{includeBacklog:true})));
  assert.equal(f.calls(),9);assert.ok(data.every(x=>x.items.length===6));
  await Promise.all(Array.from({length:users},()=>f.sync.get('2026-12',{includeBacklog:true})));
  assert.equal(f.calls(),9);
  assert.ok(f.events.some(event=>event.event==='sheets_deduplicated'));
  t.diagnostic(JSON.stringify({simulation:true,users,coldReadAttempts:9,warmReadAttempts:0}));
});
test('mock 50 users switch periods and request manual refresh concurrently',async t=>{
  const f=await fixture(t);
  await Promise.all(Array.from({length:50},(_,i)=>f.sync.get(i%2?'2026-11':'2026-12',{includeBacklog:true})));
  const before=f.calls();assert.ok(before<=15);
  f.advance(2000);
  const refresh=await Promise.all(Array.from({length:50},()=>f.sync.refresh('2026-12',{includeBacklog:true})));
  assert.equal(refresh.filter(x=>x.refresh.accepted).length,1);
  assert.ok(f.calls()-before<=6);
  assert.ok(f.events.filter(x=>x.event==='sheets_read').every(x=>x.countLastMinute<=30));
  t.diagnostic(JSON.stringify({simulation:true,users:50,periodSwitchAttempts:before,manualRefreshAttempts:f.calls()-before}));
});
for(const [label,error] of [['429',apiError(429)],['timeout',{code:'ETIMEDOUT'}],['unavailable',apiError(503)],['OAuth',apiError(400,'invalid_grant')]]) {
  test(`mock ${label} failure under 50 users keeps data and bounds retries`,async t=>{
    const f=await fixture(t);const first=await f.sync.get('2026-12',{includeBacklog:true});
    f.advance(60001);f.fail(()=>error);const before=f.calls();
    const results=await Promise.all(Array.from({length:50},()=>f.sync.get('2026-12',{includeBacklog:true})));
    assert.ok(f.calls()-before<=9);assert.ok(f.events.filter(x=>x.event==='sheets_retry').length<=6);
    for(const result of results)assert.deepEqual(JSON.parse(JSON.stringify(result.items)),JSON.parse(JSON.stringify(first.items)));
    const after=f.calls();await f.sync.get('2026-12',{includeBacklog:true});assert.equal(f.calls(),after);
    if(label==='OAuth')assert.equal(f.events.filter(x=>x.event==='sheets_retry').length,0);
    assert.ok(f.events.some(x=>x.event==='sheets_stale_fallback'));
    t.diagnostic(JSON.stringify({simulation:true,scenario:label,concurrentUsers:50,failedReadAttempts:after-before}));
  });
}
