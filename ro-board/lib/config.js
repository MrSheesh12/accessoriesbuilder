/**
 * Live mode is anything with SHEET_ID. DEMO_MODE is ignored in that case
 * so fake rows can never mix with the real sheet.
 */
export function resolveConfig(env = {}) {
  const sheetId = String(env.SHEET_ID || '').trim();
  const demoFlag = /^(1|true|yes)$/i.test(String(env.DEMO_MODE || '').trim());
  const passcode = String(env.APP_PASSCODE || '');
  const secret = String(env.SESSION_SECRET || '');
  const serviceAccountJson = String(env.GOOGLE_SERVICE_ACCOUNT_JSON || '');
  const snapshotAt = String(env.DEMO_SNAPSHOT_AT || '').trim();

  if (sheetId) {
    const missing = [];
    if (!secret) missing.push('SESSION_SECRET');
    if (!passcode) missing.push('APP_PASSCODE');
    if (!serviceAccountJson) missing.push('GOOGLE_SERVICE_ACCOUNT_JSON');
    return {
      ok: missing.length === 0,
      demo: false,
      open: false,
      missing,
      sheetId,
      passcode,
      secret,
      serviceAccountJson,
      snapshotAt: '',
    };
  }

  if (!demoFlag) {
    const missing = ['SHEET_ID'];
    if (!secret) missing.push('SESSION_SECRET');
    if (!passcode) missing.push('APP_PASSCODE');
    if (!serviceAccountJson) missing.push('GOOGLE_SERVICE_ACCOUNT_JSON');
    return {
      ok: false,
      demo: false,
      open: false,
      missing,
      sheetId: '',
      passcode,
      secret,
      serviceAccountJson,
      snapshotAt: '',
    };
  }

  if (passcode && !secret) {
    return {
      ok: false,
      demo: true,
      open: false,
      missing: ['SESSION_SECRET'],
      sheetId: '',
      passcode,
      secret,
      serviceAccountJson,
      snapshotAt,
    };
  }

  return {
    ok: true,
    demo: true,
    open: !passcode,
    missing: [],
    sheetId: '',
    passcode,
    secret,
    serviceAccountJson,
    snapshotAt,
  };
}
