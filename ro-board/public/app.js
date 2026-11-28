import {
  buildPanels,
  callAction,
  createSearch,
  displayCustomer,
  displayDash,
  displayVehicle,
  emptyMessage,
  partialPaymentNote,
  phoneMatchNote,
  roNumberTone,
} from '/view.js';

const searchState = createSearch();
const ADVISOR_PREFERENCE_KEY = 'ro-board.my-advisor';

const KNOWN_BUCKETS = new Set([
  'Needs pricing',
  'Approval & Waiting',
  'Parts ordered',
  'Parts arrived - needs scheduling',
  'Scheduled',
  'Dispatch / In progress',
  'Completed - unpaid',
  'Paid & closed',
]);

const ICON_PATHS = {
  no_tech: 'M15 19v-1a3.5 3.5 0 0 0-3.5-3.5h-4A3.5 3.5 0 0 0 4 18v1M8.5 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M4 4l16 16',
  zero_line: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M8 12h8',
  wrong_labor_type: 'M14.5 6.5l3-3 3 3-3 3M15.5 7.5l-8 8-3 1 1-3 8-8',
  customer_not_updated: 'M5 6h14v8H8l-3 3V6zM4 20L20 4',
  return_needed: 'M4 9h11a4 4 0 1 1 0 8H9M4 9l3-3M4 9l3 3',
  unpaid_7d: 'M12 2v20M17 6.5c0-1.8-2-3-5-3s-5 1.2-5 3 2 2.8 5 3.5 5 1.6 5 3.5-2 3-5 3-5-1.2-5-3',
  no_prices: 'M3 12l8-8h7v7l-8 8zM16 8h.01',
  other: 'M6 4v16M6 4h9l-2 4 2 4H6',
};

const moneyFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const state = {
  board: null,
  query: '',
  bucket: '',
  techs: new Set(),
  sales: new Set(),
  models: new Set(),
  payments: new Set(),
  flags: new Set(),
  myAdvisor: readAdvisorPreference(),
  selected: null,
  expanded: '',
  collapsed: new Set(),
  tab: 'board',
  filtersOpen: false,
  loginError: '',
  loadError: '',
};

const app = document.querySelector('#app');
let boardRequest = null;

boot();

async function boot() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  document.addEventListener('visibilitychange', refreshOnResume);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) refreshOnResume();
  });
  await loadBoard(false);
}

function refreshOnResume() {
  if (document.visibilityState === 'visible' && (state.board || state.loadError)) loadBoard(true);
}

