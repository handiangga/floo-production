import { mkdir, writeFile, readFile, rename, rm, lstat, realpath, readdir, chmod } from 'node:fs/promises';
import { resolve, join, dirname, relative, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';

export const production = Object.freeze({
  app: '/home/flooapp/floo-production', releases: '/home/flooapp/floo-production-releases',
  state: '/home/flooapp/.local/state/floo-production', shared: '/home/flooapp/.local/share/floo-production',
  backups: '/home/flooapp/backups', access: '/var/lib/floo/access-requests.json',
  user: 'flooapp', service: 'floo-monitoring.service', origin: 'https://github.com/handiangga/floo-production.git',
  website: 'https://production.floofashionn.com', port: 4020, keep: 14, logDays: 30,
  minimumFree: 1024 ** 3
});
export const releasePattern = /^(release|legacy|restore)-\d{8}T\d{6}Z-[a-f0-9]{12}-[a-f0-9]{8}$/;
export const backupPattern = /^floo-production-auto-\d{8}T\d{6}Z-[a-f0-9]{8}\.tar\.gz$/;
export const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export const id = () => stamp() + '-' + randomUUID().slice(0, 8);
export const digest = data => createHash('sha256').update(data).digest('hex');
export async function fileDigest(path) {
  const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');
}
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function exists(path) { try { await lstat(path); return true; } catch (e) { if(e.code === 'ENOENT') return false; throw e; } }
export async function json(path, fallback = null) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch (e) { if(e.code === 'ENOENT') return fallback; throw new Error('Invalid deployment state: ' + path); }
}
export async function privateDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if ((await lstat(path)).isSymbolicLink()) throw new Error('Private directory must not be a symlink: ' + path);
  await chmod(path, 0o700);
}
export async function atomic(path, value) {
  await privateDir(dirname(path)); const temp = path + '.' + randomUUID() + '.tmp';
  try { await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); await rename(temp, path); }
  finally { await rm(temp, { force: true }); }
}
export function inside(root, path) {
  const rel = relative(resolve(root), resolve(path));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
export async function removeManagedRelease(cfg, path) {
  if (dirname(resolve(path)) !== resolve(cfg.releases) || !releasePattern.test(path.split('/').pop())) throw new Error('Refusing unsafe release deletion');
  if ((await lstat(path)).isSymbolicLink()) throw new Error('Refusing symlink release deletion');
  await rm(path, { recursive: true, force: true });
}
export async function publicBuild(path) {
  await chmod(path, 0o755); await chmod(join(path, 'client'), 0o755);
  async function visit(folder) {
    await chmod(folder, 0o755);
    for(const item of await readdir(folder, { withFileTypes: true })) {
      const p = join(folder,item.name);
      if(item.isSymbolicLink()) throw new Error('Symlink not allowed in frontend build');
      if(item.isDirectory()) await visit(p); else await chmod(p,0o644);
    }
  }
  await visit(join(path,'client/dist'));
}
export async function validateBuild(path) {
  const html = await readFile(join(path,'client/dist/index.html'),'utf8');
  const assets = [...html.matchAll(/(?:src|href)=["'](\/assets\/[a-zA-Z0-9_.-]+\.(?:js|css))["']/g)].map(m=>m[1]);
  if(!assets.some(a=>a.endsWith('.js'))) throw new Error('Missing frontend JS assets');
  for(const asset of assets) if(!(await lstat(join(path,'client/dist',asset))).isFile()) throw new Error('Missing build asset');
  return assets;
}
export async function validateHardening(path) {
  const [index, app, auth] = await Promise.all(['index.js','src/app.js','src/routes/authRoutes.js'].map(p=>readFile(join(path,'server',p),'utf8')));
  if(!index.includes("'127.0.0.1'") || !app.includes("app.set('trust proxy', 'loopback')") ||
    !auth.includes('limit: 30') || !auth.includes('15 * 60 * 1000') || !auth.includes("standardHeaders: 'draft-8'") ||
    !auth.includes('legacyHeaders: false') || !auth.includes("router.post('/auth/google',googleLoginLimiter,requireGoogleCredential,asyncHandler(login))")) {
    throw new Error('Required security hardening is missing');
  }
}
export function execute(command, args, { cwd, timeout = 120000, input, env = process.env } = {}) {
  return new Promise((resolvePromise,reject)=>{
    const grouped=process.platform!=='win32';
    const child = spawn(command,args,{cwd,env,detached:grouped,stdio:['pipe','pipe','pipe']});
    const chunks=[]; let outputBytes=0,overflow=false,timedOut=false,killTimer;
    const kill=signal=>{try {if(grouped&&child.pid)process.kill(-child.pid,signal);else child.kill(signal);}catch{}};
    const terminate=()=>{kill('SIGTERM');killTimer??=setTimeout(()=>kill('SIGKILL'),3000);};
    const timer = setTimeout(()=>{timedOut=true;terminate();},timeout);
    child.stdout.on('data', b=>{outputBytes+=b.length;if(outputBytes<=16e6)chunks.push(b);else {overflow=true;terminate();}});
    child.stderr.on('data',()=>{}); // Never echo raw npm/Git/service stderr into deployment logs.
    child.on('error',()=>{clearTimeout(timer);clearTimeout(killTimer);reject(new Error('Command could not start: '+command));});
    child.on('close',(code,signal)=>{clearTimeout(timer);clearTimeout(killTimer); if(code===0&&!overflow&&!timedOut) resolvePromise(Buffer.concat(chunks).toString('utf8')); else reject(Object.assign(new Error('Command failed: '+command+' (exit '+code+', signal '+signal+')'),{code}));});
    child.stdin.on('error',()=>{}); child.stdin.end(input);
  });
}
export async function treeSize(path) {
  let size = 0;
  for(const entry of await readdir(path,{withFileTypes:true})) {
    const p=join(path,entry.name); const stat=await lstat(p);
    size += entry.isDirectory() ? await treeSize(p) : stat.size;
  }
  return size;
}
export async function snapshotStatus(cfg) {
  return { deployment: await deploymentState(cfg), lastSuccessful: await successfulState(cfg) };
}
const commitPattern=/^[a-f0-9]{40}$/;
export async function successfulState(cfg) {
  const value=await json(join(cfg.state,'last-successful.json'));
  if(value&&(value.schema!==1||!commitPattern.test(value.commit)||typeof value.release!=='string'||
    !(value.release===cfg.app||dirname(value.release)===cfg.releases&&releasePattern.test(value.release.split('/').pop())))) throw new Error('Invalid last-successful deployment schema');
  return value;
}
export async function deploymentState(cfg) {
  const value=await json(join(cfg.state,'deployment.json'));
  const statuses=['running','activating','rolling_back','failed','success','no_update','rollback_success','rollback_failed','manual_recovery_success'];
  if(value&&(value.schema!==1||!/^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(value.runId||'')||!statuses.includes(value.status)||
    !Number.isFinite(Date.parse(value.startedAt))||value.previousCommit!==null&&!commitPattern.test(value.previousCommit||'')||
    value.targetCommit!==null&&value.targetCommit!==undefined&&!commitPattern.test(value.targetCommit))) throw new Error('Invalid deployment state schema; use frozen recovery');
  return value;
}
export function safeFailure(error) {
  const message=String(error?.message||'');
  const reasons=[
    [/Insufficient disk/,'insufficient_disk','Not enough free disk space for staging, backup and recovery.'],
    [/Working tree is not clean/,'dirty_working_tree','Reconcile local changes without resetting or deleting stash.'],
    [/Working tree changed/,'working_tree_changed','Working tree changed during staging; local changes were retained.'],
    [/Divergent Git history/,'divergent_history','Git history is divergent; reconcile it without a hard reset.'],
    [/compatibility review|cache path must be persistent/,'compatibility_review','Review the existing operational paths/service configuration before deployment.'],
    [/must be on master/,'wrong_branch','Production checkout must be on master.'],
    [/user\/working directory/,'service_compatibility','Review the existing systemd user and working directory.'],
    [/SHA-256|checksum|archive|Recovery file|recovery file/,'backup_integrity','Backup/recovery integrity validation failed.'],
    [/state schema|Invalid deployment state/,'invalid_state','Deployment state is invalid; use the frozen recovery command.'],
    [/Health check/,'health_failed','Bounded service/API/website health checks did not pass.'],
    [/interrupted/,'interrupted','Deployment was interrupted; inspect recovery status.'],
    [/Command failed|could not start/,'command_failed','A command failed; inspect the recorded stage and exit code.'],
    [/must run as|as flooapp|Ubuntu as flooapp/,'wrong_user','Run on Ubuntu as flooapp, not root.']
  ];
  const found=reasons.find(([regex])=>regex.test(message));
  return {code:found?.[1]||'operation_failed',message:found?.[2]||'Operation failed; inspect deployment state and recovery instructions.',
    ...(Number.isInteger(error?.code)?{exitCode:error.code}:{})};
}
