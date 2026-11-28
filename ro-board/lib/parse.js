import { normalizePhone } from '../public/view.js';

/** Known repair-order columns. Headers are matched by these names. */
export const COLUMNS = [
  'ro',
  'open_date',
  'promised_date',
  'days_open',
  'stage',
  'bucket',
  'customer',
  'customer_phone',
  'dms_customer_no',
  'vehicle',
  'vin',
  'advisor',
  'tech',
  'salesperson',
  'line_no',
  'line_title',
  'labor_type',
  'labor_amount',
  'parts_amount',
  'line_total',
  'ro_total',
  'part_numbers',
  'parts_status',
  'vendor',
  'parts_eta',
  'parts_arrived_date',
  'customer_updated',
  'install_date',
  'job_status',
  'payment_status',
  'payment_checked_date',
  'return_needed',
  'shipped_to_customer',
  'chat_last',
  'notes',
  'flags',
];

export const BUCKETS = [
  'Needs pricing',
  'Approval & Waiting',
  'Parts ordered',
  'Parts arrived - needs scheduling',
  'Scheduled',
  'Dispatch / In progress',
  'Completed - unpaid',
  'Paid & closed',
];
const UNASSIGNED = 'Unassigned';

export const FLAG_LABELS = {
  no_tech: 'No tech assigned',
  zero_line: 'Zero-dollar line',
  wrong_labor_type: 'Wrong labor type',
  customer_not_updated: 'Customer not updated',
  return_needed: 'Return needed',
  unpaid_7d: 'Unpaid 7+ days',
  no_prices: 'No prices',
  placeholder_customer: 'Placeholder customer (find real buyer)',
};

export const PAYMENT_STATUSES = ['Paid', 'Unpaid', 'Partial', 'Unknown'];