async function loadBoard(refresh) {
  if (boardRequest) return;
  const controller = new AbortController();
  boardRequest = controller;
  state.loadError = '';
  const refreshButton = document.querySelector('#refresh');
  if (refreshButton) {
    refreshButton.disabled = true;
    refreshButton.textContent = '…';
  }
  const retry = document.querySelector('#retry');
  if (retry) retry.disabled = true;
  try {
    const response = await fetch(refresh ? '/api/board?refresh=1' : '/api/board', {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    if (response.status === 401) {
      state.board = null;
      state.selected = null;
      state.expanded = '';
      closeFilters();
      return;
    }
    if (!response.ok) {
      state.loadError = state.board
        ? 'Could not refresh. Showing the last copy.'
        : 'The board could not be loaded.';
      return;
    }
    const board = await response.json();
    if (controller.signal.aborted) return;
    state.board = board;
    if (state.expanded && !state.board.ros.some((ro) => ro.ro === state.expanded)) {
      state.expanded = '';
    }
  } catch {
    if (controller.signal.aborted) return;
    state.loadError = state.board
      ? 'Could not refresh. Showing the last copy.'
      : 'Could not reach the board.';
  } finally {
    if (boardRequest === controller) {
      boardRequest = null;
      if (!state.board && state.loadError) renderOffline();
      else render();
    }
  }
}

function render() {
  if (!state.board) {
    renderLogin();
    return;
  }
  renderBoard();
}

function renderLogin() {
  document.title = 'RO Board';
  app.replaceChildren();
  const form = el('form', { id: 'login-form', class: 'login' });
  form.append(
    el('h1', {}, ['RO Board']),
    el('p', { class: 'lede' }, ['Accessory repair orders']),
    el('div', { class: 'stack' }, [
      el('label', { for: 'passcode' }, ['Passcode']),
      el('input', {
        id: 'passcode',
        name: 'passcode',
        type: 'password',
        autocomplete: 'current-password',
        autocapitalize: 'off',
        autocorrect: 'off',
        spellcheck: 'false',
        required: 'true',
      }),
    ]),
    el('p', { id: 'login-error', class: 'login-error', role: 'alert' }, [state.loginError]),
    el('button', { class: 'primary', type: 'submit' }, ['Unlock']),
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const passcode = form.querySelector('#passcode').value;
    const button = form.querySelector('button');
    button.disabled = true;
    state.loginError = '';
    form.querySelector('#login-error').textContent = '';
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      if (response.status === 429) {
        state.loginError = 'Too many tries. Wait a few minutes and try again.';
        renderLogin();
        return;
      }
      if (response.status === 503) {
        state.loginError = 'Sign-in is not configured.';
        renderLogin();
        return;
      }
      if (!response.ok) {
        state.loginError = 'That passcode did not match.';
        renderLogin();
        return;
      }
      state.loginError = '';
      await loadBoard(false);
    } catch {
      state.loginError = 'Could not reach the board.';
      renderLogin();
    }
  });
  app.append(form);
  const input = form.querySelector('#passcode');
  input.focus();
}

function renderMessage(message) {
  document.title = 'RO Board';
  app.replaceChildren(el('p', { class: 'boot' }, [message]));
}

function retryButton(action) {
  const button = el('button', { id: 'retry', class: 'primary retry', type: 'button' }, ['Retry']);
  button.disabled = Boolean(boardRequest);
  button.addEventListener('click', action);
  return button;
}

function renderOffline(message = state.loadError, retry = () => loadBoard(true)) {
  document.title = 'RO Board';
  app.replaceChildren(el('div', { class: 'loading-screen', id: 'offline' }, [
    el('p', { class: 'loading-mark' }, ['RO Board']),
    el('p', { role: 'alert' }, [message]),
    retryButton(retry),
  ]));
}

