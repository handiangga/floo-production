import { mkdir, writeFile, readFile, rename, rm, lstat, realpath, readdir, chmod } from 'node:fs/promises';
import { resolve, join, dirname, relative, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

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
    const child = spawn(command,args,{cwd,env,stdio:['pipe','pipe','pipe']});
    let output = '', errorOutput = '';
    const timer = setTimeout(()=>child.kill('SIGTERM'),timeout);
    child.stdout.on('data', b=>{ if(output.length < 4e6) output += b; });
    child.stderr.on('data', b=>{ if(errorOutput.length < 4e6) errorOutput += b; });
    child.on('error',()=>{clearTimeout(timer);reject(new Error('Command could not start: '+command));});
    child.on('close',(code,signal)=>{clearTimeout(timer); if(code===0) resolvePromise(output); else reject(Object.assign(new Error('Command failed: '+command+' (exit '+code+', signal '+signal+')'),{code}));});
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
  return { deployment: await json(join(cfg.state,'deployment.json')), lastSuccessful: await json(join(cfg.state,'last-successful.json')) };
}
