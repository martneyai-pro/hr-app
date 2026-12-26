import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const CODE = 'a-long-setup-code';
const ACCOUNT = { email: 'boss@example.com', password: 'test-password' };

/** Starts an app and returns a call function. Uses node:http, since fetch cannot change the Host header. */
async function start(t, options) {
  const db = openDb(':memory:');
  const server = createApp(db, options).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  return (method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const req = request({ port: server.address().port, host: '127.0.0.1', method, path: `/api${path}`, agent: false,
      headers: { 'Content-Type': 'application/json', ...headers } }, async (res) => {
      let raw = '';
      for await (const chunk of res) raw += chunk;
      resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null, cookie: res.headers['set-cookie']?.[0] });
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

test('without a setup code, the first account cannot be made through a proxy', async (t) => {
  const call = await start(t);
  for (const headers of [{ host: 'hr.example.com' }, { host: 'localhost.example.com' }, { 'x-forwarded-for': '203.0.113.5' }, { forwarded: 'for=203.0.113.5' }]) {
    assert.equal((await call('POST', '/setup', ACCOUNT, headers)).status, 403, JSON.stringify(headers));
  }
  assert.equal((await call('POST', '/setup', ACCOUNT, { host: 'localhost:3000' })).status, 201);
  const hosted = await start(t, { trustProxy: 1 });
  assert.equal((await hosted('POST', '/setup', ACCOUNT)).status, 403);
});

test('the setup code allows the first account, and only once', async (t) => {
  const call = await start(t, { trustProxy: 1, setupCode: CODE });
  const headers = { host: 'hr.example.com', 'x-forwarded-for': '203.0.113.5' };
  assert.equal((await call('GET', '/session', undefined, headers)).body.setupCode, true);
  for (const code of [undefined, '', 'wrong', 5]) assert.equal((await call('POST', '/setup', { ...ACCOUNT, code }, headers)).status, 403);
  assert.equal((await call('POST', '/setup', { ...ACCOUNT, code: CODE }, headers)).status, 201);
  assert.equal((await call('POST', '/setup', { ...ACCOUNT, code: CODE }, headers)).status, 409);
  assert.deepEqual((await call('GET', '/session', undefined, headers)).body, { user: null, setup: false, setupCode: false });
});

test('guessing the setup code is limited', async (t) => {
  const call = await start(t, { trustProxy: 1, setupCode: CODE });
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/setup', { ...ACCOUNT, code: 'wrong' })).status, 403);
  assert.equal((await call('POST', '/setup', { ...ACCOUNT, code: CODE })).status, 429);
});

test('cookies are HTTPS-only behind a proxy', async (t) => {
  const hosted = await start(t, { trustProxy: 1, setupCode: CODE });
  assert.match((await hosted('POST', '/setup', { ...ACCOUNT, code: CODE })).cookie, /; Secure/);
  const local = await start(t);
  assert.doesNotMatch((await local('POST', '/setup', ACCOUNT)).cookie, /Secure/);
});

test('the sign-in limit follows the visitor behind a proxy', async (t) => {
  const call = await start(t, { trustProxy: 1, setupCode: CODE });
  await call('POST', '/setup', { ...ACCOUNT, code: CODE });
  // The proxy adds the last address; anything before it was sent by the visitor and may be fake.
  const login = (password, from) => call('POST', '/login', { ...ACCOUNT, password }, { 'x-forwarded-for': from });
  for (let i = 0; i < 10; i++) assert.equal((await login('wrong', `10.0.0.${i}, 203.0.113.5`)).status, 401);
  assert.equal((await login(ACCOUNT.password, '203.0.113.5')).status, 429);
  assert.equal((await login(ACCOUNT.password, '198.51.100.7')).status, 204);
});

test('invalid hosting settings stop the app from starting', () => {
  const db = openDb(':memory:');
  for (const trustProxy of [NaN, -1, 1.5]) assert.throws(() => createApp(db, { trustProxy }), /TRUST_PROXY/);
  assert.throws(() => createApp(db, { setupCode: 'short' }), /SETUP_CODE/);
});