function renderBoard() {
  document.title = 'RO Board';
  const board = state.board;
  app.replaceChildren();
  const refresh = el('button', { id: 'refresh', class: 'bar-btn', type: 'button' }, [boardRequest ? '…' : 'Refresh']);
  refresh.disabled = Boolean(boardRequest);
  refresh.addEventListener('click', () => loadBoard(true));
  const bar = el('header', { class: 'dealer-bar' }, [
    el('h1', { class: 'brand' }, ['RO Board']),
    el('div', { class: 'bar-side' }, [
      el('p', { id: 'updated', class: 'updated' }, [formatUpdated(board.lastUpdated)]),
      refresh,
    ]),
  ]);
  const signOut = board.gate === false
    ? null
    : el('button', { id: 'logout', class: 'tab', type: 'button' }, ['Logout']);
  if (signOut) signOut.addEventListener('click', () => { logout(); });
  const filters = el('button', { id: 'open-filters', class: 'tab', type: 'button' }, [filterLabel()]);
  filters.addEventListener('click', openFilters);
  const boardTab = el('button', {
    type: 'button',
    class: 'tab',
    'data-tab': 'board',
    'aria-pressed': state.tab === 'board' ? 'true' : 'false',
  }, ['Board']);
  const searchTab = el('button', {
    type: 'button',
    class: 'tab',
    'data-tab': 'search',
    'aria-pressed': state.tab === 'search' ? 'true' : 'false',
  }, ['Search']);
  boardTab.addEventListener('click', () => { state.tab = 'board'; render(); });
  searchTab.addEventListener('click', () => { state.tab = 'search'; render(); });
  const tabs = el('nav', { class: 'tabs' }, [boardTab, searchTab, filters, renderAdvisorButton(), signOut]);
  const searchForm = el('form', { id: 'search-form', class: 'search-form', role: 'search' });
  const search = el('input', {
    id: 'search',
    class: 'search',
    type: 'search',
    placeholder: 'Go to RO...',
    'aria-label': 'Search repair orders',
    autocomplete: 'off',
    value: state.query,
  });
  const commitQuery = () => {
    state.query = searchState.set(search.value);
    updateList();
  };
  search.addEventListener('input', commitQuery);
  search.addEventListener('search', commitQuery);
  search.addEventListener('change', commitQuery);
  const go = el('button', { class: 'search-go', type: 'submit', 'aria-label': 'Search' }, ['Search']);
  searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    commitQuery();
  });
  searchForm.append(search, go);
  const banners = el('div', { class: 'banners' });
  if (board.stale) {
    banners.append(el('p', { id: 'stale-banner', class: 'stale', role: 'status' }, [
      'This update is older than the latest 7:30 AM PT run.',
    ]));
  }
  const loadError = state.loadError || board.loadWarning;
  if (loadError) {
    banners.append(el('div', { class: 'load-error load-error-with-retry' }, [
      el('p', { id: 'load-error', role: 'alert' }, [loadError]),
      retryButton(() => loadBoard(true)),
    ]));
  }
  if (board.warnings?.length) banners.append(el('p', { id: 'data-warning', class: 'load-error', role: 'alert' }, [board.warnings.join(' ')]));
  banners.append(el('p', { id: 'filter-status', class: 'filter-status', role: 'status' }));
  app.append(bar, tabs, searchForm, renderFlagChips(), banners, el('main', { id: 'list', class: 'list' }), renderTotals([]));
  updateList();
  if (state.tab === 'search') search.focus();
  if (state.filtersOpen) openFilters();
}

function updateList() {
  const list = document.querySelector('#list');
  const searching = Boolean(state.query.trim());
  const narrowed = Boolean(filterCount() || activeAdvisor());
  const ros = visibleRos();
  const filterStatus = document.querySelector('#filter-status');
  if (narrowed) {
    const matches = searchState.results(state.board.ros).length;
    filterStatus.textContent = ros.length < matches
      ? `Filters show ${ros.length} of ${matches} ${searching ? 'matching ' : ''}ROs.`
      : 'Filters active.';
  } else {
    filterStatus.textContent = '';
  }
  list.replaceChildren();
  if (ros.length === 0) {
    list.append(el('p', { id: 'empty-state', class: 'empty' }, [
      emptyMessage({
        query: state.query,
        flags: [...state.flags],
        narrowed,
        total: state.board.ros.length,
      }),
    ]));
  }
  buildPanels(ros, state.board.buckets).forEach((panel, index) => {
    if ((!searching && !narrowed) || panel.count) list.append(renderPanel(panel, index, searching));
  });
  const totals = document.querySelector('.totals');
  totals.replaceWith(renderTotals(ros));
  const filters = document.querySelector('#open-filters');
  if (filters) filters.textContent = filterLabel();
  const advisor = document.querySelector('#my-advisor');
  if (advisor) advisor.setAttribute('aria-pressed', String(Boolean(activeAdvisor())));
}

