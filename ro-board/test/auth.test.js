import assert from 'node:assert/strict';
import test from 'node:test';
import { clientAddress, createAuth } from '../lib/auth.js';
import { normalizeSheetId, sheetRange } from '../lib/sheets.js';

const address = (...octets) => octets.join('.');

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

test('five wrong passcodes per minute per client are allowed', async () => {
  const auth = createAuth({
    secret: 'test-secret',
    passcode: 'correct',
    failDelayMs: 0,
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await auth.checkPasscode('nope', 'client-a')).limited, false);
  }
  assert.equal((await auth.checkPasscode('nope', 'client-a')).limited, true);
  assert.equal((await auth.checkPasscode('correct', 'client-a')).limited, true);
  assert.equal((await auth.checkPasscode('correct', 'client-b')).ok, true);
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
  const forwardedClient = address(198, 51, 100, 10);
  const directClient = address(203, 0, 113, 50);
  const otherClient = address(203, 0, 113, 7);
  const plain = clientAddress({
    'x-forwarded-for': [address(203, 0, 113, 61), forwardedClient, address(104, 23, 160, 178)].join(', '),
  }, address(10, 0, 0, 4));
  const rotatedEdge = clientAddress({
    'x-forwarded-for': [address(192, 0, 2, 4), forwardedClient, address(104, 23, 200, 9)].join(', '),
  }, address(10, 9, 9, 9));
  assert.equal(plain, forwardedClient);
  assert.equal(rotatedEdge, plain);
  assert.equal(
    clientAddress({
      'cf-connecting-ip': [directClient, address(10, 9, 9, 9)].join(', '),
      'x-forwarded-for': [address(198, 51, 100, 9), address(104, 23, 1, 1)].join(', '),
    }),
    directClient,
  );
  assert.equal(clientAddress({ 'true-client-ip': forwardedClient }), forwardedClient);
  assert.equal(clientAddress({
    'cf-connecting-ip': address(104, 28, 4, 20),
    'x-forwarded-for': [directClient, address(10, 1, 0, 1), address(104, 28, 9, 9)].join(', '),
  }), directClient);
  assert.equal(clientAddress({ 'x-forwarded-for': otherClient }), otherClient);
  const mappedLoopback = `::ffff:${address(127, 0, 0, 1)}`;
  assert.equal(clientAddress({}, mappedLoopback), mappedLoopback);
  assert.equal(clientAddress({
    'cf-connecting-ip': 'test:invalid-address',
    'x-forwarded-for': otherClient,
  }), otherClient);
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
    const result = await auth.checkPasscode('nope', `client-${attempt}`);
    assert.equal(result.limited, false, String(attempt));
  }
  const locked = await auth.checkPasscode('p@ss!word', 'new-client');
  assert.equal(locked.ok, false);
  assert.equal(locked.limited, true);
  assert.equal(locked.scope, 'global');
  clock += 15 * 60 * 1000;
  assert.equal((await auth.checkPasscode('p@ss!word', 'new-client')).ok, true);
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
