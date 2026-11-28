/** Shared board rules for the phone UI and the unit tests. */

const PT = 'America/Los_Angeles';

export function displayCustomer(name) {
  const text = String(name || '').trim();
  return text || 'Unknown customer';
}

export function displayVehicle(name) {
  const text = String(name || '').trim();
  return text || 'Unknown vehicle';
}

export function displayDash(value) {
  if (value == null || String(value).trim() === '') return '—';
  return String(value);
}

export function emptyMessage({ bucketLabel = '', query = '', flags = [], narrowed = false, total = 0 } = {}) {
  if (query.trim() || flags.length || narrowed) return 'No repair orders match.';
  if (bucketLabel) return `No repair orders in ${bucketLabel}.`;
  if (!total) return 'No repair orders on this update.';
  return 'No repair orders match.';
}

export const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

export function digitsOnly(value) {
  return String(value ?? '').replace(/\D/g, '');
}

export function normalizePhone(value) {
  const digits = digitsOnly(value);
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

export function callAction(value) {
  const digits = normalizePhone(value);
  if (digits.length !== 10) return null;
  return {
    href: `tel:+1${digits}`,
    label: `Call (${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`,
  };
}

/** Full 10-digit match, or an exact last-4 match. Shorter fragments do not match. */
export function matchesPhone(phone, query) {
  const q = digitsOnly(query);
  const stored = digitsOnly(phone);
  if (!q || stored.length < 4) return false;
  if (q.length >= 10) return stored.endsWith(q.slice(-10));
  if (q.length === 4) return stored.endsWith(q);
  return false;
}

export function matchesSearch(ro, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  if (String(ro.ro || '').toLowerCase().includes(q)) return true;
  const queryDigits = digitsOnly(query);
  if (queryDigits.length === 4 && String(ro.ro || '').endsWith(queryDigits)) return true;
  if (String(ro.customer || '').toLowerCase().includes(q)) return true;
  if (String(ro.vehicle || '').toLowerCase().includes(q)) return true;
  const vin = String(ro.vin || '').replace(/\s+/g, '');
  const vin6 = vin.length >= 6 ? vin.slice(-6).toLowerCase() : '';
  if (vin6 && (vin6.includes(q) || q.includes(vin6))) return true;
  if ((ro.partNumbers || []).some((part) => String(part).toLowerCase().includes(q))) return true;
  return matchesPhone(ro.customerPhone, query);
}

export function buildPanels(ros, buckets) {
  const stages = buckets.filter((bucket) => bucket.id !== 'flags' && bucket.id !== 'unassigned');
  const panels = stages.map((bucket, index) => ({ ...bucket, roman: ROMAN[index], rows: [] }));
  const byLabel = new Map(panels.map((panel) => [panel.label, panel]));
  const unassigned = { id: 'unassigned', label: 'Unassigned', rows: [] };
  for (const ro of ros) {
    const panel = byLabel.get(ro.bucket) || unassigned;
    panel.rows.push(ro);
  }
  if (unassigned.rows.length) panels.push(unassigned);
  return panels.map((panel) => ({
    ...panel,
    count: panel.rows.length,
    flagged: panel.rows.filter((ro) => ro.flags.length > 0).length,
  }));
}

export function roNumberTone(ro) {
  return ro.flags.length > 0 ? 'flagged' : 'plain';
}

export function phoneMatchNote(ro, query) {
  if (!matchesPhone(ro.customerPhone, query)) return '';
  const stored = digitsOnly(ro.customerPhone);
  return stored.length >= 4 ? `📞 ${stored.slice(-4)}` : '';
}

/**
 * Each new value replaces the previous query. Phone digits are never kept
 * after the box is cleared or the text changes.
 */
export function createSearch() {
  let query = '';
  return {
    get query() {
      return query;
    },
    set(value) {
      query = String(value ?? '');
      return query;
    },
    clear() {
      query = '';
      return query;
    },
    results(ros, criteria = {}) {
      return filterBoard(ros, { ...criteria, query });
    },
  };
}

export function filterBoard(ros, criteria = {}) {
  const flags = criteria.flags || [];
  const techs = criteria.techs || [];
  const sales = criteria.sales || [];
  const models = criteria.models || [];
  const payments = criteria.payments || [];
  const query = String(criteria.query || '').trim().toLowerCase();
  return ros.filter((ro) => {
    if (criteria.bucket === 'flags' && ro.flags.length === 0) return false;
    if (criteria.bucket && criteria.bucket !== 'flags' && ro.bucketKey !== criteria.bucket) return false;
    for (const flag of flags) {
      if (!ro.flags.includes(flag)) return false;
    }
    if (criteria.advisor && ro.advisor !== criteria.advisor) return false;
    if (techs.length && !techs.includes(ro.tech)) return false;
    if (sales.length && !sales.includes(ro.salesperson)) return false;
    if (models.length && !models.includes(ro.vehicleModel)) return false;
    if (payments.length && !payments.includes(ro.paymentStatus)) return false;
    if (query && !matchesSearch(ro, query)) return false;
    return true;
  });
}

export function formatMonthDay(isoDate) {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function calendarDateInPT(iso) {
  const parsed = Date.parse(iso || '');
  if (!Number.isFinite(parsed)) return '';
  const parts = ptParts(new Date(parsed));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function isPaymentCheckOld(checked, referenceIso) {
  const day = String(checked || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ref = calendarDateInPT(referenceIso || new Date().toISOString());
  if (!ref) return false;
  return dayNumber(ref) - dayNumber(day) > 3;
}

export function partialPaymentNote(ro, referenceIso) {
  if (ro.paymentStatus !== 'Partial' || !ro.paymentCheckedDate) return null;
  return {
    text: `Payment checked ${formatMonthDay(ro.paymentCheckedDate)}`,
    old: isPaymentCheckOld(ro.paymentCheckedDate, referenceIso),
  };
}

/**
 * Scheduled runs are 7:30 AM PT, Monday–Saturday. Sunday uses Saturday.
 * A run may finish up to 20 minutes late; the cutoff stays 7:30 so a 7:50
 * stamp is still today's snapshot. B1 is the time we compare.
 */
export function mostRecentScheduledRun(now = Date.now()) {
  const parts = ptParts(new Date(now));
  let year = Number(parts.year);
  let month = Number(parts.month);
  let day = Number(parts.day);
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  for (let i = 0; i < 8; i += 1) {
    const weekday = weekdayOf(year, month, day);
    const happened = i > 0 || minutes >= (7 * 60 + 30);
    if (weekday !== 'Sun' && happened) return zonedTimeToUtc(year, month, day, 7, 30);
    const prev = shiftDate(year, month, day, -1);
    year = prev.year;
    month = prev.month;
    day = prev.day;
  }
  return now;
}

export function isSnapshotStale(lastUpdated, now = Date.now()) {
  const updated = Date.parse(lastUpdated || '');
  if (!Number.isFinite(updated)) return true;
  return updated < mostRecentScheduledRun(now);
}

function dayNumber(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86400000);
}

function ptParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PT,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);
  const bag = {};
  for (const part of parts) bag[part.type] = part.value;
  return bag;
}

function zonedTimeToUtc(year, month, day, hour, minute) {
  let utc = Date.UTC(year, month - 1, day, hour + 8, minute);
  for (let i = 0; i < 4; i += 1) {
    const got = ptParts(new Date(utc));
    const gotUtc = Date.UTC(
      Number(got.year),
      Number(got.month) - 1,
      Number(got.day),
      Number(got.hour),
      Number(got.minute),
    );
    const want = Date.UTC(year, month - 1, day, hour, minute);
    const diff = want - gotUtc;
    utc += diff;
    if (diff === 0) break;
  }
  return utc;
}

function shiftDate(year, month, day, delta) {
  const next = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

function weekdayOf(year, month, day) {
  return ptParts(new Date(zonedTimeToUtc(year, month, day, 12, 0))).weekday;
}