function renderPanel(panel, index, searching) {
  const open = searching || !state.collapsed.has(panel.id);
  const tone = panel.roman && index <= 3 ? 'tone-early' : (panel.roman && index <= 5 ? 'tone-active' : 'tone-closed');
  const title = panel.roman ? `${panel.roman} · ${panel.label}` : panel.label;
  const head = el('button', {
    type: 'button',
    class: `panel-head ${tone}`,
    'data-bucket': panel.id,
    'data-count': String(panel.count),
    'data-flagged': String(panel.flagged),
    'aria-expanded': open ? 'true' : 'false',
    'aria-disabled': searching ? 'true' : null,
  }, [
    el('span', { class: 'panel-title' }, [`${title} (${panel.count})`]),
    panel.flagged > 0 ? el('span', { class: 'flag-badge' }, [`+${panel.flagged}`]) : null,
  ]);
  head.addEventListener('click', () => {
    if (searching) return;
    if (state.collapsed.has(panel.id)) state.collapsed.delete(panel.id);
    else state.collapsed.add(panel.id);
    updateList();
  });
  const body = el('div', { class: 'panel-body' });
  if (open) {
    if (panel.rows.length === 0) body.append(el('p', { class: 'empty' }, ['No repair orders in this bucket.']));
    panel.rows.forEach((ro, rowIndex) => body.append(renderCard(ro, rowIndex)));
  }
  return el('section', { class: 'panel' }, [head, body]);
}

function renderFlagChips() {
  const row = el('div', { id: 'flag-chips', class: 'chips flag-row' });
  const flags = state.board.filters.flags;
  for (const flag of flags) {
    const count = state.board.ros.filter((ro) => ro.flags.includes(flag)).length;
    const button = el('button', {
      type: 'button',
      class: 'chip',
      'data-flag': flag,
      'aria-pressed': state.flags.has(flag) ? 'true' : 'false',
    }, [labelFor(flag), el('span', { class: 'count' }, [String(count)])]);
    button.addEventListener('click', () => {
      if (state.flags.has(flag)) state.flags.delete(flag);
      else state.flags.add(flag);
      updateList();
      renderFlagChipState();
    });
    row.append(button);
  }
  if (state.flags.size) {
    const clear = el('button', { type: 'button', id: 'clear-flags', class: 'chip' }, ['Clear flags']);
    clear.addEventListener('click', () => {
      state.flags.clear();
      updateList();
      renderFlagChipState();
    });
    row.append(clear);
  }
  return row;
}

function renderFlagChipState() {
  const row = document.querySelector('#flag-chips');
  if (!row) return;
  row.replaceWith(renderFlagChips());
}

function renderCard(ro, rowIndex) {
  const block = el('article', { class: `ro-block ${rowIndex % 2 ? 'zebra' : ''}`, 'data-ro': ro.ro });
  const customer = displayCustomer(ro.customer);
  const vehicle = displayVehicle(ro.vehicle);
  const tone = roNumberTone(ro);
  const button = el('button', { type: 'button', class: 'card', 'aria-expanded': state.expanded === ro.ro ? 'true' : 'false' });
  button.setAttribute('aria-label', [
    `RO ${ro.ro}`,
    customer,
    vehicle,
    formatDays(ro.daysOpen),
    formatMoney(ro.cardTotal),
    ro.paymentStatus,
    tone === 'flagged' ? 'flagged' : '',
  ].filter(Boolean).join(', '));
  const number = el('span', { class: `ro-num ${tone}` }, [ro.ro]);
  if (tone === 'flagged') number.append(el('span', { class: 'flag-mark', 'aria-hidden': 'true' }, ['⚑']));
  const phoneNote = phoneMatchNote(ro, state.query);
  const meta = phoneNote ? `${vehicle} · ${phoneNote}` : vehicle;
  button.append(
    el('span', { class: ro.paymentStatus === 'Paid' ? 'pay-sq paid' : 'pay-sq', 'aria-hidden': 'true' }),
    el('span', { class: 'line1' }, [number, el('span', { class: 'cust' }, [customer])]),
    el('span', { class: 'days' }, [formatDaysShort(ro.daysOpen)]),
    el('span', { class: 'meta' }, [meta]),
    el('span', { class: 'money' }, [formatMoney(ro.cardTotal)]),
  );
  button.addEventListener('click', () => {
    state.expanded = state.expanded === ro.ro ? '' : ro.ro;
    updateList();
  });
  block.append(button);
  if (state.expanded === ro.ro) block.append(renderExpansion(ro));
  return block;
}

