import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, cp, realpath, lstat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createDeployer, health, currentRelease } from '../deploy.mjs';
import { execute, json, atomic, production, exists, releasePattern, snapshotStatus } from '../common.mjs';
import { validateBackup, restoreApplication, createBackup, cleanupBackups } from '../backup.mjs';

const linux=process.platform==='linux';
const ops=dirname(dirname(fileURLToPath(import.meta.url)));
async function build(path,version) {
  await mkdir(join(path,'client/dist/assets'),{recursive:true});
  await writeFile(join(path,'client/dist/index.html'),`<html><script type="module" src="/assets/app-${version}.js"></script></html>`);
  await writeFile(join(path,`client/dist/assets/app-${version}.js`),'/* fixture build */');
}
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'floo-deploy-test-')); t.after(()=>rm(root,{recursive:true,force:true}));
  const app=join(root,'app'),origin=join(root,'origin.git');
  await mkdir(app); await execute('git',['init','--bare','-q',origin]);
  await execute('git',['init','-q','-b','master',app]);
  const git=(...args)=>execute('git',args,{cwd:app});
  await git('config','user.email','fixture@example.invalid'); await git('config','user.name','Fixture');
  await mkdir(join(app,'server/src/routes'),{recursive:true}); await mkdir(join(app,'client'),{recursive:true});
  await writeFile(join(app,'.gitignore'),'node_modules/\nclient/dist/\nserver/.env\nserver/.runtime/\n');
  await writeFile(join(app,'version.txt'),'old');
  await writeFile(join(app,'server/index.js'),"app.listen(env.port, '127.0.0.1');");
  await writeFile(join(app,'server/src/app.js'),"app.set('trust proxy', 'loopback');");
  await writeFile(join(app,'server/src/routes/authRoutes.js'),"const opts={limit: 30,windowMs: 15 * 60 * 1000,standardHeaders: 'draft-8',legacyHeaders: false}; router.post('/auth/google',googleLoginLimiter,requireGoogleCredential,asyncHandler(login));");
  for(const path of ['server/package.json','server/package-lock.json','client/package.json','client/package-lock.json']) await writeFile(join(app,path),'{}');
  await cp(ops,join(app,'ops'),{recursive:true});
  await git('add','.');await git('commit','-qm','initial fixture');await git('remote','add','origin',origin);await git('push','-q','origin','master');
  const old=(await git('rev-parse','HEAD')).trim();
  await mkdir(join(app,'server/node_modules/express'),{recursive:true});await writeFile(join(app,'server/node_modules/express/package.json'),'{}');
  await mkdir(join(app,'server/.runtime/sheets'),{recursive:true});await writeFile(join(app,'server/.runtime/sheets/latest.json'),'"latest-cache"');
  await writeFile(join(app,'server/.env'),'PORT=4020\nGOOGLE_REFRESH_TOKEN=private-fixture-old\n');
  await build(app,'old');
  const access=join(root,'access-requests.json');await writeFile(access,'[{"id":"latest-approval"}]');
  await writeFile(join(app,'version.txt'),'new');await git('add','version.txt');await git('commit','-qm','target fixture');await git('push','-q','origin','master');
  const target=(await git('rev-parse','HEAD')).trim();await git('checkout','-q',old);await git('checkout','-q','-B','master',old);
  const cfg={...production,app,origin,access,state:join(root,'state'),shared:join(root,'shared'),backups:join(root,'backups'),releases:join(root,'releases'),minimumFree:0};
  const logs=[],calls=[]; let failure=null,healthFailure=false,restartFailure=false,backupCorrupt=false;
  const run=async(command,args,options={})=>{
    calls.push([command,...args].join(' '));
    if(failure&&[command,...args].join(' ').includes(failure)) throw new Error('Injected command failure');
    if(command==='npm') {
      if(args[0]==='ci'&&args.includes('server')) {await mkdir(join(options.cwd,'server/node_modules/express'),{recursive:true});await writeFile(join(options.cwd,'server/node_modules/express/package.json'),'{}');}
      if(args.includes('build')) await build(options.cwd,'new');
      return 'fixture command passed';
    }
    if(command==='sudo') {if(restartFailure && args.includes('restart') && !args.includes('-l') && (await realpath(app)).includes('/release-'))throw new Error('Injected restart failure');return '';}
    if(command==='systemctl')return args.includes('--property=User')?cfg.user:args.includes('--property=WorkingDirectory')?join(app,'server'):'0';
    if(command===process.execPath&&args.includes('--test'))return 'fixture deployment tools tests passed';
    const result=await execute(command,args,options);
    if(backupCorrupt&&command==='tar'&&args[0]==='-czf')await writeFile(args[1],'corrupt');
    return result;
  };
  const checkHealth=async path=>{if(healthFailure&&(await readFile(join(path,'version.txt'),'utf8'))==='new')throw new Error('Injected health failure');return {service:true,api:true,website:true};};
  const deps={run,health:checkHealth,user:()=>cfg.user,free:async()=>1e12,output:event=>logs.push(event)};
  return {root,cfg,old,target,git,run,deps,logs,calls,create:extra=>createDeployer(cfg,{...deps,...extra}),fail:pattern=>{failure=pattern;},healthFail:()=>{healthFailure=true;},restartFail:()=>{restartFailure=true;},corrupt:()=>{backupCorrupt=true;}};
}

