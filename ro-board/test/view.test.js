import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { flagLabel, parseGrid } from '../lib/parse.js';
import { sampleGrid } from '../lib/sample.js';
import {
  displayCustomer,
  displayDash,
  displayVehicle,
  emptyMessage,
  filterBoard,
  isPaymentCheckOld,
  isSnapshotStale,
  matchesSearch,
  partialPaymentNote,
} from '../public/view.js';

const board = parseGrid(sampleGrid());

test('each flag narrows the list, and combining flags narrows it further', () => {
  const flags = [...new Set(board.ros.flatMap((ro) => ro.flags))];
  for (const flag of flags) {
    const matched = filterBoard(board.ros, { flags: [flag] });
    assert.ok(matched.length > 0, flag);
    assert.ok(matched.every((ro) => ro.flags.includes(flag)));
  }
  const both = filterBoard(board.ros, { flags: ['wrong_labor_type', 'no_prices'] });
  assert.deepEqual(both.map((ro) => ro.ro), ['930951']);
  assert.equal(filterBoard(board.ros, { flags: [] }).length, board.ros.length);
  assert.equal(flagLabel('placeholder_customer'), 'Placeholder customer (find real buyer)');
});

test('search matches RO, customer, VIN last 6, and part numbers', () => {
  assert.deepEqual(filterBoard(board.ros, { query: '930773' }).map((ro) => ro.ro), ['930773']);
  assert.deepEqual(filterBoard(board.ros, { query: 'morgan' }).map((ro) => ro.ro), ['930773']);
  assert.deepEqual(filterBoard(board.ros, { query: 'A00951' }).map((ro) => ro.ro), ['930951']);
  assert.equal(matchesSearch(board.ros.find((ro) => ro.ro === '930951'), 'FW1E87'), false);
  assert.equal(matchesSearch(board.ros.find((ro) => ro.ro === '930773'), 'Silverado'), false);
  assert.deepEqual(filterBoard(board.ros, { query: 'UPF-MF-220' }).map((ro) => ro.ro), ['930773']);
});

test('stale banner follows the 7:30 AM PT run, including a late stamp', () => {
  const wednesdayAfternoon = Date.parse('2026-11-25T15:00:00-08:00');
  assert.equal(isSnapshotStale('2026-11-24T07:42:00-08:00', wednesdayAfternoon), true);
  assert.equal(isSnapshotStale('2026-11-25T07:30:00-08:00', wednesdayAfternoon), false);
  assert.equal(isSnapshotStale('2026-11-25T07:50:00-08:00', wednesdayAfternoon), false);
  assert.equal(isSnapshotStale('', wednesdayAfternoon), true);

  const sunday = Date.parse('2026-11-29T18:00:00-08:00');
  assert.equal(isSnapshotStale('2026-11-28T07:30:00-08:00', sunday), false);
  assert.equal(isSnapshotStale('2026-11-27T07:30:00-08:00', sunday), true);
});

test('blank names, partial payments, and dashes', () => {
  assert.equal(displayCustomer(''), 'Unknown customer');
  assert.equal(displayCustomer('Morgan Hale'), 'Morgan Hale');
  assert.equal(displayVehicle(''), 'Unknown vehicle');
  assert.equal(displayDash(''), '—');
  assert.equal(displayDash(null), '—');
  const recent = partialPaymentNote(
    { paymentStatus: 'Partial', paymentCheckedDate: '2026-11-18' },
    '2026-11-20T07:42:00-08:00',
  );
  assert.equal(recent.text, 'Payment checked Nov 18');
  assert.equal(recent.old, false);
  const old = partialPaymentNote(
    { paymentStatus: 'Partial', paymentCheckedDate: '2026-11-10' },
    '2026-11-20T07:42:00-08:00',
  );
  assert.equal(old.old, true);
  assert.equal(isPaymentCheckOld('2026-11-17', '2026-11-20T07:42:00-08:00'), false);
  assert.equal(partialPaymentNote({ paymentStatus: 'Paid', paymentCheckedDate: '2026-11-10' }, '2026-11-20T07:42:00-08:00'), null);
  assert.equal(emptyMessage({ bucketLabel: 'Needs pricing' }), 'No repair orders in Needs pricing.');
  assert.equal(emptyMessage({ query: 'zzz', total: 3 }), 'No repair orders match.');
});

test('the sheet id is not hardcoded in the server', () => {
  const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  const id = example.match(/^SHEET_ID=(.+)$/m)[1].trim();
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const sample = readFileSync(new URL('../lib/sample.js', import.meta.url), 'utf8');
  assert.ok(id.length > 20);
  assert.equal(server.includes(id), false);
  assert.equal(sample.includes(id), false);
});
