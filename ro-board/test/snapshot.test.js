import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import test from 'node:test';

test('invalid sheet headers preserve the last good snapshot and cached staleness follows the clock', async (t) => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  Object.assign(process.env, {
    NODE_ENV: 'production',
    DEMO_MODE: '0',
    SHEET_ID: 'exampleSheetId',
    APP_PASSCODE: randomUUID(),
    SESSION_SECRET: randomUUID(),
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'sheets@example.test', private_key: privateKey }),
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T07:29:00-08:00') });

  const previousUpdate = '2026-11-28T07:35:00-08:00';
  const nextUpdate = '2026-11-30T07:31:00-08:00';
  let values = [['last_updated', previousUpdate], ['line_no'], ['1']];
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const host = new URL(url).hostname;
    if (host === 'oauth2.googleapis.com') return Response.json({ access_token: randomUUID() });
    assert.equal(host, 'sheets.googleapis.com');
    reads += 1;
    return Response.json({ values });
  });

  const { loadBoard } = await import('../server.js');
  await assert.rejects(loadBoard(false), { code: 'sheet_headers_invalid' });

  values = [['last_updated', previousUpdate], [' RO '], ['900110']];
  const first = await loadBoard(false);
  assert.equal(first.stale, false);
  assert.equal(first.fromCache, false);
  assert.deepEqual(first.ros.map(({ ro }) => ro), ['900110']);
  assert.equal(reads, 2);

  t.mock.timers.setTime(Date.parse(nextUpdate));
  const cached = await loadBoard(false);
  assert.equal(cached.stale, true);
  assert.equal(cached.fromCache, true);
  assert.equal(cached.fetchedAt, first.fetchedAt);
  assert.equal(reads, 2);

  values = [['last_updated', nextUpdate], ['line_no'], ['1']];
  const fallback = await loadBoard(true);
  assert.equal(fallback.stale, true);
  assert.equal(fallback.fromCache, true);
  assert.equal(fallback.lastUpdated, previousUpdate);
  assert.equal(fallback.fetchedAt, first.fetchedAt);
  assert.deepEqual(fallback.ros, first.ros);
  assert.match(fallback.loadWarning, /Could not refresh the sheet/);
  assert.equal(reads, 3);

  values = [['last_updated', nextUpdate], ['ro']];
  const empty = await loadBoard(true);
  assert.equal(empty.stale, false);
  assert.equal(empty.fromCache, false);
  assert.equal(empty.loadWarning, '');
  assert.deepEqual(empty.ros, []);
});
