import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolveConfig } from '../lib/config.js';
import { SHEETS_SCOPE } from '../lib/sheets.js';
import { parseGrid } from '../lib/parse.js';
import { sampleGrid } from '../lib/sample.js';

test('a real sheet refuses to start without the passcode, secret, and Google key', () => {
  const result = resolveConfig({
    DEMO_MODE: '0',
    SHEET_ID: '1oexampleSheetIdValue0001',
    DEMO_SNAPSHOT_AT: '2026-11-25T07:50:00-08:00',
    APP_PASSCODE: '',
    SESSION_SECRET: '',
    GOOGLE_SERVICE_ACCOUNT_JSON: '',
  });
  assert.equal(result.ok, false);
  assert.equal(result.demo, false);
  assert.equal(result.open, false);
  assert.equal(result.snapshotAt, '');
  assert.deepEqual(result.missing, ['SESSION_SECRET', 'APP_PASSCODE', 'GOOGLE_SERVICE_ACCOUNT_JSON']);
});

test('explicit demo mode overrides a configured sheet and applies the sample timestamp', () => {
  const open = resolveConfig({
    DEMO_MODE: '1',
    SHEET_ID: 'exampleSheetId',
    DEMO_SNAPSHOT_AT: '2026-11-25T07:50:00-08:00',
  });
  assert.equal(open.ok, true);
  assert.equal(open.demo, true);
  assert.equal(open.open, true);
  assert.equal(open.sheetId, '');
  assert.equal(open.snapshotAt, '2026-11-25T07:50:00-08:00');
  assert.equal(parseGrid(sampleGrid(open.snapshotAt)).lastUpdated, '2026-11-25T07:50:00-08:00');

  const gated = resolveConfig({ DEMO_MODE: '1', APP_PASSCODE: 'secret-pass', SESSION_SECRET: 'long-secret' });
  assert.equal(gated.ok, true);
  assert.equal(gated.open, false);
});

test('demo without a session secret still needs one when a passcode is set', () => {
  const result = resolveConfig({ DEMO_MODE: '1', APP_PASSCODE: 'secret-pass' });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['SESSION_SECRET']);
});

test('sheets scope is read-only and secrets are not logged', () => {
  assert.equal(SHEETS_SCOPE, 'https://www.googleapis.com/auth/spreadsheets.readonly');
  const sheets = readFileSync(new URL('../lib/sheets.js', import.meta.url), 'utf8');
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const auth = readFileSync(new URL('../lib/auth.js', import.meta.url), 'utf8');
  assert.equal(sheets.includes('console.'), false);
  assert.equal(server.includes('GOOGLE_SERVICE_ACCOUNT_JSON}'), false);
  assert.match(auth, /timingSafeEqual/);
  assert.equal(server.includes('private, no-store'), true);
});

test('demo without a passcode serves sample orders even when a sheet ID is set', async (t) => {
  const previous = {
    DEMO_MODE: process.env.DEMO_MODE,
    APP_PASSCODE: process.env.APP_PASSCODE,
    SESSION_SECRET: process.env.SESSION_SECRET,
    SHEET_ID: process.env.SHEET_ID,
    GOOGLE_SERVICE_ACCOUNT_JSON: process.env.GOOGLE_SERVICE_ACCOUNT_JSON,
  };
  process.env.DEMO_MODE = '1';
  delete process.env.APP_PASSCODE;
  delete process.env.SESSION_SECRET;
  process.env.SHEET_ID = 'exampleSheetId';
  delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const { createServer } = await import(`../server.js?gate=open`);
  const server = createServer();
  await new Promise((resolve) => server.listen(0, 'localhost', resolve));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  const response = await fetch(`http://localhost:${port}/api/board`);
  assert.notEqual(response.status, 503);
  assert.equal(response.status, 200);
  const board = await response.json();
  assert.equal(board.gate, false);
  assert.ok(board.ros.some(({ ro }) => ro === '900101'));
});
