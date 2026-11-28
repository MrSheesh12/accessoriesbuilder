import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { BUCKETS, bucketKey, flagLabel, parseGrid } from '../lib/parse.js';
import { sampleGrid } from '../lib/sample.js';
import {
  buildPanels,
  callAction,
  displayCustomer,
  displayDash,
  displayVehicle,
  emptyMessage,
  filterBoard,
  isPaymentCheckOld,
  isSnapshotStale,
  createSearch,
  matchesPhone,
  matchesSearch,
  partialPaymentNote,
  phoneMatchNote,
  roNumberTone,
} from '../public/view.js';

const board = parseGrid(sampleGrid());
const phoneSegments = ['509', '555', '0142'];
const phoneDigits = phoneSegments.join('');
const phoneDisplay = `(${phoneSegments[0]}) ${phoneSegments[1]}-${phoneSegments[2]}`;

test('each flag narrows the list, and combining flags narrows it further', () => {
  const flags = [...new Set(board.ros.flatMap((ro) => ro.flags))];
  for (const flag of flags) {
    const matched = filterBoard(board.ros, { flags: [flag] });
    assert.ok(matched.length > 0, flag);
    assert.ok(matched.every((ro) => ro.flags.includes(flag)));
  }
  const both = filterBoard(board.ros, { flags: ['wrong_labor_type', 'no_prices'] });
  assert.deepEqual(both.map((ro) => ro.ro), ['900102']);
  assert.equal(filterBoard(board.ros, { flags: [] }).length, board.ros.length);
  assert.equal(flagLabel('placeholder_customer'), 'Placeholder customer (find real buyer)');
});

test('search matches RO, customer, VIN last 6, and part numbers', () => {
  assert.deepEqual(filterBoard(board.ros, { query: '900101' }).map((ro) => ro.ro), ['900101']);
  assert.deepEqual(filterBoard(board.ros, { query: 'morgan' }).map((ro) => ro.ro), ['900101']);
  assert.deepEqual(filterBoard(board.ros, { query: 'A00951' }).map((ro) => ro.ro), ['900102']);
  assert.equal(matchesSearch(board.ros.find((ro) => ro.ro === '900102'), 'FW1E87'), false);
  assert.equal(matchesSearch(board.ros.find((ro) => ro.ro === '900101'), 'Silverado'), true);
  assert.deepEqual(filterBoard(board.ros, { query: 'UPF-MF-220' }).map((ro) => ro.ro), ['900101']);
});

test('phone search matches the full number or the last four digits only', () => {
  const ro = board.ros.find((item) => item.ro === '900101');
  assert.equal(ro.customerPhone, phoneDigits);
  for (const query of [phoneDisplay, phoneDigits, `+1 ${phoneDisplay}`, '0142']) {
    assert.deepEqual(filterBoard(board.ros, { query }).map((item) => item.ro), ['900101']);
  }
  assert.equal(matchesPhone(ro.customerPhone, '( ) -'), false);
  assert.equal(matchesPhone(ro.customerPhone, '   '), false);
  assert.equal(matchesPhone('', '0142'), false);
  assert.equal(matchesPhone(ro.customerPhone, '5550'), false);
  const blank = board.ros.find((item) => item.ro === '900107');
  assert.equal(blank.customerPhone, '');
  assert.equal(matchesSearch(blank, '0142'), false);
  assert.equal(phoneMatchNote(ro, '0142'), '📞 0142');
  assert.equal(phoneMatchNote(ro, 'Hale'), '');
});

test('Call uses the same dialable link for local and country-code formats', () => {
  const expected = { href: `tel:+1${phoneDigits}`, label: `Call ${phoneDisplay}` };
  for (const phone of [phoneDisplay, `+1 ${phoneDisplay}`, `1${phoneDigits}`, Number(`1${phoneDigits}`)]) {
    assert.deepEqual(callAction(phone), expected);
  }
  for (const phone of ['', '0142', `2${phoneDigits}`]) assert.equal(callAction(phone), null);
});

