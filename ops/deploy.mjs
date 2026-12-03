import { mkdir, readFile, writeFile, rename, symlink, realpath, lstat, chmod, readdir, rm, statfs, readlink, cp } from 'node:fs/promises';
import { join, resolve, dirname, isAbsolute } from 'node:path';
import { userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';
import { atomic, json, exists, privateDir, execute, id, stamp, production, inside, releasePattern,
  treeSize, validateBuild, validateHardening, publicBuild, removeManagedRelease, sleep, deploymentState, successfulState, safeFailure, digest, fileDigest } from './common.mjs';
import { createBackup, restoreApplication, cleanupBackups, validateApplication } from './backup.mjs';
import { envValue } from './sheets-report.mjs';

export async function switchRelease(cfg,path) {
  if(dirname(resolve(path))!==resolve(cfg.releases)||!releasePattern.test(path.split('/').pop())||(await lstat(path)).isSymbolicLink()) throw new Error('Invalid activation path');
  const next=cfg.app+'.next-'+randomUUID();
  try { await symlink(path,next); await rename(next,cfg.app); } finally { await rm(next,{force:true}); }
}
export async function currentRelease(cfg) { return await exists(cfg.app) ? realpath(cfg.app) : null; }
export async function wireOperational(cfg,path,operational) {
  for(const [name,target] of Object.entries(operational)) {
    if(!['.env','.runtime/sheets'].includes(name)||!isAbsolute(target)||!await exists(target)) throw new Error('Invalid operational pin');
    const link=join(path,'server',name);
    await mkdir(dirname(link),{recursive:true,mode:0o700});
    if(await exists(link)) {
      if(!(await lstat(link)).isSymbolicLink() || await realpath(link)!==await realpath(target)) throw new Error('Refusing to overwrite operational path: '+name);
    } else await symlink(target,link);
  }
}
async function pinOperational(cfg,path) {
  await privateDir(cfg.shared);
  const pins={};
  for(const name of ['.env','.runtime/sheets']) {
    const source=join(path,'server',name);
    await mkdir(dirname(source),{recursive:true,mode:0o700});
    if(await exists(source) && (await lstat(source)).isSymbolicLink()) {
      pins[name]=await realpath(source);
      if(inside(path,pins[name])) throw new Error('Operational symlink must point outside release');
      continue;
    }
    const target=join(cfg.shared,name==='.env'?'environment.env':'runtime/sheets');
    await privateDir(dirname(target));
    const planFile=join(cfg.state,'pin-'+(name==='.env'?'environment':'runtime')+'.json');
    const plan=await json(planFile);
    if(await exists(target)) {
      if(await exists(source)||plan?.target!==target||plan?.source!==source) throw new Error('Existing shared operational path needs manual reconciliation: '+name);
      await symlink(target,source); pins[name]=target; continue;
    }
    await atomic(planFile,{source,target});
    if(await exists(source)) await rename(source,target);
    else if(name==='.runtime/sheets') await privateDir(target);
    else throw new Error('Production environment file is required');
    if(name==='.env') await chmod(target,0o600);
    await symlink(target,source); pins[name]=target;
  }
  await atomic(join(cfg.state,'operational.json'),pins);
  return pins;
}

export async function health(cfg,app,run=execute,{attempts=6,wait=sleep,fetcher=fetch}={}) {
  const assets=await validateBuild(app); await validateHardening(app);
  const deadline=Date.now()+60000;
  const shell=(command,args)=>run(command,args,{timeout:5000});
  let initialRestarts;
  for(let attempt=0;attempt<attempts;attempt++) {
    try {
      if(Date.now()>=deadline) throw new Error('Health deadline exceeded');
      await shell('systemctl',['is-active','--quiet',cfg.service]);
      const restarts=(await shell('systemctl',['show',cfg.service,'--property=NRestarts','--value'])).trim();
      if(initialRestarts===undefined) initialRestarts=restarts;
      if(restarts!==initialRestarts) throw new Error('Service restart loop');
      const listeners=(await shell('ss',['-H','-ltnp','sport = :'+cfg.port])).trim().split('\n').filter(Boolean);
      if(!listeners.length||listeners.some(line=>line.trim().split(/\s+/)[3]!=='127.0.0.1:'+cfg.port)) throw new Error('Unexpected backend bind address');
      for(const listener of listeners) {
        const pids=[...listener.matchAll(/pid=(\d+)/g)].map(match=>match[1]);
        if(!pids.length) throw new Error('Backend process owner could not be verified');
        for(const pid of pids) {
          const cwd=(await shell('readlink',['-f','/proc/'+pid+'/cwd'])).trim();
          if(![app,join(app,'server')].includes(cwd)) throw new Error('Backend still runs from a different release');
        }
      }
      const request=async(url,status)=>{
        const response=await fetcher(url,{signal:AbortSignal.timeout(Math.max(1,Math.min(5000,deadline-Date.now()))),redirect:'error'});
        if(response.status!==status) throw new Error('Unexpected health HTTP status');
        return response;
      };
      const api=await request('http://127.0.0.1:'+cfg.port+'/health',200);
      if((await api.json()).ok!==true) throw new Error('Invalid API health response');
      await request('http://127.0.0.1:'+cfg.port+'/api/orders',401);
      await request(cfg.website+'/api/orders',401);
      const page=await request(cfg.website+'/',200),html=await page.text();
      for(const asset of assets) {
        if(!html.includes(asset)) throw new Error('Website is serving a different build');
        const response=await request(cfg.website+asset,200);
        if(digest(Buffer.from(await response.arrayBuffer()))!==await fileDigest(join(app,'client/dist',asset))) throw new Error('Public asset content does not match the release');
      }
      for(const name of ['privacy.html','terms.html']) if(await exists(join(app,'client/dist',name))) {
        const response=await request(cfg.website+'/'+name,200);
        if(await response.text()!==await readFile(join(app,'client/dist',name),'utf8')) throw new Error('Public legal page does not match the release');
      }
      const mainStatus=(await shell('systemctl',['show',cfg.service,'--property=ExecMainStatus','--value'])).trim();
      if(mainStatus!=='0') throw new Error('Backend reported a fatal exit');
      // A second stable active check catches immediate restart loops without reading Sheets.
      await wait(250);
      await shell('systemctl',['is-active','--quiet',cfg.service]);
      if((await shell('systemctl',['show',cfg.service,'--property=NRestarts','--value'])).trim()!==initialRestarts) throw new Error('Service restarted during health check');
      return {service:true,api:true,unauthenticatedOrders:401,loopback:true,website:true,assets:true,restartLoop:false,
        sheetsIntegration:'not-tested-by-health-check'};
    } catch {
      if(attempt===attempts-1||Date.now()>=deadline) throw new Error('Health check failed; inspect service status and deployment log');
      await wait(Math.min(5000,1000*(attempt+1)));
    }
  }
}

export function createDeployer(cfg=production,dependencies={}) {
  const run=dependencies.run||execute;
  const checkHealth=dependencies.health||((path)=>health(cfg,path,run));
  const now=dependencies.now||(()=>new Date());
  const identity=dependencies.user||(()=>userInfo().username);
  const free=dependencies.free|| (async path=>{const s=await statfs(path);return s.bavail*s.bsize;});
  const output=dependencies.output||console.log;
  let state,interrupted=false;
  const stateFile=join(cfg.state,'deployment.json');
  async function save(patch={}) {
    state={...state,...patch};
    if(state.finishedAt) state.durationMs=new Date(state.finishedAt)-new Date(state.startedAt);
    await atomic(stateFile,state); await atomic(join(cfg.state,'runs',state.runId+'.json'),state);
  }
  async function log(event,fields={}) {
    const record={at:now().toISOString(),event,...fields};
    output(JSON.stringify(record));
    if(state?.runId) {
      const {appendFile}=await import('node:fs/promises');
      await appendFile(join(cfg.state,'logs',state.runId+'.jsonl'),JSON.stringify(record)+'\n',{mode:0o600});
    }
  }
  async function stage(name,fn) {
    await save({stage:name}); await log('deployment_stage_started',{stage:name}); const started=Date.now();
    try { if(interrupted) throw new Error('Deployment interrupted'); const result=await fn();
      if(name.endsWith('tests')) {
        const counts=typeof result==='string'?Object.fromEntries([...result.matchAll(/^# (tests|pass|fail) (\d+)$/gm)].map(m=>[m[1],Number(m[2])])):{};
        await save({testResults:{...state.testResults,[name]:{exitCode:0,...counts}}});
      }
      await log('deployment_stage_finished',{stage:name,durationMs:Date.now()-started}); return result;
    } catch(error) {
      // Only our controlled stage/category is logged; command stderr and environment are never dumped.
      await save({failureReason:safeFailure(error)});
      await log('deployment_stage_failed',{stage:name,durationMs:Date.now()-started,...safeFailure(error)}); throw error;
    }
  }
  async function restart() { await run('sudo',['-n','/usr/bin/systemctl','restart',cfg.service],{timeout:60000}); }
  async function stop() { await run('sudo',['-n','/usr/bin/systemctl','stop',cfg.service],{timeout:60000}); }
  async function rollback(reason='deployment_failed') {
    await save({status:'rolling_back',rollback:'running',failure:reason});
    try {
      const previous=state.previousRelease;
      if(!previous || !await exists(previous)) throw new Error('Previous release missing');
      await stop();
      if(state.serviceStopped&&!state.operational) await pinOperational(cfg,previous);
      const current=await currentRelease(cfg);
      if(current!==previous) await switchRelease(cfg,previous);
      await restart(); const result=await checkHealth(previous);
      if(state.previousSuccessful) await atomic(join(cfg.state,'last-successful.json'),state.previousSuccessful);
      else await rm(join(cfg.state,'last-successful.json'),{force:true});
      if(state.previousTools && await exists(state.previousTools)) {
        const pointer=join(cfg.state,'tools/current'), temp=pointer+'.'+randomUUID();
        await symlink(state.previousTools,temp); await rename(temp,pointer);
      }
      await save({status:'rollback_success',rollback:'success',rollbackHealth:result,finishedAt:now().toISOString()});
      await log('rollback_success',{commit:state.previousCommit});
      return true;
    } catch {
      await save({status:'rollback_failed',rollback:'failed',finishedAt:now().toISOString()});
      await log('rollback_failed',{recovery:'bash ~/recover-floo-production.sh --status; use verified application backup; operational files must not be restored'});
      return false;
    }
  }
  async function recoverInterrupted() {
    await privateDir(join(cfg.state,'logs'));await privateDir(join(cfg.state,'runs'));
    const previous=await deploymentState(cfg);
    if(!previous || !['running','activating','rolling_back'].includes(previous.status)) return;
    state=previous;
    const successful=await successfulState(cfg);
    if(successful?.runId===previous.runId && await currentRelease(cfg)===successful.release) {
      await save({status:'success',rollback:'not-needed',finishedAt:now().toISOString()}); return;
    }
    // The first directory migration may have been interrupted before the symlink was installed.
    if(previous.migrationPath && await exists(previous.migrationPath)) state.previousRelease=previous.migrationPath;
    else if(previous.migrationPath && await exists(cfg.app) && !(await lstat(cfg.app)).isSymbolicLink()) state.previousRelease=await realpath(cfg.app);
    if(previous.activationStarted) {
      if(!await rollback('interrupted_previous_deployment')) throw new Error('Interrupted deployment requires manual recovery');
    } else await save({status:'failed',failure:'interrupted_before_activation',finishedAt:now().toISOString()});
  }
  async function promoteTools(source) {
    const ops=join(source,'ops');
    if(!await exists(join(ops,'cli.mjs'))) throw new Error('Target has no versioned deployment tools');
    for(const file of (await readdir(ops)).filter(n=>n.endsWith('.mjs'))) await run(process.execPath,['--check',join(ops,file)]);
    for(const file of ['update-floo-production.sh','recover-floo-production.sh','install.sh']) await run('bash',['-n',join(ops,file)]);
    const tools=join(cfg.state,'tools'); await privateDir(tools);
    const next=join(tools,'version-'+id()); await cp(ops,next,{recursive:true,errorOnExist:true,force:false});
    const pointer=join(tools,'current'), temp=pointer+'.'+randomUUID();
    await symlink(next,temp); await rename(temp,pointer);
    return next;
  }
  async function deploy() {
    if(identity()!==cfg.user) throw new Error('Deployment must run as '+cfg.user+' (not root)');
    await privateDir(cfg.state); await privateDir(join(cfg.state,'logs')); await privateDir(join(cfg.state,'runs'));
    await mkdir(cfg.releases,{recursive:true,mode:0o755});
    if((await lstat(cfg.releases)).isSymbolicLink()) throw new Error('Releases directory cannot be symlinked');
    await chmod(cfg.releases,0o755); // Bootstrap umask 077 must not block Caddy traversal.
    await recoverInterrupted();
    const previous=await currentRelease(cfg);
    const successful=await successfulState(cfg);
    state={schema:1,runId:id(),status:'running',rollback:'not-needed',startedAt:now().toISOString(),previousCommit:null,
      previousRelease:previous,previousSuccessful:successful,targetCommit:null,tests:'not-run',health:'not-run'};
    await save();
    let candidate,before;
    try {
      await stage('preflight',async()=>{
        if(!previous) throw new Error('Application path missing; use recovery command');
        if(previous!==cfg.app&&(dirname(previous)!==cfg.releases||!releasePattern.test(previous.split('/').pop()))) throw new Error('Existing application path requires release compatibility review');
        const branch=(await run('git',['branch','--show-current'],{cwd:previous})).trim();
        if(branch!=='master') throw new Error('Production working tree must be on master');
        if((await run('git',['status','--porcelain','--untracked-files=normal'],{cwd:previous})).trim()) throw new Error('Working tree is not clean; reconcile local changes without deleting stash');
        if((await run('git',['ls-files','server/.env'],{cwd:previous})).trim()) throw new Error('Environment must not be tracked by Git');
        const stashCount=(await run('git',['stash','list','--format=%gd'],{cwd:previous})).trim().split('\n').filter(Boolean).length;
        await save({stashCount});await log('git_stash_preserved',{count:stashCount,action:'no-pop-no-drop'});
        const remote=(await run('git',['remote','get-url','origin'],{cwd:previous})).trim();
        if(![cfg.origin,'git@github.com:handiangga/floo-production.git'].includes(remote)) throw new Error('Unexpected Git origin');
        const serviceUser=(await run('systemctl',['show',cfg.service,'--property=User','--value'])).trim();
        const workingDirectory=(await run('systemctl',['show',cfg.service,'--property=WorkingDirectory','--value'])).trim();
        if(serviceUser!==cfg.user||![cfg.app,join(cfg.app,'server')].includes(workingDirectory)) throw new Error('Service user/working directory requires compatibility review');
        await run('sudo',['-n','-l','/usr/bin/systemctl','stop',cfg.service]);
        await run('sudo',['-n','-l','/usr/bin/systemctl','restart',cfg.service]);
        const environment=await readFile(join(previous,'server/.env'),'utf8');
        const access=envValue(environment,'ACCESS_REQUESTS_FILE'),cache=envValue(environment,'SHEETS_CACHE_DIR');
        if(access&&access!==cfg.access) throw new Error('Operational access-request path requires compatibility review');
        const defaultCache=join(cfg.app,'server/.runtime/sheets');
        if(cache&&(!isAbsolute(cache)||inside(cfg.app,cache)&&cache!==defaultCache&&!inside(defaultCache,cache))) throw new Error('Operational cache path must be persistent outside releases or use the supported runtime/sheets path');
        const minimum=cfg.minimumFree+(await treeSize(previous))*3;
        for(const folder of [dirname(cfg.app),cfg.state,cfg.backups]) {
          if(!await exists(folder)) await privateDir(folder);
          if(await free(folder)<minimum) throw new Error('Insufficient disk space for staging, backup and recovery');
        }
        before=(await run('git',['rev-parse','HEAD'],{cwd:previous})).trim();
        if(!/^[a-f0-9]{40}$/.test(before)) throw new Error('Invalid previous commit');
        await save({previousCommit:before,previousTools:await exists(join(cfg.state,'tools/current'))?await realpath(join(cfg.state,'tools/current')):null});
      });
      await stage('fetch',()=>run('git',['fetch','--prune','origin','master'],{cwd:previous,timeout:120000}));
      const target=await stage('identify_target',async()=>{
        const commit=(await run('git',['rev-parse','origin/master'],{cwd:previous})).trim();
        if(!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid target commit');
        await save({targetCommit:commit,sourceStatus:'target_identified'});
        try {await run('git',['merge-base','--is-ancestor',before,commit],{cwd:previous});}
        catch {throw new Error('Divergent Git history; manual reconciliation required');}
        return commit;
      });
      if(successful?.commit===target && successful.release===previous) {
        try {
          const verified=await stage('verify_existing_release',()=>checkHealth(previous));
          await save({status:'no_update',health:verified,finishedAt:now().toISOString()}); await log('deployment_no_update',{commit:target}); return state;
        } catch {
          await save({health:'existing_release_unhealthy',failureReason:null});
          await log('deployment_retry_same_commit',{commit:target,reason:'recorded_success_no_longer_healthy'});
        }
      }
      const backup=await stage('backup',()=>createBackup(cfg,previous,before,successful,run)); await save({backup});
      candidate=join(cfg.releases,'release-'+stamp()+'-'+target.slice(0,12)+'-'+randomUUID().slice(0,8));
      await save({targetRelease:candidate});
      await stage('prepare_source',async()=>{
        await run('git',['clone','--no-hardlinks','--no-checkout','--local',previous,candidate],{timeout:120000});
        await run('git',['remote','set-url','origin',cfg.origin],{cwd:candidate});
        await run('git',['checkout','-B','master',target],{cwd:candidate});
        await validateHardening(candidate);
        await atomic(join(cfg.state,'managed-releases',candidate.split('/').pop()+'.json'),{
          schema:1,app:cfg.app,path:candidate,commit:target,createdAt:now().toISOString(),activated:false
        });
        await save({sourceStatus:'prepared'});
      });
      await stage('install_backend',()=>run('npm',['ci','--prefix','server'],{cwd:candidate,timeout:600000}));
      await stage('install_frontend',()=>run('npm',['ci','--prefix','client'],{cwd:candidate,timeout:600000}));
      await stage('build_frontend',()=>run('npm',['run','build','--prefix','client'],{cwd:candidate,timeout:600000}));
      await stage('validate_build',()=>validateBuild(candidate));
      await stage('backend_tests',()=>run('npm',['test','--prefix','server'],{cwd:candidate,timeout:600000}));
      await stage('frontend_tests',()=>run('npm',['run','test:frontend','--prefix','server'],{cwd:candidate,timeout:120000}));
      await stage('deployment_tools_tests',()=>run(process.execPath,['--test',join(candidate,'ops/test/deployment.test.mjs')],{cwd:candidate,timeout:600000}));
      await stage('syntax',()=>run('npm',['run','check','--prefix','server'],{cwd:candidate,timeout:120000}));
      await save({tests:'passed'});
      await stage('prepare_activation',async()=>{
        if((await run('git',['status','--porcelain','--untracked-files=normal'],{cwd:previous})).trim()||
          (await run('git',['rev-parse','HEAD'],{cwd:previous})).trim()!==before) throw new Error('Working tree changed during deployment; manual reconciliation required');
        await save({status:'activating',activationStarted:true,serviceStopRequested:true});
        await stop();await save({serviceStopped:true});
        const pins=await pinOperational(cfg,previous); await wireOperational(cfg,candidate,pins);
        await publicBuild(candidate); await save({operational:pins});
      });
      await save({status:'activating',activationStarted:true});
      const registration=join(cfg.state,'managed-releases',candidate.split('/').pop()+'.json');
      await atomic(registration,{...await json(registration),activated:true});
      if(!(await lstat(cfg.app)).isSymbolicLink()) {
        const legacy=join(cfg.releases,'legacy-'+stamp()+'-'+before.slice(0,12)+'-'+randomUUID().slice(0,8));
        await save({migrationPath:legacy,previousRelease:legacy});
        await rename(cfg.app,legacy);
        if(!await exists(join(cfg.state,'original-checkout.json')))await atomic(join(cfg.state,'original-checkout.json'),{path:legacy,stashPreserved:true});
        await log('original_checkout_preserved',{path:legacy,stashPreserved:true});
        if(state.previousSuccessful?.release===cfg.app) await save({previousSuccessful:{...state.previousSuccessful,release:legacy}});
      }
      await stage('activate',()=>switchRelease(cfg,candidate));
      await stage('restart',restart);
      const verified=await stage('health',()=>checkHealth(candidate));
      await save({health:verified});
      await stage('promote_tools',()=>promoteTools(candidate));
      const success={schema:1,runId:state.runId,commit:target,release:candidate,previousRelease:state.previousRelease,
        backup:state.backup,completedAt:now().toISOString()};
      await atomic(join(cfg.state,'last-successful.json'),success);
      await save({status:'success',finishedAt:now().toISOString(),durationMs:now()-new Date(state.startedAt)});
      try {
        const removed=await cleanupBackups(cfg,[state.backup,successful?.backup],run);
        await log('backup_cleanup',{removed,retainedMinimum:Math.max(14,cfg.keep),availableBytes:await free(cfg.backups)});
        await cleanupLogs();
        await cleanupReleases();
      } catch { await log('maintenance_warning',{reason:'retention_not_completed',deploymentRemainsSuccessful:true}); }
      await log('deployment_success',{previousCommit:before,targetCommit:target,durationMs:state.durationMs,backup:state.backup});
      return state;
    } catch(error) {
      const failedStage=state.stage;
      if(state.activationStarted) await rollback(failedStage);
      else {
        await save({status:'failed',failure:failedStage,rollback:'not-needed-live-release-unchanged',finishedAt:now().toISOString()});
        await log('deployment_failed',{stage:failedStage,liveReleaseUnchanged:true});
      }
      throw new Error('Deployment failed at '+failedStage+'. Status: '+state.status+'. Inspect --status and --logs; no operational data was rolled back.');
    }
  }
  async function cleanupLogs() {
    const cutoff=Date.now()-Math.max(7,cfg.logDays)*86400000;
    for(const folder of ['logs','runs']) for(const name of await readdir(join(cfg.state,folder))) {
      if(!/^\d{8}T\d{6}Z-[a-f0-9]{8}\.(jsonl|json)$/.test(name)||name.startsWith(state.runId)) continue;
      const path=join(cfg.state,folder,name), stat=await lstat(path);
      if(stat.isFile()&&stat.mtimeMs<cutoff) await rm(path);
    }
  }
  async function cleanupReleases() {
    const directory=join(cfg.state,'managed-releases');
    if(!await exists(directory)||(await lstat(cfg.releases)).isSymbolicLink()) return;
    const records=[];
    for(const name of await readdir(directory)) {
      if(!/^release-\d{8}T\d{6}Z-[a-f0-9]{12}-[a-f0-9]{8}\.json$/.test(name))continue;
      const record=await json(join(directory,name)).catch(()=>null);
      if(record?.schema===1&&record.app===cfg.app&&typeof record.path==='string'&&record.path.split('/').pop()+'.json'===name&&
        dirname(record.path)===cfg.releases&&releasePattern.test(record.path.split('/').pop())&&/^[a-f0-9]{40}$/.test(record.commit)&&Number.isFinite(Date.parse(record.createdAt)))records.push(record);
    }
    records.sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
    const protectedPaths=new Set([await currentRelease(cfg),state.previousRelease,...records.slice(0,2).map(record=>record.path)]);
    const removed=[];
    for(const record of records) {
      if(protectedPaths.has(record.path)||now()-new Date(record.createdAt)<86400000||!await exists(record.path))continue;
      // Never discard any stash, tracked operator edit, untracked work, or unexpected environment file.
      if((await run('git',['stash','list'],{cwd:record.path})).trim()||
        (await run('git',['status','--porcelain','--untracked-files=normal'],{cwd:record.path})).trim())continue;
      if((await run('git',['rev-parse','HEAD'],{cwd:record.path})).trim()!==record.commit||
        (await run('git',['branch','--show-current'],{cwd:record.path})).trim()!=='master')continue;
      if(await exists(join(record.path,'server/.env'))&&!(await lstat(join(record.path,'server/.env'))).isSymbolicLink())continue;
      if(record.activated) {
        let covered=false;
        for(const name of await readdir(cfg.backups)) {
          if(!name.startsWith('floo-production-auto-')||!name.endsWith('.tar.gz'))continue;
          try {const {validateBackup}=await import('./backup.mjs');if((await validateBackup(cfg,join(cfg.backups,name),run)).commit===record.commit){covered=true;break;}}catch{}
        }
        if(!covered)continue;
      }
      await removeManagedRelease(cfg,record.path);await rm(join(directory,record.path.split('/').pop()+'.json'));removed.push(record.path.split('/').pop());
    }
    await log('release_cleanup',{removed,protectedLegacyCheckouts:true,minimumAgeHours:24});
  }
  async function restore(file) {
    if(identity()!==cfg.user) throw new Error('Recovery must run as '+cfg.user);
    const {validateBackup}=await import('./backup.mjs'); const manifest=await validateBackup(cfg,file,run);
    const previous=await currentRelease(cfg);
    if(!previous) throw new Error('Live operational paths are missing; reconcile them before application recovery');
    await privateDir(join(cfg.state,'runs')); await privateDir(join(cfg.state,'logs'));
    await mkdir(cfg.releases,{recursive:true,mode:0o755}); await chmod(cfg.releases,0o755);
    const destination=join(cfg.releases,'restore-'+stamp()+'-'+manifest.commit.slice(0,12)+'-'+randomUUID().slice(0,8));
    await restoreApplication(cfg,file,destination,run);
    state={schema:1,runId:id(),status:'running',startedAt:now().toISOString(),previousRelease:previous,
      previousCommit:(await run('git',['rev-parse','HEAD'],{cwd:previous})).trim(),
      previousSuccessful:await successfulState(cfg).catch(()=>null),targetCommit:manifest.commit,targetRelease:destination,backup:file};
    await save();
    try {
      await save({status:'activating',activationStarted:true,serviceStopRequested:true});
      await stop(); await save({serviceStopped:true});
      const pins=await pinOperational(cfg,previous); await save({operational:pins});
      await wireOperational(cfg,destination,pins); await publicBuild(destination);
      if(!(await lstat(cfg.app)).isSymbolicLink()) {
        const legacy=join(cfg.releases,'legacy-'+stamp()+'-'+state.previousCommit.slice(0,12)+'-'+randomUUID().slice(0,8));
        await save({migrationPath:legacy,previousRelease:legacy}); await rename(cfg.app,legacy);
        if(state.previousSuccessful?.release===cfg.app) await save({previousSuccessful:{...state.previousSuccessful,release:legacy}});
      }
      await switchRelease(cfg,destination); await restart(); await checkHealth(destination);
      // A restored backup is not a newly tested successful deployment. The next update must validate it again.
      await rm(join(cfg.state,'last-successful.json'),{force:true});
      await save({status:'manual_recovery_success',rollback:'success',recoveryRelease:destination,finishedAt:now().toISOString()});
      return state;
    } catch {
      await rollback('manual_recovery_failed');
      throw new Error('Application recovery failed; inspect --status before retrying');
    }
  }
  return {deploy,restore,recover:recoverInterrupted,rollback:async()=>{if(identity()!==cfg.user)throw new Error('Recovery must run as '+cfg.user);state=await deploymentState(cfg);if(!state)throw new Error('No rollback state');return rollback('manual_rollback');},interrupt:()=>{interrupted=true;}};
}