export function bucketKey(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function flagLabel(code) {
  if (FLAG_LABELS[code]) return FLAG_LABELS[code];
  const text = String(code || '').replace(/_/g, ' ').trim();
  if (!text) return '';
  return text.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function vehicleModel(vehicle) {
  return String(vehicle || '')
    .trim()
    .replace(/^(19|20)\d{2}\s+/, '');
}

export function normalizeHeader(value) {
  return String(value ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/**
 * Parse a sheet grid. Row 1 is the last_updated stamp, row 2 is headers,
 * and each following row is one repair-order line.
 */
export function parseGrid(rows) {
  const headerRow = Array.isArray(rows) && Array.isArray(rows[1]) ? rows[1] : [];
  const headerIndex = indexHeaders(headerRow);
  if (!headerIndex.has('ro')) {
    throw Object.assign(new Error('Missing required column: ro.'), { code: 'sheet_headers_invalid' });
  }

  const warnings = [];
  const meta = Array.isArray(rows[0]) ? rows[0] : [];
  if (rows.length > 0 && !Array.isArray(rows[0])) warnings.push('Row 1 was skipped.');
  const lastUpdated = readLastUpdated(meta);
  const missing = COLUMNS.filter((name) => name !== 'customer_phone' && !headerIndex.has(name));
  if (missing.length) warnings.push(`Missing column: ${missing.join(', ')}.`);
  const flat = [];
  for (let i = 2; i < rows.length; i += 1) {
    const row = rows[i];
    if (!Array.isArray(row)) {
      warnings.push(`Row ${i + 1} was skipped.`);
      continue;
    }
    if (isBlankRow(row)) continue;
    try {
      const parsed = parseRow(row, headerIndex);
      if (!parsed.ro) continue;
      flat.push(parsed);
    } catch {
      warnings.push(`Row ${i + 1} was skipped.`);
    }
  }
  return {
    lastUpdated,
    ros: sortRos(groupRows(flat)),
    warnings,
  };
}

/** Oldest open repair orders first. Blank days sort last. */
export function sortRos(ros) {
  return [...ros].sort((a, b) => {
    const aDays = a.daysOpen == null ? Number.NEGATIVE_INFINITY : a.daysOpen;
    const bDays = b.daysOpen == null ? Number.NEGATIVE_INFINITY : b.daysOpen;
    if (aDays !== bDays) return bDays - aDays;
    return String(a.ro).localeCompare(String(b.ro), undefined, { numeric: true });
  });
}

/** Prefer the complete line sum and use the sheet RO total when a line total is missing. */
export function cardTotalFor(roTotal, lines) {
  return sumMoney(lines.map((line) => line.lineTotal)) ?? roTotal ?? null;
}

export function bucketCounts(ros) {
  const counts = BUCKETS.map((label) => ({
    id: bucketKey(label),
    label,
    count: ros.filter((ro) => ro.bucket === label).length,
  }));
  const unassigned = ros.filter((ro) => !BUCKETS.includes(ro.bucket)).length;
  if (unassigned) counts.push({ id: 'unassigned', label: UNASSIGNED, count: unassigned });
  counts.push({
    id: 'flags',
    label: 'Flags',
    count: ros.filter((ro) => ro.flags.length > 0).length,
  });
  return counts;
}

export function filterOptions(ros) {
  const presentPayments = new Set(ros.map((ro) => ro.paymentStatus).filter(Boolean));
  const paymentStatuses = PAYMENT_STATUSES.filter((status) => presentPayments.has(status));
  for (const status of presentPayments) {
    if (!PAYMENT_STATUSES.includes(status)) paymentStatuses.push(status);
  }
  return {
    advisors: uniqueSorted(ros.map((ro) => ro.advisor)),
    techs: uniqueSorted(ros.map((ro) => ro.tech)),
    salespeople: uniqueSorted(ros.map((ro) => ro.salesperson)),
    models: uniqueSorted(ros.map((ro) => ro.vehicleModel)),
    paymentStatuses,
    flags: uniqueFlags(ros),
  };
}

function readLastUpdated(meta) {
  if (normalizeHeader(meta[0]) !== 'last_updated') return null;
  if (meta[1] == null) return null;
  const text = String(meta[1]).trim();
  return text || null;
}

function indexHeaders(headerRow) {
  const index = new Map();
  headerRow.forEach((cell, position) => {
    const name = normalizeHeader(cell);
    if (!name || index.has(name)) return;
    if (!COLUMNS.includes(name)) return;
    index.set(name, position);
  });
  return index;
}

function isBlankRow(row) {
  return row.every((cell) => cell == null || String(cell).trim() === '');
}

function parseRow(row, headerIndex) {
  const read = (name) => (headerIndex.has(name) ? row[headerIndex.get(name)] : undefined);
  const has = (name) => headerIndex.has(name);
  const text = (name) => (has(name) ? parseText(read(name)) : '');
  const date = (name) => (has(name) ? parseDate(read(name)) : null);
  const money = (name) => (has(name) ? parseMoney(read(name)) : null);
  const bool = (name) => (has(name) ? parseBool(read(name)) : null);
  const list = (name) => (has(name) ? parseList(read(name)) : []);

  return {
    ro: text('ro'),
    openDate: date('open_date'),
    promisedDate: date('promised_date'),
    daysOpen: has('days_open') ? parseDays(read('days_open')) : null,
    stage: text('stage'),
    bucket: text('bucket'),
    customer: text('customer'),
    customerPhone: parsePhone(has('customer_phone') ? read('customer_phone') : ''),
    dmsCustomerNo: text('dms_customer_no'),
    vehicle: text('vehicle'),
    vin: text('vin'),
    advisor: text('advisor'),
    tech: text('tech'),
    salesperson: text('salesperson'),
    lineNo: text('line_no'),
    lineTitle: text('line_title'),
    laborType: text('labor_type'),
    laborAmount: money('labor_amount'),
    partsAmount: money('parts_amount'),
    lineTotal: money('line_total'),
    roTotal: money('ro_total'),
    partNumbers: list('part_numbers'),
    partsStatus: text('parts_status'),
    vendor: text('vendor'),
    partsEta: date('parts_eta'),
    partsArrivedDate: date('parts_arrived_date'),
    customerUpdated: bool('customer_updated'),
    installDate: date('install_date'),
    jobStatus: text('job_status'),
    paymentStatus: text('payment_status'),
    paymentCheckedDate: date('payment_checked_date'),
    returnNeeded: bool('return_needed'),
    shippedToCustomer: bool('shipped_to_customer'),
    chatLast: text('chat_last'),
    notes: text('notes'),
    flags: list('flags').map(normalizeFlag),
  };
}

function groupRows(rows) {
  const order = [];
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.ro)) {
      groups.set(row.ro, []);
      order.push(row.ro);
    }
    groups.get(row.ro).push(row);
  }
  return order.map((ro) => buildRo(groups.get(ro)));
}

function buildRo(rows) {
  const lines = rows
    .map((row) => ({
      lineNo: row.lineNo,
      title: row.lineTitle,
      laborType: row.laborType,
      laborAmount: row.laborAmount,
      partsAmount: row.partsAmount,
      lineTotal: row.lineTotal,
      partNumbers: row.partNumbers,
      partsStatus: row.partsStatus,
      vendor: row.vendor,
      partsEta: row.partsEta,
      partsArrivedDate: row.partsArrivedDate,
    }))
    .sort(compareLines);

  const laborTotal = sumMoney(lines.map((line) => line.laborAmount));
  const partsTotal = sumMoney(lines.map((line) => line.partsAmount));
  const roTotal = firstValue(rows, 'roTotal');
  const bucket = earliestBucket(rows);

  return {
    ro: rows[0].ro,
    openDate: firstValue(rows, 'openDate'),
    promisedDate: firstValue(rows, 'promisedDate'),
    daysOpen: firstValue(rows, 'daysOpen'),
    stage: firstText(rows, 'stage'),
    bucket,
    bucketKey: bucketKey(bucket),
    customer: firstText(rows, 'customer'),
    customerPhone: firstText(rows, 'customerPhone'),
    dmsCustomerNo: firstText(rows, 'dmsCustomerNo'),
    vehicle: firstText(rows, 'vehicle'),
    vehicleModel: vehicleModel(firstText(rows, 'vehicle')),
    vin: firstText(rows, 'vin'),
    advisor: firstText(rows, 'advisor'),
    tech: firstText(rows, 'tech'),
    salesperson: firstText(rows, 'salesperson'),
    roTotal,
    cardTotal: cardTotalFor(roTotal, lines),
    partsTotal,
    laborTotal,
    estGross: laborTotal,
    partsStatus: joinUnique(rows, 'partsStatus'),
    vendor: joinUnique(rows, 'vendor'),
    partsEta: joinUnique(rows, 'partsEta'),
    partsArrivedDate: joinUnique(rows, 'partsArrivedDate'),
    customerUpdated: firstValue(rows, 'customerUpdated'),
    installDate: firstValue(rows, 'installDate'),
    jobStatus: firstText(rows, 'jobStatus'),
    paymentStatus: firstText(rows, 'paymentStatus'),
    paymentCheckedDate: firstValue(rows, 'paymentCheckedDate'),
    returnNeeded: firstValue(rows, 'returnNeeded'),
    shippedToCustomer: firstValue(rows, 'shippedToCustomer'),
    chatLast: lastText(rows, 'chatLast'),
    notes: joinUnique(rows, 'notes', '\n\n'),
    flags: unionLists(rows.map((row) => row.flags)),
    partNumbers: unionLists(rows.map((row) => row.partNumbers)),
    lines,
  };
}

function compareLines(a, b) {
  const aNum = Number(a.lineNo);
  const bNum = Number(b.lineNo);
  const aOk = a.lineNo !== '' && Number.isFinite(aNum);
  const bOk = b.lineNo !== '' && Number.isFinite(bNum);
  if (aOk && bOk && aNum !== bNum) return aNum - bNum;
  return String(a.lineNo).localeCompare(String(b.lineNo), undefined, { numeric: true });
}

function earliestBucket(rows) {
  let best = '';
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    const index = BUCKETS.indexOf(row.bucket);
    if (index !== -1 && index < bestIndex) {
      best = row.bucket;
      bestIndex = index;
    }
  }
  return best || UNASSIGNED;
}

