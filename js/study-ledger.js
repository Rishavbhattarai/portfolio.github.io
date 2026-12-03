/* Study ledger: sends a copy of each study action to a private Google Sheet.
 *
 * Off unless this browser has been connected once with
 *   data-architect.html?sheet=<Apps Script web app URL>#token=<token>
 * The URL and token stay in this browser's localStorage. They are never in the repo.
 *
 * Rows wait in a localStorage outbox and go out in batches (every 30 s, on load, and
 * when the page closes), so a click never waits for the network. The sheet answers
 * with the ids it stored and only those leave the outbox, so nothing is lost offline
 * and nothing is written twice. Setup notes: tools/ledger/README.md
 */
(function () {
  'use strict';

  const CFG_KEY = 'studyLedger.cfg';
  // Each open page keeps its own outbox key. Two tabs writing one shared key can save over
  // each other's newest rows; with one key each, a tab only ever rewrites its own.
  const OUTBOX_PREFIX = 'studyLedger.outbox';
  const PAGE = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const OUTBOX_KEY = OUTBOX_PREFIX + '.' + PAGE;
  const ALIVE_PREFIX = 'studyLedger.alive.';
  const ORPHAN_AFTER = 2 * 60000; // a page silent this long is closed: its unsent rows get adopted
  const SESSION_KEY = 'studyLedger.session';
  const SESSION_GAP = 30 * 60000; // a new study session starts after 30 min with no activity
  const BATCH = 100;              // rows per POST; the script accepts at most 200
  const BEACON_ROWS = 50;         // sendBeacon has a small quota, so keep page-close sends small
  const BEACON_BYTES = 50000;
  const MAX_OUTBOX = 5000;

  const read = (k, fb) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or private mode */ } };

  // One-time setup from the address bar, then wipe it from the URL and history
  (function setupFromUrl() {
    const q = new URLSearchParams(location.search);
    const url = q.get('sheet');
    const tok = /(?:^|[#&])token=([^&]+)/.exec(location.hash);
    if (url === 'off') { localStorage.removeItem(CFG_KEY); }
    else if (url && tok && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
      write(CFG_KEY, { url, token: decodeURIComponent(tok[1]) });
    }
    if (q.has('sheet')) {
      q.delete('sheet');
      const qs = q.toString();
      const hash = location.hash.replace(/(?:^#)?token=[^&]*&?/, '').replace(/^#$/, '');
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + (hash && hash !== '#' ? hash : ''));
    }
  })();

  const cfg = () => read(CFG_KEY, null);
  let ctx = { track: '', round: '', set_id: '' };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function studySession() {
    const now = Date.now();
    let s = read(SESSION_KEY, null);
    if (!s || now - s.last > SESSION_GAP) s = { id: 's' + uid(), last: now };
    s.last = now;
    write(SESSION_KEY, s);
    return s.id;
  }

  function log(tab, fields) {
    if (!cfg()) return;
    const row = Object.assign({ id: uid(), tab, ts: new Date().toISOString(), study_session: studySession() }, ctx, fields || {});
    const box = read(OUTBOX_KEY, []);
    box.push(row);
    write(OUTBOX_KEY, box.length > MAX_OUTBOX ? box.slice(-MAX_OUTBOX) : box);
    status();
  }

  // Take over unsent rows left by closed pages (and the old shared key). Copy first, then
  // delete: if two pages adopt the same rows, the sheet drops the repeated ids.
  function adoptOrphans() {
    const now = Date.now();
    const mine = read(OUTBOX_KEY, []);
    let changed = false;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k || k === OUTBOX_KEY || !(k === OUTBOX_PREFIX || k.startsWith(OUTBOX_PREFIX + '.'))) continue;
      const owner = k.slice(OUTBOX_PREFIX.length + 1);
      const alive = Number(localStorage.getItem(ALIVE_PREFIX + owner) || 0);
      if (owner && now - alive < ORPHAN_AFTER) continue; // that page is still open
      const ids = new Set(mine.map((r) => r.id));
      read(k, []).forEach((r) => { if (r && !ids.has(r.id)) mine.push(r); });
      changed = true;
      localStorage.removeItem(k);
      if (owner) localStorage.removeItem(ALIVE_PREFIX + owner);
    }
    if (changed) write(OUTBOX_KEY, mine.slice(-MAX_OUTBOX));
  }
  function heartbeat() { try { localStorage.setItem(ALIVE_PREFIX + PAGE, String(Date.now())); } catch (e) { /* ignore */ } }
  function unsentCount() {
    let n = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k === OUTBOX_PREFIX || (k && k.startsWith(OUTBOX_PREFIX + '.'))) n += read(k, []).length;
    }
    return n;
  }

  let sending = false;
  async function flush() {
    const c = cfg();
    if (!c || sending || !navigator.onLine) return;
    sending = true;
    try {
      heartbeat();
      adoptOrphans();
      for (;;) {
        const batch = read(OUTBOX_KEY, []).slice(0, BATCH);
        if (!batch.length) break;
        // text/plain keeps this a "simple" request: Apps Script can't answer a CORS preflight
        const res = await fetch(c.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token: c.token, rows: batch }) });
        const out = await res.json();
        if (!out.ok) { console.warn('[study-ledger] sheet refused the batch:', out.error); break; }
        const done = new Set(out.ids || []);
        write(OUTBOX_KEY, read(OUTBOX_KEY, []).filter((r) => !done.has(r.id)));
        if (!done.size) break;
        await new Promise((r) => setTimeout(r, 300));
      }
    } catch (e) {
      /* offline or the script is unreachable: rows stay in the outbox */
    } finally {
      sending = false;
      status();
    }
  }

  // Page closing: a small best-effort send. Rows stay in the outbox until a normal
  // send confirms them; the sheet skips ids it already has.
  function beacon() {
    const c = cfg();
    if (!c || !navigator.sendBeacon) return;
    let rows = read(OUTBOX_KEY, []).slice(0, BEACON_ROWS);
    let body = JSON.stringify({ token: c.token, rows });
    while (body.length > BEACON_BYTES && rows.length > 1) { rows = rows.slice(0, Math.floor(rows.length / 2)); body = JSON.stringify({ token: c.token, rows }); }
    if (rows.length) navigator.sendBeacon(c.url, new Blob([body], { type: 'text/plain;charset=utf-8' }));
  }

  // "Sheet connected" badge: sidebar footer on desktop, top-right pill on phones and iPad
  function status() {
    if (!document.body) return;
    let el = document.getElementById('ledgerStatus');
    if (!cfg()) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('p'); el.id = 'ledgerStatus'; el.className = 'ledger-badge'; el.setAttribute('role', 'status'); }
    const foot = document.querySelector('.nav__foot');
    const desk = foot && getComputedStyle(foot).display !== 'none';
    const home = desk ? foot : document.body;
    if (el.parentNode !== home) home.appendChild(el);
    el.classList.toggle('ledger-badge--float', !desk);
    const n = unsentCount();
    el.classList.toggle('ledger-badge--wait', n > 0);
    el.textContent = n ? `Sheet: ${n} waiting to send` : 'Sheet connected';
    el.title = n ? 'Rows are saved here and go to the Google Sheet within 30 s' : 'Study actions are being saved to your Google Sheet';
  }

  const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 5000 }) : setTimeout(fn, 1000));

  window.StudyLedger = {
    log,
    flush,
    enabled: () => !!cfg(),
    setContext(c) { ctx = Object.assign({}, ctx, c); },
    // One-time backfill per device and track: queue rows built by the caller, then send
    // them in batches. Ids carry a device id so two devices never collide, and a second
    // run is refused so progress already logged live is never counted twice.
    backfill(rows, track) {
      if (!cfg() || !rows.length) return 0;
      const doneKey = 'studyLedger.backfilled.' + track;
      if (localStorage.getItem(doneKey)) { console.info('[study-ledger] backfill already ran for ' + track + ' on this device'); return 0; }
      let dev = localStorage.getItem('studyLedger.device');
      if (!dev) { dev = uid(); localStorage.setItem('studyLedger.device', dev); }
      const box = read(OUTBOX_KEY, []);
      rows.forEach((r) => box.push(Object.assign({ id: 'bf-' + dev + '-' + r.key, study_session: 'backfill' }, ctx, r.row)));
      localStorage.setItem(doneKey, new Date().toISOString());
      write(OUTBOX_KEY, box);
      idle(flush);
      return rows.length;
    }
  };

  if (cfg()) {
    window.addEventListener('load', () => { status(); idle(flush); });
    window.addEventListener('resize', () => status());
    // Another tab sent or queued rows: keep this tab's badge count current
    window.addEventListener('storage', (e) => { if (e.key && e.key.startsWith(OUTBOX_PREFIX)) status(); });
    heartbeat();
    // Closing the page: drop the heartbeat so another page adopts what is left at once
    window.addEventListener('pagehide', () => { if (!read(OUTBOX_KEY, []).length) localStorage.removeItem(OUTBOX_KEY); localStorage.removeItem(ALIVE_PREFIX + PAGE); });
    setInterval(() => { heartbeat(); idle(flush); }, 30000);
    window.addEventListener('online', () => idle(flush));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') beacon(); });
  }
})();