function renderTotals(ros) {
  const roMoney = summarize(ros, 'cardTotal');
  const cells = [
    totalCell(String(ros.length), 'ROs', 0),
    totalCell(roMoney.text, 'RO total', roMoney.unknown),
  ];
  if (state.board.showGross) {
    cells.push(totalCell(summarize(ros, 'partsTotal').text, 'Parts', summarize(ros, 'partsTotal').unknown));
    cells.push(totalCell(summarize(ros, 'estGross').text, 'Est. gross', summarize(ros, 'estGross').unknown));
  }
  return el('footer', { class: 'totals' }, [
    el('div', { class: 'totals-inner' }, cells),
  ]);
}

function totalCell(value, label, unknown) {
  const cell = el('div', {}, [
    el('strong', {}, [value]),
    el('span', {}, [label]),
  ]);
  if (unknown > 0) cell.append(el('small', {}, [`${unknown} unknown`]));
  return cell;
}

function renderExpansion(ro) {
  const copy = el('button', { id: 'copy-ro', class: 'ghost', type: 'button' }, ['Copy RO']);
  copy.addEventListener('click', (event) => {
    event.stopPropagation();
    copyRo(ro.ro, copy);
  });
  const note = partialPaymentNote(ro, state.board.lastUpdated);
  const main = el('div', { id: 'detail', class: 'detail' });
  const parts = [
    el('div', { class: 'detail-actions' }, [renderPhone(ro), copy]),
    el('div', { class: 'detail-summary' }, [
      stat('Payment status', text(ro.paymentStatus)),
      stat('Open date', formatDate(ro.openDate)),
      stat('Promised date', formatDate(ro.promisedDate)),
      stat('Install date', formatDate(ro.installDate)),
    ]),
    note ? el('p', { class: note.old ? 'pay-note old' : 'pay-note', 'data-pay-checked': note.text }, [note.text]) : null,
    section('Lines', renderLines(ro)),
    section('Totals', renderMoneyTotals(ro)),
    section('Parts', renderParts(ro)),
    section('Latest chat', el('div', { class: 'note' }, [text(ro.chatLast)])),
    section('Notes', el('div', { class: 'note' }, [text(ro.notes)])),
    section('Flags', renderFlagWords(ro)),
    section('All fields', renderFields(ro)),
  ].filter(Boolean);
  main.append(...parts);
  return main;
}

function renderLines(ro) {
  const list = el('div', { class: 'line-list' });
  for (const line of ro.lines) {
    const partNumbers = line.partNumbers?.join(', ');
    list.append(el('div', { class: 'line-card' }, [
      el('strong', {}, [line.title || '—']),
      el('div', {}, [line.laborType || '—']),
      el('div', { class: 'line-money' }, [
        state.board.showGross
          ? `Labor ${formatMoney(line.laborAmount)} · Parts ${formatMoney(line.partsAmount)} · Total ${formatMoney(line.lineTotal)}`
          : formatMoney(line.lineTotal),
      ]),
      partNumbers ? el('div', {}, [partNumbers]) : null,
      el('div', { class: 'line-parts' }, [
        el('span', {}, ['Parts status ', el('strong', {}, [text(line.partsStatus)])]),
        el('span', {}, ['ETA ', el('strong', {}, [formatDate(line.partsEta)])]),
      ]),
    ]));
  }
  return list;
}

function renderMoneyTotals(ro) {
  const totals = [stat('RO total', formatMoney(ro.cardTotal))];
  if (state.board.showGross) totals.push(
    stat('Parts', formatMoney(ro.partsTotal)),
    stat('Labor', formatMoney(ro.laborTotal)),
    stat('Est. gross', formatMoney(ro.estGross), 'Labor total'),
  );
  return el('div', { class: 'totals-grid' }, totals);
}

function renderParts(ro) {
  return el('div', { class: 'parts-grid' }, [
    stat('Vendor', text(ro.vendor)),
    stat('Arrived', formatMaybeDate(ro.partsArrivedDate)),
  ]);
}

