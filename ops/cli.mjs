import { readFile, readdir, lstat, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { production, snapshotStatus, backupPattern, json, safeFailure } from './common.mjs';
import { createDeployer } from './deploy.mjs';
import { sheetsReport } from './sheets-report.mjs';
import { validateBackup } from './backup.mjs';

process.stdout.on('error',()=>{}); process.stderr.on('error',()=>{});
const cfg={...production};
const settings=await json(join(cfg.state,'settings.json'),{});
cfg.keep=Math.max(14,Math.min(365,Number(settings.keepBackups)||14));
cfg.logDays=Math.max(7,Math.min(365,Number(settings.logRetentionDays)||30));
const action=process.argv[2]||'--deploy';
try {
  if(userInfo().username!==cfg.user||process.platform!=='linux') throw new Error('Use this command on Ubuntu as flooapp, not root');
  if(action==='--status') console.log(JSON.stringify(await snapshotStatus(cfg),null,2));
  else if(action==='--logs') {
    const state=await json(join(cfg.state,'deployment.json'));
    if(!/^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(state?.runId||'')) throw new Error('No valid deployment log');
    console.log(await readFile(join(cfg.state,'logs',state.runId+'.jsonl'),'utf8'));
  } else if(action==='--backups') {
    for(const name of (await readdir(cfg.backups)).filter(n=>backupPattern.test(n)).sort()) {
      const info=await lstat(join(cfg.backups,name)); if(info.isFile()) console.log(JSON.stringify({name,bytes:info.size,mode:(info.mode&0o777).toString(8)}));
    }
  } else if(['--sheets24','--sheets-errors'].includes(action)) {
    const report=await sheetsReport(cfg);
    console.log(JSON.stringify(action==='--sheets-errors'?{available:report.available,incomplete:report.incomplete,errors:report.recentErrors}:report,null,2));
  } else if(action==='--verify-backup'&&process.argv[3]) {
    const manifest=await validateBackup(cfg,process.argv[3]);
    console.log(JSON.stringify({valid:true,commit:manifest.commit,createdAt:manifest.createdAt,recoveryFilesVerified:true}));
  } else {
    const lock=await readlink('/proc/self/fd/9').catch(()=>null);
    if(lock!==join(cfg.state,'deploy.lock')) throw new Error('Use the installed Bash bootstrap so flock covers deployment and recovery');
    const deployer=createDeployer(cfg);
    for(const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal,()=>deployer.interrupt());
    if(action==='--deploy') await deployer.deploy();
    else if(action==='--rollback') {if(!await deployer.rollback()) throw new Error('Rollback failed; inspect --status and use frozen recovery with a verified backup');}
    else if(action==='--restore'&&process.argv[3]) await deployer.restore(process.argv[3]);
    else throw new Error('Unknown command');
  }
} catch(error) { console.error(JSON.stringify(safeFailure(error)));process.exitCode=1; }
