import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DEMO_MODE = '1';
process.env.APP_PASSCODE = 'p@ss!word';
process.env.SESSION_SECRET = 'test-secret-test-secret';
process.env.LOGIN_FAIL_DELAY_MS = '0';
process.env.SHEET_TAB = '';
delete process.env.SHEET_ID;
delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

const { createServer } = await import('../server.js?case=login-global');
const address = (...octets) => octets.join('.');

function login(base, passcode, headers = {}) {
  return fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ passcode }),
  });
}

test('rotating X-Forwarded-For hops hit the global cap and an open session still loads', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address();
  const base = `http://localhost:${port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const opened = await login(base, 'p@ss!word', { 'cf-connecting-ip': address(203, 0, 113, 10) });
  assert.equal(opened.status, 200);
  const cookie = opened.headers.getSetCookie()[0].split(';')[0];

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const response = await login(base, 'nope!', {
      'x-forwarded-for': [address(203, 0, 113, attempt), address(10, 1, attempt, 1), address(10, 2, attempt, 2)].join(', '),
      'cf-connecting-ip': address(198, 51, 100, attempt),
      'true-client-ip': address(192, 0, 2, attempt),
    });
    assert.equal(response.status, 401, String(attempt));
  }
  const locked = await login(base, 'p@ss!word', {
    'x-forwarded-for': [address(203, 0, 113, 200), address(10, 9, 9, 9)].join(', '),
    'cf-connecting-ip': address(198, 51, 100, 200),
  });
  assert.equal(locked.status, 429);
  assert.deepEqual(await locked.json(), { error: 'rate_limited' });
  const board = await fetch(`${base}/api/board`, { headers: { cookie } });
  assert.equal(board.status, 200);
  assert.equal((await board.json()).ros.length > 0, true);
});
