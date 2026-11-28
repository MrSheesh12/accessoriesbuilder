import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DEMO_MODE = '1';
process.env.APP_PASSCODE = 'test-pass';
process.env.SESSION_SECRET = 'test-secret-test-secret';
process.env.LOGIN_FAIL_DELAY_MS = '0';
process.env.SHEET_TAB = '';
delete process.env.SHEET_ID;
delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
delete process.env.SHOW_GROSS;

const { createServer } = await import(`../server.js?case=server`);

test('health, passcode, and cached board stay private', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address();
  const base = `http://localhost:${port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const health = await fetch(`${base}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });

  const locked = await fetch(`${base}/api/board`);
  assert.equal(locked.status, 401);

  const wrong = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: 'nope' }),
  });
  assert.equal(wrong.status, 401);

  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode: 'test-pass' }),
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.getSetCookie()[0];
  assert.match(setCookie, /ro_session=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Max-Age=2592000/);
  assert.match(setCookie, /Secure/i);
  const wrongCookies = wrong.headers.getSetCookie();
  assert.equal(wrongCookies.some((value) => value.startsWith('ro_session=')), false);
  assert.equal(wrongCookies.some((value) => value.startsWith('ro_login=')), true);
  const cookie = setCookie.split(';')[0];

  const first = await fetch(`${base}/api/board`, { headers: { cookie } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  const board = await first.json();
  assert.equal(board.fromCache, false);
  assert.equal(board.stale, true);
  assert.equal(board.ros.find((ro) => ro.ro === '900101').tech, 'Randy');
  const encoded = JSON.stringify(board);
  for (const key of ['partsTotal', 'estGross', 'laborTotal', 'laborAmount', 'partsAmount']) {
    assert.equal(encoded.includes(`"${key}"`), false, key);
  }
  assert.equal(board.showGross, false);
  assert.equal(board.gate, true);
  assert.equal(board.ros.find((ro) => ro.ro === '900102').roTotal, null);

  const second = await fetch(`${base}/api/board`, { headers: { cookie } });
  assert.equal((await second.json()).fromCache, true);
  const refreshed = await fetch(`${base}/api/board?refresh=1`, { headers: { cookie } });
  assert.equal((await refreshed.json()).fromCache, false);

  process.env.RO_BOARD_BUILD = 'abc123test';
  const worker = await fetch(`${base}/sw.js`);
  const workerText = await worker.text();
  assert.equal(workerText.includes('self.RO_BOARD_BUILD="abc123test"'), true);
  assert.equal(workerText.includes('networkThenData'), false);
  assert.equal(workerText.includes('ro-board-data'), false);
  assert.equal(workerText.indexOf("startsWith('/api/')") < workerText.indexOf('respondWith'), true);

  const page = await fetch(base);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /RO Board/);
  assert.match(html, /noindex/);
  assert.match(page.headers.get('x-robots-tag'), /noindex/);

  const hidden = await fetch(`${base}/private-page`, { redirect: 'manual' });
  assert.equal(hidden.status, 302);
  assert.equal(hidden.headers.get('location'), '/');

  const logout = await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie } });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.getSetCookie()[0], /Max-Age=0/);
  const replay = await fetch(`${base}/api/board`, { headers: { cookie } });
  assert.equal(replay.status, 200);

  const forwardedFor = [[203, 0, 113, 8].join('.'), [10, 0, 0, 1].join('.')].join(', ');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const guess = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': forwardedFor },
      body: JSON.stringify({ passcode: 'nope' }),
    });
    assert.equal(guess.status, 401);
  }
  const blocked = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': forwardedFor },
    body: JSON.stringify({ passcode: 'nope' }),
  });
  assert.equal(blocked.status, 429);
  const otherIp = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': [203, 0, 113, 7].join('.') },
    body: JSON.stringify({ passcode: 'nope' }),
  });
  assert.equal(otherIp.status, 401);
});
