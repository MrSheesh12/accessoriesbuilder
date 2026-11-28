import assert from 'node:assert/strict';
import test from 'node:test';
import { clientAddress, createAuth, maskAddress } from '../lib/auth.js';
import { normalizeSheetId, sheetRange } from '../lib/sheets.js';

test('session cookie lasts until it expires and rejects tampering', () => {
  let clock = Date.parse('2026-11-27T12:00:00Z');
  const auth = createAuth({
    secret: 'test-secret',
    passcode: 'correct',
    now: () => clock,
  });
  const token = auth.signSession();
  assert.equal(auth.verifySession(token), true);
  const [body, sig] = token.split('.');
  assert.equal(auth.verifySession(`${body}.${sig.slice(0, -1)}x`), false);
  assert.equal(auth.verifySession('not-a-token'), false);
  assert.equal(auth.verifySession(''), false);
  clock += 1;
  const fresh = auth.signSession();
  assert.equal(auth.verifySession(fresh), true);
  clock += 30 * 24 * 60 * 60 * 1000 + 1000;
  assert.equal(auth.verifySession(fresh), false);
  assert.equal(auth.verifySession(auth.signSession(clock - 1000)), false);
});

test('about five wrong passcodes per minute per IP are allowed', async () => {
  const auth = createAuth({
    secret: 'test-secret',
    passcode: 'correct',
    failDelayMs: 0,
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await auth.checkPasscode('nope', '203.0.113.5')).limited, false);
  }
  assert.equal((await auth.checkPasscode('nope', '203.0.113.5')).limited, true);
  assert.equal((await auth.checkPasscode('correct', '203.0.113.5')).limited, true);
  assert.equal((await auth.checkPasscode('correct', '203.0.113.9')).ok, true);
});

test('symbols survive a timing-safe UTF-8 compare and a failed login waits', async () => {
  const waits = [];
  const auth = createAuth({
    secret: 'test-secret',
    passcode: '  caf\u00e9!  ',
    failDelayMs: 300,
    delay: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  const wrong = await auth.checkPasscode('cafe!', 'client');
  assert.equal(wrong.ok, false);
  assert.deepEqual(waits, [300]);
  const spaced = await auth.checkPasscode(' caf\u00e9! ', 'client');
  assert.equal(spaced.ok, true);
  assert.deepEqual(waits, [300]);
  const decomposed = await auth.checkPasscode('cafe\u0301!', 'other');
  assert.equal(decomposed.ok, false);
});

test('the client key prefers CF-Connecting-IP and ignores a rotating edge hop', () => {
  const plain = clientAddress({
    'x-forwarded-for': '203.0.113.61, 198.51.100.10, 104.23.160.178',
  }, '10.0.0.4');
  const rotatedEdge = clientAddress({
    'x-forwarded-for': '1.2.3.4, 198.51.100.10, 104.23.200.9',
  }, '10.9.9.9');
  assert.equal(plain, '198.51.100.10');
  assert.equal(rotatedEdge, plain);
  assert.equal(
    clientAddress({
      'cf-connecting-ip': '203.0.113.50, 10.9.9.9',
      'x-forwarded-for': '198.51.100.9, 104.23.1.1',
    }),
    '203.0.113.50',
  );
  assert.equal(clientAddress({ 'true-client-ip': '198.51.100.20' }), '198.51.100.20');
  assert.equal(clientAddress({
    'cf-connecting-ip': '104.28.4.20',
    'x-forwarded-for': '203.0.113.50, 10.1.0.1, 104.28.9.9',
  }), '203.0.113.50');
  assert.equal(clientAddress({ 'x-forwarded-for': '203.0.113.7' }), '203.0.113.7');
  assert.equal(clientAddress({}, '::ffff:127.0.0.1'), '::ffff:127.0.0.1');
  const masked = maskAddress('203.0.113.50');
  assert.match(masked, /^203\.0…[0-9a-f]{8}$/);
  assert.equal(masked.includes('113'), false);
  assert.equal(masked.includes('203.0.113.50'), false);
});

test('rotating client keys still trip the global failure cap', async () => {
  let clock = 1_000;
  const auth = createAuth({
    secret: 'test-secret',
    passcode: 'p@ss!word',
    now: () => clock,
    failDelayMs: 0,
  });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await auth.checkPasscode('nope', `198.51.100.${attempt}`);
    assert.equal(result.limited, false, String(attempt));
  }
  const locked = await auth.checkPasscode('p@ss!word', '203.0.113.77');
  assert.equal(locked.ok, false);
  assert.equal(locked.limited, true);
  assert.equal(locked.scope, 'global');
  clock += 15 * 60 * 1000;
  assert.equal((await auth.checkPasscode('p@ss!word', '203.0.113.77')).ok, true);
});

test('sheet ranges stay read-only and ids can come from a sheet url', () => {
  assert.equal(sheetRange('RO Board'), "'RO Board'!A:ZZ");
  assert.equal(sheetRange("O'Brien"), "'O''Brien'!A:ZZ");
  assert.equal(sheetRange(''), "'RO Board'!A:ZZ");
  assert.equal(
    normalizeSheetId('https://docs.google.com/spreadsheets/d/abc123_XYZ-long/edit#gid=0'),
    'abc123_XYZ-long',
  );
  assert.equal(normalizeSheetId('abc123_XYZ-long'), 'abc123_XYZ-long');
});