function firstText(rows, key) {
  for (const row of rows) {
    if (row[key]) return row[key];
  }
  return '';
}

function lastText(rows, key) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i][key]) return rows[i][key];
  }
  return '';
}

function firstValue(rows, key) {
  for (const row of rows) {
    if (row[key] != null) return row[key];
  }
  return null;
}

function joinUnique(rows, key, separator = ' · ') {
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const value = row[key];
    if (value == null || value === '' || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out.length ? out.join(separator) : null;
}

function unionLists(lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    for (const item of list) {
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function sumMoney(values) {
  if (values.length === 0 || values.some((value) => value == null)) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return Math.round((total + Number.EPSILON) * 100) / 100;
}

function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function uniqueFlags(ros) {
  return unionLists(ros.map((ro) => ro.flags)).sort((a, b) => flagLabel(a).localeCompare(flagLabel(b)));
}

const HIDDEN_GROSS_RO = ['partsTotal', 'estGross', 'laborTotal'];
const HIDDEN_GROSS_LINE = ['laborAmount', 'partsAmount'];

/** Sold totals stay. Cost and gross stay out of the payload unless SHOW_GROSS is on. */
export function presentRos(ros, showGross) {
  if (showGross) return ros;
  return ros.map((ro) => {
    const next = { ...ro, lines: ro.lines.map((line) => {
      const copy = { ...line };
      for (const key of HIDDEN_GROSS_LINE) delete copy[key];
      return copy;
    }) };
    for (const key of HIDDEN_GROSS_RO) delete next[key];
    return next;
  });
}

export function parsePhone(value) {
  return normalizePhone(value);
}

export function parseText(value) {
  if (value == null) return '';
  return String(value).trim();
}

export function parseMoney(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  const number = Number(text.replace(/[$,]/g, ''));
  return Number.isFinite(number) ? number : null;
}

export function parseDays(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function parseBool(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (text === 'true') return true;
  if (text === 'false') return false;
  return null;
}

export function parseDate(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(value) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const text = String(value).trim();
  if (!text) return null;
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : text;
}

export function parseList(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  return String(value)
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeFlag(flag) {
  const trimmed = String(flag).trim();
  const lower = trimmed.toLowerCase();
  return FLAG_LABELS[lower] ? lower : trimmed;
}
