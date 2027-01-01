import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { renderPage } from '../src/page.js';

test('a changed file gets a new address, and the others keep theirs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hr-'));
  const write = (name, body) => writeFileSync(join(dir, name), body);
  const addresses = () => renderPage(pathToFileURL(`${dir}/`)).match(/[\w-]+\.(js|css)\?v=\w{12}/g);
  try {
    mkdirSync(join(dir, 'fonts'));
    write('index.html', '<head><link href="a.css"><link href="icon.svg"></head><script src="app.js"></script><script src="gone.js"></script>');
    write('a.css', 'a'); write('app.js', 'b'); write('leave.js', 'c');
    const before = addresses();
    assert.deepEqual(before.map((a) => a.split('?')[0]), ['a.css', 'app.js', 'leave.js', 'app.js']);
    write('leave.js', 'changed');
    const after = addresses();
    assert.deepEqual(after.map((a, i) => a === before[i]), [true, true, false, true]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('the page is always checked again, and every script it names exists', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/`;
  const res = await fetch(base);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  const scripts = [...new Set((await res.text()).match(/[\w-]+\.js\?v=\w{12}/g))];
  assert.ok(scripts.some((s) => s.startsWith('app.js')) && scripts.some((s) => s.startsWith('leave.js')));
  for (const script of scripts) assert.equal((await fetch(base + script)).status, 200, script);
});