test('normal Linux staged deployment, persistent state, noop, backup restore and refreshed tools', {skip:!linux},async t=>{
  const f=await fixture(t);const state=await f.create().deploy();
  assert.equal(state.status,'success');assert.equal(state.targetCommit,f.target);assert.equal(state.tests,'passed');
  assert.equal((await json(join(f.cfg.state,'last-successful.json'))).commit,f.target);
  assert.equal((await f.create().deploy()).status,'no_update');
  assert.ok((await lstat(f.cfg.app)).isSymbolicLink());
  assert.ok(await exists(join(f.cfg.state,'tools/current/cli.mjs')));
  assert.ok(f.calls.findIndex(x=>x.includes('npm run build'))<f.calls.findIndex(x=>x.includes('npm test')));
  await validateBackup(f.cfg,state.backup,f.run);
  const restored=join(f.cfg.releases,'restore-20261203T000000Z-'+f.old.slice(0,12)+'-12345678');
  await restoreApplication(f.cfg,state.backup,restored,f.run);
  assert.equal(await readFile(join(restored,'version.txt'),'utf8'),'old');
  assert.ok(!await exists(join(restored,'server/.env')),'restore never restores live operational files');
  assert.equal((await lstat(state.backup)).mode&0o777,0o600);
  assert.equal((await lstat(f.cfg.backups)).mode&0o777,0o700);
  assert.ok(!f.logs.join('').includes('private-fixture-old'));
});

for(const [name,pattern] of [
  ['fetch failure','git fetch'],['backend installation failure','npm ci --prefix server'],
  ['frontend installation failure','npm ci --prefix client'],['frontend build failure','npm run build'],
  ['backend test failure','npm test'],['backup failure','tar -czf']
]) test(name+' leaves current application and data untouched',{skip:!linux},async t=>{
  const f=await fixture(t);f.fail(pattern);await assert.rejects(f.create().deploy());
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'old');
  assert.ok((await readFile(join(f.cfg.app,'server/.env'),'utf8')).includes('private-fixture-old'));
  const state=await json(join(f.cfg.state,'deployment.json'));assert.equal(state.status,'failed');
  assert.ok(!await exists(join(f.cfg.state,'last-successful.json')));
});

test('dirty tree, wrong branch, non-flooapp and disk capacity fail closed',{skip:!linux},async t=>{
  const f=await fixture(t);
  await writeFile(join(f.cfg.app,'version.txt'),'local change');await assert.rejects(f.create().deploy());
  await f.git('checkout','--','version.txt');
  await f.git('checkout','-qb','local-branch');await assert.rejects(f.create().deploy());await f.git('checkout','-q','master');
  await assert.rejects(f.create({user:()=> 'root'}).deploy(),/flooapp/);
  await assert.rejects(f.create({free:async()=>0}).deploy());
  assert.equal((await json(join(f.cfg.state,'deployment.json'))).stage,'preflight');
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'old');
});

test('corrupt backup blocks activation',{skip:!linux},async t=>{
  const f=await fixture(t);f.corrupt();await assert.rejects(f.create().deploy());
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'old');
});

