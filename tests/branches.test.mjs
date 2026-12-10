import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../mods/mttnb-status/branches.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from "[^"]+";\n/gm, '')
  .replace(/export (function|class) /g, '$1 ');
const { parseBranches } = vm.runInNewContext(`${code}\n;({ parseBranches })`, {});

test('local branches first with the checked-out one marked, then remote ones with no local twin', () => {
  const out = [
    'refs/heads/feature\tfeature\t ',
    'refs/remotes/origin/HEAD\torigin\t ',
    'refs/remotes/origin/main\torigin/main\t ',
    'refs/heads/main\tmain\t*',
    'refs/remotes/origin/fix/login\torigin/fix/login\t ',
    '',
  ].join('\n');
  assert.deepEqual(JSON.parse(JSON.stringify(parseBranches(out))), [
    { name: 'feature', remote: false, current: false },
    { name: 'main', remote: false, current: true },
    { name: 'origin/fix/login', remote: true, current: false },
  ]);
});
