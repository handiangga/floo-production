import { readFile, writeFile, rename, rm, chmod } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

export async function saveLocalRefreshToken(path, token) {
  const original = await readFile(path, 'utf8');
  const content = original.split(/\r?\n/).filter(line => !/^\s*(?:export\s+)?GOOGLE_REFRESH_TOKEN\s*=/.test(line)).join('\n').trimEnd()
    + '\nGOOGLE_REFRESH_TOKEN=' + JSON.stringify(token) + '\n';
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, content, { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
    await chmod(path, 0o600);
  } finally { await rm(temp, { force: true }); }
}