for(const kind of ['restart','health'])test(kind+' failure rolls back source, dependencies and build',{skip:!linux},async t=>{
  const f=await fixture(t);if(kind==='restart')f.restartFail();else f.healthFail();
  await assert.rejects(f.create().deploy());
  assert.equal((await json(join(f.cfg.state,'deployment.json'))).status,'rollback_success');
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'old');
  assert.ok(await exists(join(f.cfg.app,'server/node_modules/express/package.json')));
  assert.ok((await readFile(join(f.cfg.app,'client/dist/index.html'),'utf8')).includes('app-old.js'));
});

test('rollback keeps newest environment, cache and access approvals',{skip:!linux},async t=>{
  const f=await fixture(t);
  await assert.rejects(f.create({health:async path=>{
    if((await readFile(join(path,'version.txt'),'utf8'))==='new') {
      await writeFile(join(f.cfg.app,'server/.env'),'PORT=4020\nGOOGLE_REFRESH_TOKEN=private-fixture-rotated\n');
      await writeFile(f.cfg.access,'[{"id":"approval-created-during-update"}]');
      await writeFile(join(f.cfg.app,'server/.runtime/sheets/latest.json'),'newest-cache');
      throw new Error('Simulated activation health failure');
    }
    return {service:true};
  }}).deploy());
  assert.ok((await readFile(join(f.cfg.app,'server/.env'),'utf8')).includes('private-fixture-rotated'));
  assert.ok((await readFile(f.cfg.access,'utf8')).includes('approval-created-during-update'));
  assert.equal(await readFile(join(f.cfg.app,'server/.runtime/sheets/latest.json'),'utf8'),'newest-cache');
});

test('rollback failure is explicit and retains backup/recovery state',{skip:!linux},async t=>{
  const f=await fixture(t);await assert.rejects(f.create({health:async()=>{throw new Error('Always fail');}}).deploy());
  const state=await json(join(f.cfg.state,'deployment.json'));
  assert.equal(state.status,'rollback_failed');assert.ok(await exists(state.backup));
});

test('retry after failure succeeds even if HEAD already equals origin/master',{skip:!linux},async t=>{
  const f=await fixture(t);await f.git('checkout','-q','-B','master',f.target);f.fail('npm run build');
  await assert.rejects(f.create().deploy());f.fail(null);
  assert.equal((await f.create().deploy()).status,'success');
});

test('flock rejects concurrent deployment and releases after process termination',{skip:!linux},async t=>{
  const root=await mkdtemp(join(tmpdir(),'floo-flock-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const lock=join(root,'deploy.lock'),ready=join(root,'ready');
  const child=spawn('bash',['-c','exec 9>"$1"; flock -n 9; touch "$2"; exec sleep 30','fixture',lock,ready],{stdio:'ignore'});
  t.after(()=>child.kill('SIGKILL'));
  for(let i=0;i<100&&!await exists(ready);i++)await new Promise(r=>setTimeout(r,20));
  await assert.rejects(execute('flock',['-n',lock,'true']));
  child.kill('SIGKILL');await new Promise(r=>child.once('exit',r));
  await execute('flock',['-n',lock,'true']);
});

test('Bash entrypoints parse and do not run sudo/root installers implicitly',{skip:!linux},async()=>{
  for(const file of ['update-floo-production.sh','recover-floo-production.sh','install.sh']) await execute('bash',['-n',join(ops,file)]);
  const bootstrap=await readFile(join(ops,'update-floo-production.sh'),'utf8');
  assert.ok(bootstrap.includes('flock -n 9'));assert.ok(!bootstrap.includes('sudo bash'));
});

test('retention keeps fourteen newest plus protected known-good, manual backups and unrelated applications',{skip:!linux},async t=>{
  const f=await fixture(t);await mkdir(f.cfg.state,{recursive:true});
  const backups=[];
  for(let i=0;i<16;i++)backups.push(await createBackup(f.cfg,f.cfg.app,f.old,null,f.run));
  await writeFile(join(f.cfg.backups,'manual-floo-backup.tar.gz'),'manual');
  await writeFile(join(f.cfg.backups,'other-app-auto-backup.tar.gz'),'another application');
  const removed=await cleanupBackups(f.cfg,[backups[0]],f.run);
  assert.equal(removed.length,1);
  assert.ok(await exists(backups[0]));
  for(const file of backups.slice(-14))assert.ok(await exists(file));
  assert.ok(await exists(join(f.cfg.backups,'manual-floo-backup.tar.gz')));
  assert.ok(await exists(join(f.cfg.backups,'other-app-auto-backup.tar.gz')));
});

test('backup validates environment, approvals, cache archive and every checksum; corruption is rejected',{skip:!linux},async t=>{
  const f=await fixture(t);await mkdir(f.cfg.state,{recursive:true});
  const backup=await createBackup(f.cfg,f.cfg.app,f.old,null,f.run);
  const manifest=await validateBackup(f.cfg,backup,f.run);
  assert.ok(manifest.operational.environment.sha256 && manifest.operational.accessRequests.sha256 && manifest.operational.cache.sha256);
  await writeFile(backup+'.sha256','0'.repeat(64));
  await assert.rejects(validateBackup(f.cfg,backup,f.run),/SHA-256/);
  await assert.rejects(validateBackup(f.cfg,join(f.root,'outside.tar.gz'),f.run),/path/);
});

test('Git stash survives activation and is retained in original legacy checkout',{skip:!linux},async t=>{
  const f=await fixture(t);await writeFile(join(f.cfg.app,'version.txt'),'private local security patch');
  await f.git('stash','push','-m','fixture-security-hardening');
  const state=await f.create().deploy();
  const stashes=await execute('git',['stash','list'],{cwd:state.previousRelease});
  assert.ok(stashes.includes('fixture-security-hardening'));
});

test('divergent Git history is rejected without changing the active checkout',{skip:!linux},async t=>{
  const f=await fixture(t);await writeFile(join(f.cfg.app,'version.txt'),'unpublished local commit');
  await f.git('add','version.txt');await f.git('commit','-qm','divergent local commit');
  await assert.rejects(f.create().deploy());
  assert.equal((await json(join(f.cfg.state,'deployment.json'))).failureReason.code,'divergent_history');
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'unpublished local commit');
});

test('manual file changes during staging are retained and activation is refused',{skip:!linux},async t=>{
  const f=await fixture(t);
  await assert.rejects(f.create({run:async(command,args,options)=>{
    const result=await f.run(command,args,options);
    if(command==='npm'&&args.includes('build'))await writeFile(join(f.cfg.app,'version.txt'),'operator edit during staging');
    return result;
  }}).deploy());
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'operator edit during staging');
  assert.equal((await json(join(f.cfg.state,'deployment.json'))).failureReason.code,'working_tree_changed');
});