function renderFlagWords(ro) {
  if (ro.flags.length === 0) return el('div', { class: 'note' }, ['No flags']);
  const list = el('ul', { class: 'flag-list' });
  for (const flag of ro.flags) list.append(el('li', {}, [labelFor(flag)]));
  return list;
}

function renderFields(ro) {
  const rows = [
    ['RO number', ro.ro],
    ['Open date', formatDate(ro.openDate)],
    ['Promised date', formatDate(ro.promisedDate)],
    ['Days open', formatDays(ro.daysOpen)],
    ['Stage', text(ro.stage)],
    ['Bucket', text(ro.bucket)],
    ['Customer', displayCustomer(ro.customer)],
    ['DMS customer no.', text(ro.dmsCustomerNo)],
    ['Vehicle', displayVehicle(ro.vehicle)],
    ['VIN', text(ro.vin)],
    ['Advisor', text(ro.advisor)],
    ['Tech', text(ro.tech)],
    ['Salesperson', text(ro.salesperson)],
    ['Customer updated', formatBool(ro.customerUpdated)],
    ['Install date', formatDate(ro.installDate)],
    ['Job status', text(ro.jobStatus)],
    ['Payment status', text(ro.paymentStatus)],
    ['Payment checked', formatDate(ro.paymentCheckedDate)],
    ['Return needed', formatBool(ro.returnNeeded)],
    ['Shipped to customer', formatBool(ro.shippedToCustomer)],
    ['Part numbers', ro.partNumbers.length ? ro.partNumbers.join(', ') : '—'],
    ['Parts status', text(ro.partsStatus)],
    ['Vendor', text(ro.vendor)],
    ['Parts ETA', formatMaybeDate(ro.partsEta)],
    ['Parts arrived', formatMaybeDate(ro.partsArrivedDate)],
    ['Latest chat', text(ro.chatLast)],
    ['Notes', text(ro.notes)],
    ['Flags', ro.flags.length ? ro.flags.map(labelFor).join(', ') : '—'],
  ];
  const list = el('dl', { class: 'fields' });
  for (const [label, value] of rows) {
    list.append(el('div', {}, [el('dt', {}, [label]), el('dd', {}, [value])]));
  }
  return list;
}

function readAdvisorPreference() {
  try {
    const preference = JSON.parse(localStorage.getItem(ADVISOR_PREFERENCE_KEY));
    if (typeof preference?.name === 'string') {
      return { name: preference.name, enabled: preference.enabled === true };
    }
  } catch {
    // The board also works when browser storage is unavailable.
  }
  return { name: '', enabled: false };
}

function setAdvisorPreference(name, enabled) {
  state.myAdvisor = { name, enabled };
  try {
    localStorage.setItem(ADVISOR_PREFERENCE_KEY, JSON.stringify(state.myAdvisor));
  } catch {
    // Keep the preference for this page when storage is unavailable.
  }
  updateList();
}

function activeAdvisor() {
  const { name, enabled } = state.myAdvisor;
  return enabled && state.board.filters.advisors?.includes(name) ? name : '';
}

function renderAdvisorButton() {
  const advisors = state.board.filters.advisors;
  if (!advisors?.length) return null;
  const button = el('button', { id: 'my-advisor', class: 'tab', type: 'button' }, ['My advisor']);
  button.addEventListener('click', () => {
    if (advisors.includes(state.myAdvisor.name)) {
      setAdvisorPreference(state.myAdvisor.name, !state.myAdvisor.enabled);
    } else {
      openFilters();
      document.querySelector('#advisor-select').focus();
    }
  });
  return button;
}

function renderAdvisorChoice(advisors) {
  const select = el('select', { id: 'advisor-select', class: 'advisor-select' }, [
    el('option', { value: '' }, ['Choose advisor']),
    advisors.map((name) => el('option', { value: name }, [name])),
  ]);
  select.value = advisors.includes(state.myAdvisor.name) ? state.myAdvisor.name : '';
  select.addEventListener('change', () => setAdvisorPreference(select.value, Boolean(select.value)));
  return el('div', { class: 'advisor-choice' }, [
    el('label', { for: 'advisor-select' }, ['My advisor']),
    select,
  ]);
}

