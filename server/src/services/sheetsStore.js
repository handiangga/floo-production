import { mkdir, readFile, writeFile, rename, rm, stat, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// All workers on one host must share this directory (not an NFS/distributed lock).
export class SheetsStore {
  constructor(root) { this.root = root; }
  path(key) {
    if (!/^[a-zA-Z0-9_-]+$/.test(key)) throw new Error('Invalid internal storage key');
    return join(this.root, key + '.json');
  }
  async read(key) {
    try { return JSON.parse(await readFile(this.path(key), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async write(key, data) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const target = this.path(key), temp = target + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      await rename(temp, target);
    } finally { await rm(temp, { force: true }); }
  }
  async locked(key, fn, timeoutMs = 40000) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const path = this.path(key) + '.lock';
    const owner = `owner-${process.pid}-${randomUUID()}.json`;
    const started = Date.now();
    while (true) {
      if (Date.now() - started > timeoutMs) {
        const failure = new Error('Sheets storage busy'); failure.code = 'SYNC_BUSY'; throw failure;
      }
      try { await mkdir(path, { mode: 0o700 }); break; }
      catch (error) {
        // Windows can briefly return EPERM while another worker's empty lock is being removed.
        if (error.code !== 'EEXIST' && !(process.platform === 'win32' && error.code === 'EPERM')) throw error;
        let dead = false, previousOwner;
        try {
          previousOwner = (await readdir(path)).find(name => /^owner-.*\.json$/.test(name));
          const { pid } = JSON.parse(await readFile(join(path, previousOwner || 'missing'), 'utf8'));
          try { process.kill(pid, 0); } catch (e) { dead = e.code === 'ESRCH'; }
        } catch {
          try { dead = Date.now() - (await stat(path)).mtimeMs > 60000; } catch {}
        }
        if (dead) {
          // Claim the unique old owner file; another cleaner can never target a new owner's file.
          const abandoned = path + '.' + randomUUID() + '.tmp';
          try {
            if (previousOwner) await rename(join(path, previousOwner), abandoned);
            await rmdir(path); // Only remove an empty lock; never recursively delete a new owner.
          } catch {}
          await rm(abandoned, { force: true });
          await delay(25);
          continue;
        }
        await delay(25);
      }
    }
    try {
      await writeFile(join(path, owner), JSON.stringify({ pid: process.pid }), { mode: 0o600 });
      return await fn();
    } finally {
      await rm(join(path, owner), { force: true });
      await rmdir(path).catch(error => { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; });
    }
  }
}