test('restore through frozen code works when current tools/state are corrupt, without reverting operational data',{skip:!linux},async t=>{
  const f=await fixture(t);const state=await f.create().deploy();
  const frozen=join(f.cfg.state,'tools/recovery');await cp(ops,frozen,{recursive:true});
  await writeFile(join(f.cfg.state,'tools/current/cli.mjs'),'invalid latest deployment code');
  await writeFile(join(f.cfg.state,'deployment.json'),'incomplete-state');
  await assert.rejects(snapshotStatus(f.cfg));
  await writeFile(join(f.cfg.app,'server/.env'),'PORT=4020\nGOOGLE_REFRESH_TOKEN=private-fixture-newest\n');
  await writeFile(f.cfg.access,'[{"id":"newest-access"}]');
  const recovery=await import(pathToFileURL(join(frozen,'deploy.mjs')));
  const result=await recovery.createDeployer(f.cfg,f.deps).restore(state.backup);
  assert.equal(result.status,'manual_recovery_success');
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'old');
  assert.ok((await readFile(join(f.cfg.app,'server/.env'),'utf8')).includes('private-fixture-newest'));
  assert.ok((await readFile(f.cfg.access,'utf8')).includes('newest-access'));
});

test('manual restore health failure returns to current release and preserves successful state',{skip:!linux},async t=>{
  const f=await fixture(t);const deployed=await f.create().deploy();const current=await realpath(f.cfg.app);
  await assert.rejects(f.create({health:async path=>{if(path.includes('/restore-'))throw new Error('Injected restore health failure');return {service:true};}}).restore(deployed.backup));
  assert.equal(await realpath(f.cfg.app),current);
  assert.equal((await json(join(f.cfg.state,'deployment.json'))).status,'rollback_success');
  assert.equal((await json(join(f.cfg.state,'last-successful.json'))).commit,f.target);
});

test('first manual recovery migrates original checkout while preserving live operational data',{skip:!linux},async t=>{
  const f=await fixture(t);const backup=await createBackup(f.cfg,f.cfg.app,f.old,null,f.run);
  await f.create().restore(backup);
  assert.ok((await lstat(f.cfg.app)).isSymbolicLink());
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'old');
  assert.ok((await readFile(join(f.cfg.app,'server/.env'),'utf8')).includes('private-fixture'));
  assert.equal((await json(join(f.cfg.state,'deployment.json'))).status,'manual_recovery_success');
});

