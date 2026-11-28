import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuth } from '../lib/auth.js';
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

test('about five wrong passcodes per minute per IP are allowed', () => {
  const auth = createAuth({
    secret: 'test-secret',
    passcode: 'correct',
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal(auth.checkPasscode('nope', '203.0.113.5').limited, false);
  }
  assert.equal(auth.checkPasscode('nope', '203.0.113.5').limited, true);
  assert.equal(auth.checkPasscode('correct', '203.0.113.5').limited, true);
  assert.equal(auth.checkPasscode('correct', '203.0.113.9').ok, true);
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
