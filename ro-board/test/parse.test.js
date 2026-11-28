import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUCKETS,
  bucketCounts,
  filterOptions,
  flagLabel,
  parseGrid,
  parseMoney,
  parsePhone,
  presentRos,
} from '../lib/parse.js';
import { SAMPLE_UPDATED, sampleGrid } from '../lib/sample.js';

test('blank money stays unknown and is never coerced to zero', () => {
  assert.equal(parseMoney(''), null);
  assert.equal(parseMoney('   '), null);
  assert.equal(parseMoney(null), null);
  assert.equal(parseMoney(0), 0);
  assert.equal(parseMoney('500.01'), 500.01);
  assert.equal(parseMoney('$1,890.00'), 1890);

  const { ros } = parseGrid([
    ['last_updated', '2026-11-20T07:00:00-08:00'],
    ['ro', 'labor_amount', 'parts_amount', 'line_total', 'ro_total'],
    ['900110', '', ' ', null, ''],
  ]);
  assert.equal(ros[0].lines[0].laborAmount, null);
  assert.equal(ros[0].lines[0].partsAmount, null);
  assert.equal(ros[0].roTotal, null);
  assert.equal(ros[0].laborTotal, null);
  assert.equal(ros[0].estGross, null);
  assert.notEqual(ros[0].estGross, 0);
});

test('headers match by name, unknown columns are ignored, missing columns are empty', () => {
  const { ros } = parseGrid([
    ['Last Updated', '2026-11-01T15:00:00Z', 'ignored'],
    ['customer', 'mystery_col', 'flags', 'ro', 'notes'],
    ['Ada Brooks', 'ignored field', 'no_prices; no_tech', '900110', 'Call back'],
  ]);
  assert.equal(ros.length, 1);
  assert.equal(ros[0].ro, '900110');
  assert.equal(ros[0].customer, 'Ada Brooks');
  assert.equal(ros[0].notes, 'Call back');
  assert.deepEqual(ros[0].flags, ['no_prices', 'no_tech']);
  assert.equal(ros[0].vehicle, '');
  assert.equal(ros[0].tech, '');
  assert.equal(ros[0].daysOpen, null);
  assert.equal(ros[0].laborTotal, null);
  assert.equal(ros[0].customerUpdated, null);
  assert.equal(ros[0].mystery_col, undefined);
  assert.equal(JSON.stringify(ros[0]).includes('ignored field'), false);
});