test('command timeout kills a process that ignores SIGTERM',{skip:!linux},async()=>{
  const started=Date.now();
  await assert.rejects(execute(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{timeout:200}));
  assert.ok(Date.now()-started<7000);
});

test('atomic state writes never expose partial JSON to concurrent readers',{skip:!linux},async t=>{
  const f=await fixture(t);const file=join(f.cfg.state,'atomic-fixture.json');await atomic(file,{version:0});
  await Promise.all([
    (async()=>{for(let i=1;i<=50;i++)await atomic(file,{version:i,payload:'x'.repeat(1000)});})(),
    (async()=>{for(let i=0;i<100;i++)assert.ok(Number.isInteger(JSON.parse(await readFile(file,'utf8')).version));})()
  ]);
  assert.equal((await json(file)).version,50);
});

test('maintenance failure after successful health does not roll back a healthy release',{skip:!linux},async t=>{
  const f=await fixture(t);let checks=0;
  const state=await f.create({free:async()=>{if(++checks>3)throw new Error('Injected cleanup disk-stat error');return 1e12;}}).deploy();
  assert.equal(state.status,'success');assert.equal((await json(join(f.cfg.state,'last-successful.json'))).commit,f.target);
  assert.ok(f.logs.some(line=>line.includes('maintenance_warning')));
});

