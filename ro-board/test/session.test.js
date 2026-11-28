import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';

process.env.NODE_ENV = 'production';
process.env.DEMO_MODE = '1';
process.env.SESSION_SECRET = randomBytes(32).toString('hex');

async function startBoard(t, passcode, name) {
  process.env.APP_PASSCODE = passcode;
  const { createServer } = await import(`../server.js?case=${name}`);
  const server = createServer();
  await new Promise((resolve) => server.listen(0, 'localhost', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://localhost:${server.address().port}`;
}

async function signIn(base, passcode) {
  const response = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  assert.equal(response.status, 200);
  return response.headers.getSetCookie()[0].split(';')[0];
}

test('logout expires the session cookie whether the request is authenticated or not', async (t) => {
  const passcode = 'test-logout';
  const base = await startBoard(t, passcode, 'logout');
  const session = await signIn(base, passcode);

  for (const cookie of [session, 'ro_session=invalid', '']) {
    const response = await fetch(`${base}/api/logout`, {
      method: 'POST',
      headers: cookie ? { cookie } : {},
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    const [cleared] = response.headers.getSetCookie();
    assert.match(cleared, /^ro_session=; /);
    assert.match(cleared, /; Path=\//);
    assert.match(cleared, /; Max-Age=0/);
    assert.match(cleared, /; Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
  }
});

test('changing APP_PASSCODE invalidates old sessions with the same signing secret', async (t) => {
  const before = await startBoard(t, 'test-original', 'before-passcode-change');
  const previous = await signIn(before, 'test-original');
  assert.equal((await fetch(`${before}/api/board`, { headers: { cookie: previous } })).status, 200);

  const after = await startBoard(t, 'test-replacement', 'after-passcode-change');
  assert.equal((await fetch(`${after}/api/board`, { headers: { cookie: previous } })).status, 401);
  const current = await signIn(after, 'test-replacement');
  assert.equal((await fetch(`${after}/api/board`, { headers: { cookie: current } })).status, 200);
});