function openFilters() {
  state.filtersOpen = true;
  let backdrop = document.querySelector('#filters-backdrop');
  if (!backdrop) {
    backdrop = el('div', { id: 'filters-backdrop', class: 'backdrop' });
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeFilters();
    });
    document.body.append(backdrop);
  }
  const sheet = el('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'filters-title' });
  const done = el('button', { id: 'close-filters', class: 'primary', type: 'button' }, ['Done']);
  done.addEventListener('click', closeFilters);
  const clear = el('button', { id: 'clear-filters', class: 'ghost', type: 'button' }, ['Clear']);
  clear.addEventListener('click', () => {
    state.techs.clear();
    state.sales.clear();
    state.models.clear();
    state.payments.clear();
    state.flags.clear();
    setAdvisorPreference(state.myAdvisor.name, false);
    renderFlagChipState();
    openFilters();
  });
  const lock = el('button', { id: 'lock', class: 'ghost', type: 'button' }, ['Lock']);
  lock.addEventListener('click', logout);
  const body = el('div', { id: 'sheet-body' });
  const advisors = state.board.filters.advisors;
  if (advisors?.length) body.append(renderAdvisorChoice(advisors));
  addChoices(body, 'Tech', state.board.filters.techs, state.techs, 'tech');
  addChoices(body, 'Salesperson', state.board.filters.salespeople, state.sales, 'salesperson');
  addChoices(body, 'Vehicle model', state.board.filters.models, state.models, 'model');
  addChoices(body, 'Payment status', state.board.filters.paymentStatuses, state.payments, 'payment');
  addChoices(body, 'Flag', state.board.filters.flags, state.flags, 'flag', labelFor);
  sheet.append(
    el('div', { class: 'sheet-handle' }),
    el('div', { class: 'title-row' }, [el('h2', { id: 'filters-title' }, ['Filters'])]),
    body,
    el('div', { class: 'sheet-actions' }, [clear, done]),
    el('div', { class: 'sheet-actions' }, [lock]),
  );
  backdrop.replaceChildren(sheet);
  backdrop.hidden = false;
  done.focus();
}

function addChoices(parent, title, options, selected, kind, labeler = (value) => value) {
  if (!options || options.length === 0) return;
  const wrap = el('div', { class: 'choices' });
  options.forEach((option, index) => {
    const button = el('button', {
      type: 'button',
      class: 'choice',
      'data-kind': kind,
      'data-index': String(index),
      'aria-pressed': selected.has(option) ? 'true' : 'false',
    }, [labeler(option)]);
    button.addEventListener('click', () => {
      if (selected.has(option)) selected.delete(option);
      else selected.add(option);
      button.setAttribute('aria-pressed', selected.has(option) ? 'true' : 'false');
      updateList();
    });
    wrap.append(button);
  });
  parent.append(el('h3', {}, [title]), wrap);
}

function closeFilters() {
  state.filtersOpen = false;
  const backdrop = document.querySelector('#filters-backdrop');
  if (backdrop) backdrop.remove();
  const opener = document.querySelector('#open-filters');
  if (opener) opener.focus();
}

async function logout() {
  boardRequest?.abort();
  boardRequest = null;
  closeFilters();
  state.board = null;
  state.selected = null;
  state.expanded = '';
  state.query = searchState.clear();
  state.bucket = '';
  state.tab = 'board';
  state.collapsed.clear();
  state.techs.clear();
  state.sales.clear();
  state.models.clear();
  state.payments.clear();
  state.flags.clear();
  state.loadError = '';
  renderMessage('Signing out…');
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error('Sign-out failed');
    renderLogin();
  } catch {
    renderOffline('Could not finish signing out.', logout);
  }
}

function openRo(ro) {
  state.selected = ro;
  history.pushState({ ro }, '');
  render();
}

