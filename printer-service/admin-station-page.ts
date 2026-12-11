import { adminDocument } from './admin-page';

/** The passkey-authenticated station controls page: queue toggle, number reset and tally reset. */
export function stationPage(nonce: string, host: string) {
  return adminDocument({
    nonce,
    host,
    title: 'Station',
    body: `<main>
<div class="column">
<section class="card" aria-labelledby="station-title">
<div class="top">
<span id="badge" class="badge">Checking</span>
<button type="button" class="link" id="refresh"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>Check again</button>
</div>
<div class="status" role="status">
<h2 id="station-title">Station controls</h2>
<p class="detail">Order pads pick up changes within a few seconds.</p>
<p class="small" id="checked"></p>
</div>
<div class="actions"><button type="button" class="primary large" id="retry" hidden>Try again</button></div>
</section>
<p class="note notice" id="notice" hidden></p>
<section class="alert" id="alert" role="alert" hidden>
<span class="alert-title"><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/></svg><span id="alert-title"></span></span>
<p class="body" id="alert-text"></p>
<button type="button" class="danger-solid" id="check-status">Check station status</button>
</section>
<section class="card" id="queue-card" aria-labelledby="queue-title" hidden>
<div class="top">
<h2 class="eyebrow" id="queue-title">On the Grill queue</h2>
<span id="queue-badge" class="badge">Off</span>
</div>
<p class="detail" id="queue-detail"></p>
<div class="actions"><button type="button" class="primary large" id="toggle-queue" aria-pressed="false">Turn queue on</button></div>
</section>
<section class="card" id="tally-card" aria-labelledby="tally-title" hidden>
<div class="top">
<h2 class="eyebrow" id="tally-title">Today’s taco tally</h2>
<span id="tally-badge" class="badge">0 tacos</span>
</div>
<div class="metrics" aria-label="Taco tally">
<div class="metric"><span class="metric-value" id="metric-tacos">0</span><span class="metric-label">Tacos today</span></div>
</div>
<p class="detail">Starts today’s taco tally over at 0 without changing order numbers. Printed tickets and order history are never deleted.</p>
<p class="note" id="tally-note" hidden></p>
<div class="actions"><button type="button" class="danger large" id="reset-tally">Reset taco tally</button></div>
</section>
<section class="card" id="numbering-card" aria-labelledby="numbering-title" hidden>
<div class="top">
<h2 class="eyebrow" id="numbering-title">Order numbers</h2>
<span id="next-badge" class="badge">Next #0001</span>
</div>
<div class="metrics" aria-label="Order numbering">
<div class="metric"><span class="metric-value" id="metric-next">#0001</span><span class="metric-label">Next order</span></div>
<div class="metric"><span class="metric-value" id="metric-open">0</span><span class="metric-label">Open orders</span></div>
</div>
<p class="detail">Starts order numbers over at #0001 without changing today’s taco tally. Printed tickets and order history are never deleted.</p>
<p class="note" id="reset-note" hidden></p>
<div class="actions"><button type="button" class="danger large" id="reset-numbers">Reset order numbers</button></div>
</section>
<p class="footnote"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></svg>Only devices signed in with a registered admin passkey can open this page. Each change runs once and is never retried. Resets ask first.</p>
</div>
</main>
<dialog id="confirm" aria-labelledby="confirm-title">
<form method="dialog">
<h2 id="confirm-title"></h2>
<p class="detail" id="confirm-detail"></p>
<div class="row">
<button type="button" class="ghost" id="cancel">Cancel</button>
<button type="button" class="danger-solid" id="go"></button>
</div>
</form>
</dialog>
`,
    script: `const $ = (id) => document.getElementById(id);
const icons = {
  check: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
};
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const pad = (n) => '#' + String(n).padStart(4, '0');
const clock = (date) => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const lost = 'The change may already have happened. Nothing was retried. Check station status before trying again.';
let state = { kind: 'loading' };
let busy = false;
let pendingConfirm;
function render() {
  const s = state;
  const ready = s.kind === 'ready';
  const badge = $('badge');
  badge.className = 'badge' + (busy ? ' busy' : ready ? ' active' : s.kind === 'unavailable' ? ' unavailable' : '');
  badge.textContent = busy ? 'Saving' : ready ? 'Ready' : s.kind === 'unavailable' ? 'Can’t reach the station' : 'Checking';
  $('checked').textContent = busy ? 'Wait for the result. Don’t close this page.'
    : s.kind === 'unavailable' ? s.error
    : s.checkedAt ? 'Checked ' + clock(s.checkedAt) + '.' : '';
  $('retry').hidden = s.kind !== 'unavailable';
  $('queue-card').hidden = !ready;
  $('tally-card').hidden = !ready;
  $('numbering-card').hidden = !ready;
  for (const id of ['refresh', 'retry', 'check-status', 'go']) $(id).disabled = busy;
  if (!ready) return;
  const qBadge = $('queue-badge');
  qBadge.className = 'badge' + (s.trackingEnabled ? ' active' : '');
  qBadge.textContent = s.trackingEnabled ? 'On' : 'Off';
  $('queue-detail').textContent = s.trackingEnabled
    ? 'The order queue is turned on. Staff can open On the Grill from Order tools to track and mark orders done.'
    : 'The order queue is turned off. Order pads hide the On the Grill link, while printed orders are still recorded in the database.';
  const toggleBtn = $('toggle-queue');
  toggleBtn.disabled = busy;
  toggleBtn.className = (s.trackingEnabled ? 'secondary' : 'primary') + ' large';
  toggleBtn.setAttribute('aria-pressed', String(s.trackingEnabled));
  toggleBtn.textContent = s.trackingEnabled ? 'Turn queue off' : 'Turn queue on';
  $('tally-badge').textContent = plural(s.tacosToday, 'taco');
  $('metric-tacos').textContent = String(s.tacosToday);
  const tallyEmpty = s.tacosToday === 0;
  const tallyNote = $('tally-note');
  if (tallyEmpty) {
    tallyNote.className = 'note';
    tallyNote.textContent = 'Today’s taco tally is already 0.';
    tallyNote.hidden = false;
  } else {
    tallyNote.hidden = true;
  }
  $('reset-tally').disabled = busy || tallyEmpty;
  $('next-badge').textContent = 'Next ' + pad(s.nextNumber);
  $('metric-next').textContent = pad(s.nextNumber);
  $('metric-open').textContent = String(s.openOrders);
  const blockedByOpen = s.trackingEnabled && s.openOrders > 0;
  const alreadyReset = s.lastNumber === 0 && s.openOrders === 0;
  const note = $('reset-note');
  if (blockedByOpen) {
    note.className = 'note failed';
    note.textContent = plural(s.openOrders, 'order') + (s.openOrders === 1 ? ' is' : ' are') + ' still open on the grill. Mark ' + (s.openOrders === 1 ? 'it' : 'them') + ' done first before resetting order numbers.';
    note.hidden = false;
  } else if (!s.trackingEnabled && s.openOrders > 0) {
    note.className = 'note';
    note.textContent = plural(s.openOrders, 'uncompleted order') + ' recorded while the queue was off will be marked done automatically when you reset.';
    note.hidden = false;
  } else if (alreadyReset) {
    note.className = 'note';
    note.textContent = 'The next order is already #0001.';
    note.hidden = false;
  } else {
    note.hidden = true;
  }
  $('reset-numbers').disabled = busy || blockedByOpen || alreadyReset;
}
function accept(body) {
  if (
    !body ||
    typeof body.trackingEnabled !== 'boolean' ||
    !Number.isSafeInteger(body.lastNumber) ||
    !Number.isSafeInteger(body.nextNumber) ||
    !Number.isSafeInteger(body.openOrders) ||
    !Number.isSafeInteger(body.tacosToday)
  )
    throw new Error('The station sent unexpected status data. Check again.');
  state = {
    kind: 'ready',
    trackingEnabled: body.trackingEnabled,
    lastNumber: body.lastNumber,
    nextNumber: body.nextNumber,
    openOrders: body.openOrders,
    tacosToday: body.tacosToday,
    checkedAt: new Date(),
  };
}
function showAlert(title, text) {
  $('alert-title').textContent = title;
  $('alert-text').textContent = text;
  $('alert').hidden = false;
}
function showNotice(text) {
  $('notice').innerHTML = icons.check + '<span></span>';
  $('notice').lastChild.textContent = text;
  $('notice').hidden = false;
}
async function refresh() {
  if (busy) return;
  try {
    const response = await fetch('/api/admin/station', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (response.status === 401) { location.reload(); return; }
    const body = await response.json();
    if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : '');
    accept(body);
  } catch (error) {
    state = { kind: 'unavailable', error: error.message || 'Check that the station and its database are running, then check again.' };
  }
  state.checkedAt = new Date();
  render();
}
async function change(payload, onDone) {
  if (busy || state.kind !== 'ready') return false;
  busy = true;
  $('notice').hidden = true;
  $('alert').hidden = true;
  render();
  let ok = false;
  try {
    const response = await fetch('/api/admin/station', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, requestId: crypto.randomUUID() }),
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 401) { location.reload(); return false; }
    const body = await response.json();
    if (!response.ok) {
      showAlert('Change wasn’t saved', typeof body.error === 'string' ? body.error : lost);
      if (response.status === 409) { busy = false; await refresh(); return false; }
      return false;
    }
    accept(body);
    showNotice(onDone(body));
    ok = true;
  } catch {
    showAlert('Station didn’t answer', lost);
  } finally {
    busy = false;
    render();
  }
  return ok;
}
function ask({ title, detail, action, run }) {
  if (busy || state.kind !== 'ready') return;
  pendingConfirm = run;
  $('confirm-title').textContent = title;
  $('confirm-detail').textContent = detail;
  $('go').textContent = action;
  $('confirm').showModal();
}
$('refresh').addEventListener('click', refresh);
$('retry').addEventListener('click', refresh);
$('check-status').addEventListener('click', () => { $('alert').hidden = true; refresh(); });
$('toggle-queue').addEventListener('click', () => {
  if (busy || state.kind !== 'ready') return;
  const next = !state.trackingEnabled;
  change(
    { command: 'setTracking', enabled: next },
    () => next ? 'On the Grill queue turned on.' : 'On the Grill queue turned off.',
  );
});
$('reset-tally').addEventListener('click', () => {
  ask({
    title: 'Reset today’s taco tally?',
    detail: 'Today’s taco tally will start over at 0. Order numbers, printed tickets and order history stay untouched.',
    action: 'Reset tally to 0',
    run: () =>
      change(
        { command: 'resetTally', confirm: true },
        (body) => 'Today’s taco tally reset to 0 (it was ' + plural(body.previousTacos, 'taco') + ').',
      ),
  });
});
$('reset-numbers').addEventListener('click', () => {
  if (busy || state.kind !== 'ready') return;
  const extra = !state.trackingEnabled && state.openOrders > 0
    ? ' ' + plural(state.openOrders, 'uncompleted order') + ' recorded while the queue was off will also be closed.'
    : '';
  ask({
    title: 'Reset order numbers?',
    detail: 'The next printed order will be #0001.' + extra + ' Today’s taco tally, printed tickets and order history stay untouched.',
    action: 'Reset to #0001',
    run: () =>
      change(
        { command: 'resetNumbers', confirm: true },
        (body) => {
          const closed = body.completedOpen ? ' Closed ' + plural(body.completedOpen, 'uncompleted order') + '.' : '';
          return 'Order numbers reset to #0001 (last was ' + pad(body.previousLastNumber) + ').' + closed;
        },
      ),
  });
});
$('cancel').addEventListener('click', () => { pendingConfirm = undefined; $('confirm').close(); });
$('go').addEventListener('click', () => {
  const run = pendingConfirm;
  pendingConfirm = undefined;
  $('confirm').close();
  if (run) run();
});
render();
refresh();
`,
  });
}
