import { mkdir, readFile, writeFile, readdir, rm, lstat, realpath, copyFile } from 'node:fs/promises';
import { join, resolve, dirname, relative, isAbsolute } from 'node:path';
import { backupPattern, privateDir, execute, digest, id, exists, json, inside, validateBuild } from './common.mjs';

const important = ['server/index.js','server/package-lock.json','server/node_modules/express/package.json','client/dist/index.html'];
export async function validateApplication(app) {
  for(const path of important) if(!(await lstat(join(app,path))).isFile()) throw new Error('Recovery file missing: '+path);
  await validateBuild(app);
}
export async function validateLinks(app) {
  async function visit(path) {
    for(const entry of await readdir(path,{withFileTypes:true})) {
      const p=join(path,entry.name);
      if(entry.isSymbolicLink()) {
        const target = await realpath(p);
        if(target !== app && !inside(app,target)) throw new Error('Archive contains an external symlink');
      } else if(entry.isDirectory()) await visit(p);
    }
  }
  await visit(app);
}
export async function createBackup(cfg, app, commit, state, run = execute) {
  await privateDir(cfg.backups); await validateApplication(app);
  const name='floo-production-auto-'+id()+'.tar.gz', file=join(cfg.backups,name);
  const temp=join(cfg.state,'backup-'+id()); await privateDir(temp);
  try {
    await run('tar',['-cf',join(temp,'application.tar'),'-C',app,'--exclude=./server/.env','--exclude=./server/.runtime','.']);
    const manifest={schema:1,application:'floo-production',commit,createdAt:new Date().toISOString(),
      deploymentState:state,applicationSha256:digest(await readFile(join(temp,'application.tar'))),operational:{}};
    await privateDir(join(temp,'recovery-only'));
    for(const [label,path] of [['environment',join(app,'server/.env')],['accessRequests',cfg.access]]) {
      if(!await exists(path)) throw new Error('Operational recovery file missing: '+label);
      const content=await readFile(path);
      if(label==='accessRequests' && !Array.isArray(JSON.parse(content))) throw new Error('Access request recovery file is invalid');
      const filename=label+'.snapshot';
      await writeFile(join(temp,'recovery-only',filename),content,{mode:0o600});
      manifest.operational[label]={path,filename,sha256:digest(content)};
    }
    await writeFile(join(temp,'manifest.json'),JSON.stringify(manifest),{mode:0o600});
    await run('tar',['-czf',file,'-C',temp,'manifest.json','application.tar','recovery-only/environment.snapshot','recovery-only/accessRequests.snapshot']);
    await writeFile(file+'.sha256',digest(await readFile(file))+'\n',{mode:0o600});
    // umask alone is not sufficient when this module is called from a different context.
    const { chmod }=await import('node:fs/promises'); await chmod(file,0o600); await chmod(file+'.sha256',0o600);
    await validateBackup(cfg,file,run);
    return file;
  } finally { await rm(temp,{recursive:true,force:true}); }
}
export async function validateBackup(cfg,file,run=execute) {
  if(dirname(resolve(file))!==resolve(cfg.backups) || !backupPattern.test(file.split('/').pop())) throw new Error('Invalid managed backup path');
  if(!(await lstat(file)).isFile() || (await lstat(file)).isSymbolicLink()) throw new Error('Backup must be a regular file');
  const expected=(await readFile(file+'.sha256','utf8')).trim();
  if(!/^[a-f0-9]{64}$/.test(expected) || digest(await readFile(file))!==expected) throw new Error('Backup SHA-256 mismatch');
  const names=(await run('tar',['-tzf',file])).trim().split('\n');
  const allowed=['manifest.json','application.tar','recovery-only/environment.snapshot','recovery-only/accessRequests.snapshot'];
  if(names.length!==allowed.length || names.some(n=>!allowed.includes(n))) throw new Error('Invalid backup archive members');
  const manifest=JSON.parse(await run('tar',['-xOzf',file,'manifest.json']));
  if(manifest.schema!==1 || manifest.application!=='floo-production' || !/^[a-f0-9]{40}$/.test(manifest.commit)) throw new Error('Unsupported recovery manifest');
  const temp=join(cfg.state,'validate-'+id()); await privateDir(temp);
  try {
    // Extract fixed members as bytes; never trust archive paths/symlinks for outer extraction.
    await run('tar',['-xzf',file,'-C',temp,'application.tar']);
    if(!(await lstat(join(temp,'application.tar'))).isFile() || (await lstat(join(temp,'application.tar'))).isSymbolicLink()) throw new Error('Invalid inner archive');
    if(digest(await readFile(join(temp,'application.tar')))!==manifest.applicationSha256) throw new Error('Application archive checksum mismatch');
    const entries=(await run('tar',['-tf',join(temp,'application.tar')])).trim().split('\n').map(n=>n.replace(/^\.\//,''));
    if(entries.some(n=>isAbsolute(n)||n.split('/').includes('..')||['server/.env','server/.runtime'].some(x=>n===x||n.startsWith(x+'/')))) throw new Error('Unsafe application archive paths');
    for(const member of important) if(!entries.includes(member)) throw new Error('Recovery archive is incomplete: '+member);
    for(const label of ['environment','accessRequests']) {
      const saved=manifest.operational?.[label];
      if(!saved || saved.filename!==label+'.snapshot') throw new Error('Missing operational recovery snapshot');
      const raw=await run('tar',['-xOzf',file,'recovery-only/'+saved.filename]);
      if(digest(Buffer.from(raw))!==saved.sha256) throw new Error('Operational snapshot checksum mismatch');
    }
    return manifest;
  } finally { await rm(temp,{recursive:true,force:true}); }
}
export async function restoreApplication(cfg,file,destination,run=execute) {
  const manifest=await validateBackup(cfg,file,run);
  if(!inside(cfg.releases,destination)||await exists(destination)) throw new Error('Unsafe restore destination');
  const temp=join(cfg.state,'restore-'+id()); await privateDir(temp);
  await mkdir(destination,{mode:0o700});
  try {
    await run('tar',['-xzf',file,'-C',temp,'application.tar']);
    await run('tar',['-xf',join(temp,'application.tar'),'-C',destination,'--no-same-owner']);
    await validateLinks(destination); await validateApplication(destination);
    return manifest;
  } finally { await rm(temp,{recursive:true,force:true}); }
}
export async function cleanupBackups(cfg,protectedFiles,run=execute) {
  const keep=Math.max(14,Number(cfg.keep)||14);
  const files=(await readdir(cfg.backups)).filter(n=>backupPattern.test(n)).sort().reverse();
  const retained=new Set([...files.slice(0,keep),...protectedFiles.filter(Boolean).map(p=>p.split('/').pop())]);
  const removed=[];
  for(const name of files) {
    if(retained.has(name)) continue;
    const file=join(cfg.backups,name);
    // Only delete authenticated-format auto backups; manual/unknown/corrupt files remain for review.
    try { await validateBackup(cfg,file,run); } catch { continue; }
    await rm(file); await rm(file+'.sha256',{force:true}); removed.push(name);
  }
  return removed;
}