test('clearing a phone search does not keep the digit filter', () => {
  const search = createSearch();
  search.set('0142');
  assert.ok(search.results(board.ros).some((item) => item.ro === '900101'));
  search.clear();
  assert.equal(search.results(board.ros).length, board.ros.length);
  search.set('Hale');
  const hale = search.results(board.ros);
  assert.equal(hale.length, 2);
  assert.ok(hale.every((item) => item.customer.includes('Hale')));
  const both = filterBoard([
    { ro: '900142', customer: 'Pat Ellis', vehicle: '', vin: '', partNumbers: [], customerPhone: '', flags: [] },
    { ro: '900101', customer: 'Morgan Hale', vehicle: '', vin: '', partNumbers: [], customerPhone: phoneDigits, flags: [] },
  ], { query: '0142' });
  assert.deepEqual(both.map((item) => item.ro), ['900142', '900101']);
});

test('each panel count matches its rows and flagged numbers are marked', () => {
  const panels = buildPanels(board.ros, BUCKETS.map((label) => ({ id: bucketKey(label), label })));
  assert.equal(panels.length, 8);
  for (const panel of panels) {
    assert.equal(panel.count, panel.rows.length, panel.label);
    assert.equal(panel.flagged, panel.rows.filter((ro) => ro.flags.length > 0).length);
  }
  assert.equal(roNumberTone(board.ros.find((ro) => ro.ro === '900102')), 'flagged');
  assert.equal(roNumberTone(board.ros.find((ro) => ro.ro === '900101')), 'plain');
});

test('Unassigned collects every row outside the stage list, including older snapshots', () => {
  const ros = [
    { ro: '900191', bucket: '', flags: ['no_tech'] },
    { ro: '900192', bucket: 'Unknown stage', flags: [] },
    { ro: '900193', bucket: 'Scheduled', flags: [] },
  ];
  const buckets = [{ id: 'scheduled', label: 'Scheduled' }, { id: 'flags', label: 'Flags' }];
  const panels = buildPanels(ros, buckets);
  assert.deepEqual(panels.flatMap(({ rows }) => rows.map(({ ro }) => ro)).sort(), ['900191', '900192', '900193']);
  assert.deepEqual(panels[1], {
    id: 'unassigned', label: 'Unassigned', count: 2, flagged: 1, rows: ros.slice(0, 2),
  });
});

test('My advisor combines with search and filters using the advisor name', () => {
  const ros = [
    { ro: '900191', advisor: 'Advisor One', tech: 'Tech One', flags: ['no_tech'] },
    { ro: '900192', advisor: 'Advisor Two', tech: 'Advisor One', flags: ['no_tech'] },
    { ro: '900193', advisor: 'Advisor One', tech: 'Tech Two', flags: [] },
  ];
  assert.deepEqual(filterBoard(ros, { advisor: 'Advisor One', query: '90019', flags: ['no_tech'] }), [ros[0]]);
  assert.deepEqual(filterBoard(ros, { advisor: 'Advisor One' }), [ros[0], ros[2]]);
  assert.equal(filterBoard(ros, { advisor: '' }).length, 3);
});

test('sampled colors meet a 4.5:1 contrast ratio', () => {
  const pairs = [
    ['#ffffff', '#3D6E92'],
    ['#ffffff', '#3A7D40'],
    ['#ffffff', '#5F6B6C'],
    ['#ffffff', '#AD1310'],
    ['#A34F00', '#ffffff'],
    ['#A34F00', '#DBE6EE'],
    ['#1F5FA8', '#ffffff'],
    ['#1F5FA8', '#DBE6EE'],
    ['#111111', '#BED2E0'],
    ['#111111', '#DBE6EE'],
    ['#ffffff', '#000000'],
  ];
  for (const [foreground, background] of pairs) {
    const ratio = contrastRatio(foreground, background);
    assert.ok(ratio >= 4.5, `${foreground} on ${background} is ${ratio.toFixed(2)}`);
  }
});

function contrastRatio(foreground, background) {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function relativeLuminance(hex) {
  const value = parseInt(hex.slice(1), 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const scaled = channel / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * channels[0]) + (0.7152 * channels[1]) + (0.0722 * channels[2]);
}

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
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const sample = readFileSync(new URL('../lib/sample.js', import.meta.url), 'utf8');
  assert.match(example, /^SHEET_ID=$/m);
  assert.match(server, /process\.env\.SHEET_ID/);
  assert.doesNotMatch(`${server}\n${sample}`, /spreadsheets\/d\/[\w-]{20,}/);
});
