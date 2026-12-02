import { readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
async function files(path) {
  const entries = await readdir(path, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(resolve(path, entry.name))
    : entry.name.endsWith('.js') ? [resolve(path, entry.name)] : []))).flat();
}
const targets = [resolve(root, 'index.js'), ...await files(resolve(root, 'src')), ...await files(resolve(root, 'scripts'))];
for (const path of targets) execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' });
console.log(`Syntax OK: ${targets.length} backend files (plain Node.js, no transpilation).`);
