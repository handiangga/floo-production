import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSheetsLogger } from '../src/services/sheetsTelemetry.js';
import { sheetsReport } from '../../ops/sheets-report.mjs';
import { sheetsClientForAuth } from '../src/services/googleSheets.js';

test('24-hour metrics are read-only, redact credentials/customer fields and distinguish actual reads from admissions',async t=>{
  const root=await mkdtemp(join(tmpdir(),'floo-metrics-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const cache=join(root,'cache'),directory=join(cache,'observability'),records=[];
  const now=Date.parse('2026-12-03T12:00:00Z');
  const logger=createSheetsLogger({directory,now:()=>now,consoleLog:event=>records.push(event)});
  logger.log({event:'sheets_read',countLastMinute:3,token:'sensitive-fixture',customer:'private-customer'});
  logger.log({event:'sheets_http_request',operation:'values.batchGet'});
  logger.log({event:'sheets_http_result',httpStatus:429});
  logger.log({event:'sheets_error',kind:'invalid_grant',message:'sensitive-fixture'});
  logger.log({event:'sheets_deduplicated'});logger.log({event:'sheets_stale_fallback',channel:'TikTok',period:'2026-12'});
  logger.log({event:'sheets_sync',channel:'Shopee',status:'success',durationMs:1000,lastSuccessAt:new Date(now).toISOString()});
  await logger.flush();
  await mkdir(join(root,'server'));await writeFile(join(root,'server/.env'),'SHEETS_CACHE_DIR='+cache+'\n');
  const before=await readdir(directory);const report=await sheetsReport({app:root},{now});
  assert.equal(report.actualReadRequests,1);assert.equal(report.admittedAttempts,1);assert.equal(report.maxAdmittedRollingMinute,3);
  assert.equal(report.http429,1);assert.equal(report.invalidGrant,1);assert.equal(report.inProcessDeduplicated,1);assert.equal(report.staleFallbacks,1);
  assert.equal(report.syncSuccess,1);assert.equal(report.incomplete,false);assert.deepEqual(await readdir(directory),before);
  assert.ok(!JSON.stringify(records).includes('sensitive-fixture')&&!JSON.stringify(records).includes('private-customer'));
});
test('metrics cap reports incomplete coverage instead of pretending no errors occurred',async t=>{
  const root=await mkdtemp(join(tmpdir(),'floo-metrics-cap-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const cache=join(root,'cache'),directory=join(cache,'observability');
  const logger=createSheetsLogger({directory,maxBytes:0,consoleLog:()=>{}});
  logger.log({event:'sheets_read',countLastMinute:1});await logger.flush();
  await mkdir(join(root,'server'));await writeFile(join(root,'server/.env'),'SHEETS_CACHE_DIR='+cache);
  const report=await sheetsReport({app:root});assert.equal(report.incomplete,true);assert.equal(report.available,false);
});
test('HTTP counters begin only after authorization headers are available and never count token refresh as a Sheets read',async()=>{
  const records=[];
  const failed=sheetsClientForAuth({getRequestHeaders:async()=>{throw new Error('invalid_grant');}},{log:e=>records.push(e)});
  await assert.rejects(failed.spreadsheets.get({spreadsheetId:'fixture'}));assert.equal(records.length,0);
  const success=sheetsClientForAuth({getRequestHeaders:async()=>({Authorization:'Bearer test-only'}),transporter:{request:async()=>({status:200,data:{}})}},{log:e=>records.push(e)});
  await success.spreadsheets.get({spreadsheetId:'fixture'});assert.equal(records.filter(x=>x.event==='sheets_http_request').length,1);
});