async function copyRo(ro, button) {
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(ro);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    const area = document.createElement('textarea');
    area.value = ro;
    area.setAttribute('readonly', '');
    area.className = 'clipboard-proxy';
    document.body.append(area);
    area.select();
    copied = document.execCommand('copy');
    area.remove();
  }
  button.textContent = copied ? 'Copied' : 'Copy failed';
  setTimeout(() => {
    if (button.isConnected) button.textContent = 'Copy RO';
  }, 1600);
}

function visibleRos() {
  return searchState.results(state.board.ros, {
    advisor: activeAdvisor(),
    bucket: state.bucket,
    flags: [...state.flags],
    techs: [...state.techs],
    sales: [...state.sales],
    models: [...state.models],
    payments: [...state.payments],
  });
}

function findRo(number) {
  return state.board.ros.find((ro) => ro.ro === number) || null;
}

function filterCount() {
  return state.techs.size + state.sales.size + state.models.size + state.payments.size + state.flags.size;
}

function filterLabel() {
  const count = filterCount();
  return count ? `Filters ${count}` : 'Filters';
}

function section(title, node) {
  return el('section', { class: 'section' }, [el('h2', {}, [title]), node]);
}

function stat(label, value, hint) {
  const node = el('div', { class: 'stat' }, [
    el('span', {}, [label]),
    el('strong', {}, [value]),
  ]);
  if (hint) node.append(el('span', { class: 'hint' }, [hint]));
  return node;
}

function iconEl(code) {
  const wrap = document.createElement('span');
  wrap.className = 'flag-icon';
  wrap.title = labelFor(code);
  const path = ICON_PATHS[code] || ICON_PATHS.other;
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="${path}"/></svg>`;
  return wrap;
}

function labelFor(code) {
  const labels = state.board?.flagLabels || {};
  if (labels[code]) return labels[code];
  const raw = String(code || '').replace(/_/g, ' ').trim();
  if (!raw) return '';
  return raw.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function bucketClass(ro) {
  return KNOWN_BUCKETS.has(ro.bucket) ? `b-${ro.bucketKey}` : 'b-other';
}

function paymentClass(status) {
  const key = String(status || '').toLowerCase();
  return ['paid', 'unpaid', 'partial', 'unknown'].includes(key) ? `pay-${key}` : 'pay-unknown';
}

function summarize(ros, key) {
  let sum = 0;
  let known = 0;
  let unknown = 0;
  for (const ro of ros) {
    if (ro[key] == null) unknown += 1;
    else {
      sum += ro[key];
      known += 1;
    }
  }
  return {
    text: known ? formatMoney(Math.round((sum + Number.EPSILON) * 100) / 100) : '—',
    unknown,
  };
}

function formatMoney(value) {
  if (value == null || value === '') return '—';
  return moneyFormat.format(value);
}

function formatDays(value) {
  if (value == null) return '—';
  const rounded = Math.round(value * 10) / 10;
  return `${rounded} ${rounded === 1 ? 'day' : 'days'}`;
}

function formatDaysShort(value) {
  if (value == null) return '—';
  return `${Math.round(value)}d`;
}

function renderPhone(ro) {
  const call = callAction(ro.customerPhone);
  return call ? el('a', { class: 'ghost detail-call', href: call.href }, [call.label]) : null;
}

function formatBool(value) {
  if (value == null) return '—';
  return value ? 'Yes' : 'No';
}

function formatDate(value) {
  if (value == null || value === '') return '—';
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(value);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function formatMaybeDate(value) {
  if (value == null || value === '') return '—';
  return String(value).split(' · ').map((part) => formatDate(part)).join(' · ');
}

function formatUpdated(iso) {
  const parsed = Date.parse(iso || '');
  if (!Number.isFinite(parsed)) return 'Updated — PT';
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(parsed));
  return `Updated ${formatted} PT`;
}

function text(value) {
  if (value == null || String(value).trim() === '') return '—';
  return String(value);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeFilters();
});