test('booleans, dates, lists, and numeric days parse from sheet cells', () => {
  const { lastUpdated, ros } = parseGrid([
    ['last_updated', '2026-11-20T07:00:00-08:00'],
    ['ro', 'days_open', 'customer_updated', 'return_needed', 'shipped_to_customer', 'open_date', 'part_numbers', 'flags'],
    ['900110', '7', 'TRUE', 'FALSE', true, 46000, 'AAA; BBB', 'wrong_labor_type;; photo_requested'],
  ]);
  assert.equal(lastUpdated, '2026-11-20T07:00:00-08:00');
  assert.equal(ros[0].daysOpen, 7);
  assert.equal(ros[0].customerUpdated, true);
  assert.equal(ros[0].returnNeeded, false);
  assert.equal(ros[0].shippedToCustomer, true);
  assert.match(ros[0].openDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(ros[0].partNumbers, ['AAA', 'BBB']);
  assert.deepEqual(ros[0].flags, ['wrong_labor_type', 'photo_requested']);
  assert.equal(flagLabel('wrong_labor_type'), 'Wrong labor type');
  assert.equal(flagLabel('photo_requested'), 'Photo Requested');
});

test('line rows group into one repair order and totals skip unknown money', () => {
  const { ros } = parseGrid([
    ['last_updated', '2026-11-20T07:00:00-08:00'],
    ['ro', 'customer', 'line_no', 'line_title', 'labor_type', 'labor_amount', 'parts_amount', 'line_total', 'ro_total', 'tech', 'flags', 'part_numbers', 'chat_last'],
    ['900110', 'First Name', '2', 'Second job', 'IAM', 10, 5, 15, 15, 'Randy', 'no_tech', 'P-2', 'Later note'],
    ['900110', '', '1', 'First job', 'CAMT', '', 1, '', '', '', 'no_prices', 'P-1', 'Earlier note'],
    ['900111', 'Other', '1', 'Only', 'IAM', 0, 0, 0, 0, 'Alex Kim', '', 'P-9', ''],
  ]);
  assert.equal(ros.length, 2);
  const grouped = ros.find((ro) => ro.ro === '900110');
  assert.equal(grouped.customer, 'First Name');
  assert.equal(grouped.tech, 'Randy');
  assert.deepEqual(grouped.lines.map((line) => line.lineNo), ['1', '2']);
  assert.equal(grouped.lines[0].title, 'First job');
  assert.equal(grouped.lines[0].laborType, 'CAMT');
  assert.equal(grouped.laborTotal, null);
  assert.equal(grouped.estGross, null);
  assert.equal(grouped.partsTotal, 6);
  assert.equal(grouped.roTotal, 15);
  assert.deepEqual(grouped.flags, ['no_tech', 'no_prices']);
  assert.deepEqual(grouped.partNumbers, ['P-2', 'P-1']);
  assert.equal(grouped.chatLast, 'Earlier note');
  const zero = ros.find((ro) => ro.ro === '900111');
  assert.equal(zero.laborTotal, 0);
  assert.equal(zero.estGross, 0);
  assert.equal(zero.roTotal, 0);
});

test('the displayed total prefers a complete line sum and falls back for missing line totals', () => {
  const { ros } = parseGrid([
    ['last_updated', '2026-11-20T07:42:00-08:00'],
    ['ro', 'line_no', 'line_total', 'ro_total'],
    ['900110', '1', 10.25, 100],
    ['900110', '2', 20.50, 100],
    ['900111', '1', 10.25, 40],
    ['900111', '2', '', ''],
    ['900112', '1', 0, 20],
    ['900113', '1', 10.25, ''],
    ['900113', '2', '', ''],
  ]);
  assert.deepEqual(ros.map(({ roTotal, cardTotal }) => [roTotal, cardTotal]), [
    [100, 30.75],
    [40, 40],
    [20, 0],
    [null, null],
  ]);
});

test('bucket counts follow the shop order and flags count repair orders once', () => {
  const { ros } = parseGrid(sampleGrid());
  const counts = bucketCounts(ros);
  assert.deepEqual(counts.map((bucket) => bucket.label), [...BUCKETS, 'Flags']);
  assert.deepEqual(counts.map((bucket) => bucket.count), [1, 1, 1, 1, 1, 2, 1, 1, 6]);
  assert.ok(counts.filter((bucket) => bucket.id !== 'flags').every((bucket) => bucket.count >= 1));
});

test('blank and unknown buckets count as Unassigned, while known stages still win on mixed lines', () => {
  const { ros } = parseGrid([
    ['last_updated', '2026-11-20T07:30:00-08:00'],
    ['ro', 'bucket', 'advisor'],
    ['900191', '  ', ' Advisor One '],
    ['900192', 'Unknown shop stage', 'Advisor Two'],
    ['900193', 'Unknown shop stage', ''],
    ['900193', 'Scheduled', 'Advisor One'],
  ]);
  assert.deepEqual(ros.map(({ ro, bucket, bucketKey }) => [ro, bucket, bucketKey]), [
    ['900191', 'Unassigned', 'unassigned'],
    ['900192', 'Unassigned', 'unassigned'],
    ['900193', 'Scheduled', 'scheduled'],
  ]);
  assert.deepEqual(bucketCounts(ros).find(({ id }) => id === 'unassigned'), {
    id: 'unassigned', label: 'Unassigned', count: 2,
  });
  assert.deepEqual(filterOptions(ros).advisors, ['Advisor One', 'Advisor Two']);
});

test('within a bucket, the oldest days open come first', () => {
  const { ros } = parseGrid([
    ['last_updated', '2026-11-20T07:30:00-08:00'],
    ['ro', 'days_open', 'flags', 'bucket'],
    ['900110', 1, 'no_prices', 'Needs pricing'],
    ['900111', 9, '', 'Needs pricing'],
    ['900112', '', 'unpaid_7d', 'Needs pricing'],
    ['900113', 40, '', 'Scheduled'],
  ]);
  assert.deepEqual(ros.filter((ro) => ro.bucket === 'Needs pricing').map((ro) => ro.ro), ['900111', '900110', '900112']);
  assert.deepEqual(ros.map((ro) => ro.ro), ['900113', '900111', '900110', '900112']);
});

test('sample board models the two source repair orders and covers every bucket', () => {
  const { lastUpdated, ros } = parseGrid(sampleGrid());
  assert.equal(lastUpdated, SAMPLE_UPDATED);
  assert.equal(ros.length, 9);
  for (const bucket of BUCKETS) {
    assert.equal(ros.filter((ro) => ro.bucket === bucket).length >= 1, true, bucket);
  }
  assert.ok(ros.some((ro) => ro.bucket === 'Needs pricing'));
  assert.ok(ros.some((ro) => ro.bucket === 'Scheduled'));
  const flags = new Set(ros.flatMap((ro) => ro.flags));
  for (const flag of ['no_tech', 'zero_line', 'wrong_labor_type', 'customer_not_updated', 'return_needed', 'unpaid_7d', 'no_prices', 'placeholder_customer']) {
    assert.equal(flags.has(flag), true, flag);
  }
  const hales = ros.filter((ro) => ro.customer.endsWith(' Hale'));
  assert.equal(hales.length, 2);
  const vinA = ros.find((ro) => ro.vin.endsWith('A00951'));
  const vinB = ros.find((ro) => ro.vin.endsWith('A00952'));
  const tailA = vinA.vin.slice(-6);
  const tailB = vinB.vin.slice(-6);
  const diffs = [...tailA].filter((char, index) => char !== tailB[index]).length;
  assert.equal(diffs, 1);
  const mixed = ros.find((ro) => ro.ro === '900108');
  assert.equal(mixed.bucket, 'Needs pricing');
  assert.equal(mixed.lines.length, 2);

  const approval = ros.find((ro) => ro.ro === '900101');
  assert.equal(approval.bucket, 'Approval & Waiting');
  assert.equal(approval.vehicle, 'Silverado');
  assert.equal(approval.vehicleModel, 'Silverado');
  assert.equal(approval.tech, 'Randy');
  assert.equal(approval.lines[0].title, 'UPFIT mud flaps');
  assert.equal(approval.lines[0].laborType, 'IAM');
  assert.equal(approval.lines[0].partsAmount, 49.99);
  assert.equal(approval.lines[0].laborAmount, 500.01);
  assert.equal(approval.roTotal, 550);
  assert.equal(approval.estGross, 500.01);
  assert.deepEqual(approval.flags, []);

  const dispatch = ros.find((ro) => ro.ro === '900102');
  assert.equal(dispatch.bucket, 'Dispatch / In progress');
  assert.equal(dispatch.vehicle, '2022 F-150');
  assert.equal(dispatch.vehicleModel, 'F-150');
  assert.equal(dispatch.daysOpen, 7);
  assert.equal(dispatch.lines[0].title, 'UPLIFT2 soft roll-up tonneau');
  assert.equal(dispatch.lines[0].laborType, 'CAMT');
  assert.equal(dispatch.lines[0].laborAmount, null);
  assert.equal(dispatch.lines[0].partsAmount, null);
  assert.equal(dispatch.roTotal, null);
  assert.equal(dispatch.estGross, null);
  assert.deepEqual(dispatch.flags, ['wrong_labor_type', 'no_prices']);

  const ordered = ros.find((ro) => ro.ro === '900103');
  assert.equal(ordered.lines.length, 3);
  assert.equal(ordered.roTotal, null);
  assert.equal(ordered.cardTotal, 150.5);
  assert.equal(ordered.paymentStatus, 'Partial');
  assert.equal(ordered.paymentCheckedDate, '2026-11-10');
  assert.equal(ordered.salesperson, '');
  assert.equal(ordered.partsStatus, null);

  const paid = ros.find((ro) => ro.ro === '900105');
  assert.equal(paid.paymentStatus, 'Paid');
  assert.equal(paid.cardTotal, 0);
  assert.equal(paid.lines[0].lineTotal, 0);
  assert.equal(paid.lines[1].lineTotal, null);

  const placeholder = ros.find((ro) => ro.ro === '900106');
  assert.equal(placeholder.customer, '');
  assert.ok(placeholder.flags.includes('placeholder_customer'));
  assert.equal(flagLabel('placeholder_customer'), 'Placeholder customer (find real buyer)');

  const blankVehicle = ros.find((ro) => ro.ro === '900107');
  assert.equal(blankVehicle.vehicle, '');
  assert.equal(blankVehicle.salesperson, '');
  assert.equal(blankVehicle.partsStatus, null);

  const names = ros.flatMap((ro) => [ro.customer, ro.advisor, ro.salesperson, ro.tech]);
  for (const name of names) {
    assert.equal(/\b(landon|sheesh)\b/i.test(name), false);
  }
});

test('customer_phone normalizes North American country codes and is optional', () => {
  const area = '509';
  const exchange = '555';
  const local = '0142';
  const digits = `${area}${exchange}${local}`;
  const international = `+1 (${area}) ${exchange}-${local}`;
  for (const input of [Number(digits), international, Number(`1${digits}`)]) {
    assert.equal(parsePhone(input), digits);
  }
  assert.equal(parsePhone(''), '');
  const parsed = parseGrid([
    ['last_updated', '2026-11-20T07:42:00-08:00'],
    ['ro', 'customer', 'customer_phone'],
    ['900101', 'Morgan Hale', international],
    ['900102', 'Casey Nguyen', ''],
  ]);
  assert.equal(parsed.ros[0].customerPhone, digits);
  assert.equal(parsed.ros[1].customerPhone, '');
  assert.equal(parsed.warnings.some((warning) => warning.includes('customer_phone')), false);
  const hidden = presentRos(parsed.ros, false);
  const encoded = JSON.stringify(hidden);
  for (const key of ['partsTotal', 'estGross', 'laborTotal', 'laborAmount', 'partsAmount']) {
    assert.equal(encoded.includes(`"${key}"`), false, key);
  }
  assert.equal(JSON.stringify(presentRos(parsed.ros, true)).includes('"estGross"'), true);
});

test('a 3-line repair order is one card and a bad row does not crash', () => {
  const parsed = parseGrid([
    ['last_updated', '2026-11-20T07:42:00-08:00'],
    ['ro', 'line_no', 'line_total', 'ro_total', 'bucket'],
    ['900110', '1', 10, '', 'Needs pricing'],
    'not-a-row',
    ['900110', '2', 20, '', 'Needs pricing'],
    ['900110', '3', 30.25, '', 'Needs pricing'],
  ]);
  assert.equal(parsed.ros.length, 1);
  assert.equal(parsed.ros[0].lines.length, 3);
  assert.equal(parsed.ros[0].cardTotal, 60.25);
  assert.equal(bucketCounts(parsed.ros)[0].count, 1);
  assert.ok(parsed.warnings.some((warning) => warning.startsWith('Row ')));
  assert.equal(parsed.warnings.some((warning) => warning.includes('not-a-row')), false);
  assert.ok(parsed.warnings.some((warning) => warning.startsWith('Missing column:')));
});