test('interrupted activation is recovered on the next invocation and can be retried',{skip:!linux},async t=>{
  const f=await fixture(t),ready=join(f.root,'activation-ready');
  const childCode=`
    import {createDeployer} from ${JSON.stringify(pathToFileURL(join(ops,'deploy.mjs')).href)};
    import {execute} from ${JSON.stringify(pathToFileURL(join(ops,'common.mjs')).href)};
    import {mkdir,writeFile} from 'node:fs/promises'; import {join} from 'node:path';
    const cfg=JSON.parse(process.argv[1]);
    const run=async(c,a,o={})=>{
      if(c==='systemctl')return a.includes('--property=User')?cfg.user:a.includes('--property=WorkingDirectory')?join(cfg.app,'server'):'0';
      if(c==='sudo')return '';
      if(c==='npm'){
        if(a[0]==='ci'&&a.includes('server')){await mkdir(join(o.cwd,'server/node_modules/express'),{recursive:true});await writeFile(join(o.cwd,'server/node_modules/express/package.json'),'{}');}
        if(a.includes('build')){await mkdir(join(o.cwd,'client/dist/assets'),{recursive:true});await writeFile(join(o.cwd,'client/dist/index.html'),'<script src="/assets/new.js"></script>');await writeFile(join(o.cwd,'client/dist/assets/new.js'),'fixture');}return '';
      }
      if(c===process.execPath&&a.includes('--test'))return '';
      return execute(c,a,o);
    };
    await createDeployer(cfg,{run,user:()=>cfg.user,free:async()=>1e12,output:()=>{},health:async()=>{
      await writeFile(${JSON.stringify(ready)},'ready');await new Promise(()=>setInterval(()=>{},1000));
    }}).deploy();
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',childCode,JSON.stringify(f.cfg)],{stdio:['ignore','pipe','pipe']});
  t.after(()=>child.kill('SIGKILL'));
  let errors='';child.stderr.on('data',chunk=>{errors+=chunk;});
  for(let i=0;i<300&&!await exists(ready)&&child.exitCode===null;i++)await new Promise(resolve=>setTimeout(resolve,30));
  assert.ok(await exists(ready),errors||'Child did not reach activation health phase');
  child.kill('SIGKILL');await new Promise(resolve=>child.once('exit',resolve));
  await f.create().recover();
  assert.equal((await json(join(f.cfg.state,'deployment.json'))).status,'rollback_success');
  assert.equal(await readFile(join(f.cfg.app,'version.txt'),'utf8'),'old');
  assert.equal((await f.create().deploy()).status,'success');
});

test('bounded health verifies loopback, correct running release, HTTP 401, public build/assets and no restart loop',{skip:!linux},async t=>{
  const f=await fixture(t),html=await readFile(join(f.cfg.app,'client/dist/index.html'),'utf8');let mode='ok',restartQueries=0;const requests=[];
  const run=async(c,a)=>{
    if(c==='ss')return `LISTEN 0 128 ${mode==='wildcard'?'0.0.0.0':'127.0.0.1'}:${f.cfg.port} 0.0.0.0:* users:(("node",pid=123,fd=1))`;
    if(c==='readlink')return mode==='old-process'?f.root:join(f.cfg.app,'server');
    if(a.includes('--property=NRestarts'))return mode==='loop'?String(restartQueries++):'0';
    if(a.includes('--property=ExecMainStatus'))return mode==='fatal'?'1':'0';
    return '';
  };
  const fetcher=async url=>{
    requests.push(url);const path=new URL(url).pathname;
    if(path==='/api/orders')return new Response('{}',{status:mode==='api'?200:401});
    if(path==='/health')return Response.json({ok:true});
    if(path==='/')return new Response(html,{status:mode==='website'?503:200});
    return new Response(await readFile(join(f.cfg.app,'client/dist',path)),{status:mode==='asset'?404:200});
  };
  const result=await health(f.cfg,f.cfg.app,run,{attempts:1,wait:async()=>{},fetcher});
  assert.equal(result.sheetsIntegration,'not-tested-by-health-check');
  for(const failure of ['wildcard','old-process','loop','fatal','api','website','asset']){
    mode=failure;restartQueries=0;await assert.rejects(health(f.cfg,f.cfg.app,run,{attempts:1,wait:async()=>{},fetcher}));
  }
  assert.ok(requests.every(url=>!url.includes('googleapis.com')));
});

test('private bootstrap umask still produces a traversable public build for Caddy',{skip:!linux},async t=>{
  const f=await fixture(t),previous=process.umask(0o077);
  try {
    await f.create().deploy();
    for(const path of [f.cfg.releases,await currentRelease(f.cfg),join(f.cfg.app,'client'),join(f.cfg.app,'client/dist')])
      assert.equal((await lstat(path)).mode&0o777,0o755);
    assert.equal((await lstat(join(f.cfg.app,'client/dist/assets/app-new.js'))).mode&0o777,0o644);
    assert.equal((await lstat(f.cfg.shared)).mode&0o777,0o700);
  }finally{process.umask(previous);}
});

test('Node bootstrap inherits flock ownership until process exit',{skip:!linux},async t=>{
  const root=await mkdtemp(join(tmpdir(),'floo-node-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const lock=join(root,'deploy.lock');
  const result=await execute('bash',['-c','exec 9>"$1"; flock -n 9; exec "$2" --input-type=module -e \'import {readlink} from "node:fs/promises";console.log(await readlink("/proc/self/fd/9"));\'','fixture',lock,process.execPath]);
  assert.equal(result.trim(),lock);await execute('flock',['-n',lock,'true']);
});

test('release cleanup removes only registered old clean staging directories and preserves stashes/manual paths',{skip:!linux},async t=>{
  const f=await fixture(t);const first=await f.create().deploy();
  const obsolete=join(f.cfg.releases,'release-20200101T000000Z-'+f.target.slice(0,12)+'-12345678');
  const stashed=join(f.cfg.releases,'release-20200102T000000Z-'+f.target.slice(0,12)+'-87654321');
  for(const path of [obsolete,stashed]) {
    await execute('git',['clone','-q','--no-hardlinks',f.cfg.app,path]);
    await atomic(join(f.cfg.state,'managed-releases',path.split('/').pop()+'.json'),{
      schema:1,app:f.cfg.app,path,commit:f.target,createdAt:'2020-01-01T00:00:00Z',activated:false
    });
  }
  await writeFile(join(stashed,'version.txt'),'preserve security patch');await execute('git',['stash','push','-m','preserve-me'],{cwd:stashed});
  const development=join(f.root,'development');await execute('git',['clone','-q',f.cfg.origin,development]);
  await writeFile(join(development,'version.txt'),'next');await execute('git',['add','version.txt'],{cwd:development});
  await execute('git',['-c','user.email=fixture@example.invalid','-c','user.name=Fixture','commit','-qm','next target'],{cwd:development});
  await execute('git',['push','-q','origin','master'],{cwd:development});
  await f.create().deploy();
  assert.equal(await exists(obsolete),false);assert.equal(await exists(stashed),true);
  assert.ok(await exists(first.previousRelease));assert.ok(await exists(first.targetRelease));
});
