import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, cp, realpath, lstat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createDeployer, health, currentRelease } from '../deploy.mjs';
import { execute, json, atomic, production, exists, releasePattern } from '../common.mjs';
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
    if(command==='sudo') {if(restartFailure && (await realpath(app)).includes('/release-'))throw new Error('Injected restart failure');return '';}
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
