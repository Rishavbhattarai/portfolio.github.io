// Live part of the syllabus type case: mount, rise-in motion, pointer and
// keyboard selection, an idle tour over the topics still left, and the readout.
// Runs inside the bundle's IIFE, next to the kit (`k`) and figure.mjs.
const W = 600, H = 440;
let cssDone = false;
const STATUS_TEXT = (t) => {
  const head = t.status === 'done' ? 'done'
    : t.status === 'rated' ? `rated ${t.rating}/5`
    : t.status === 'started' ? 'practised' : 'not started';
  const bits = [head];
  if (t.quiz && t.quiz.total) bits.push(`quiz ${t.quiz.seen}/${t.quiz.total} viewed, ${t.quiz.right} right`);
  if (t.cards && t.cards.total) bits.push(`cards ${t.cards.seen}/${t.cards.total} viewed, ${t.cards.learned} learned${t.cards.due ? `, ${t.cards.due} due` : ''}`);
  return bits.join(', ');
};

function summaryOf(model) {
  const all = model.sections.flatMap((s) => s.topics);
  const n = (st) => all.filter((t) => t.status === st).length;
  const add = (f) => all.reduce((a, t) => a + f(t), 0);
  return { total: all.length, done: n('done'), rated: n('rated'), started: n('started'), none: n('none'),
    qRight: add((t) => (t.quiz || {}).right || 0), qTotal: add((t) => (t.quiz || {}).total || 0), qSeen: add((t) => (t.quiz || {}).seen || 0),
    cSeen: add((t) => (t.cards || {}).seen || 0), cLearned: add((t) => (t.cards || {}).learned || 0), cTotal: add((t) => (t.cards || {}).total || 0), cDue: add((t) => (t.cards || {}).due || 0) };
}

function mount(el, model, opts = {}) {
  if (!el || !model || !model.sections || !model.sections.length) return null;
  if (!cssDone) {
    const st = document.createElement('style');
    st.textContent = ISO_CSS + `
.sa .iso-figure{margin:0}
.sa .iso-plate{background:var(--anatomy-card)}
.sa-hit{fill:transparent;stroke:none;cursor:pointer;pointer-events:all}
.sa-stage{outline:none}
.sa-stage:focus-visible{box-shadow:0 0 0 2px var(--anatomy-mid);border-radius:12px}
.sa{container-type:inline-size}
@container (max-width: 820px){.sa .iso-plate-corner[data-corner="hint"]{display:none}.sa .iso-plate-corner[data-corner="readout"]{left:auto;max-width:calc(100% - 32px);white-space:normal;text-align:right}}`;
    document.head.appendChild(st);
    cssDone = true;
  }
  if (el._sa) el._sa.destroy();
  const P = projectionFor(k, model, W, H);
  const drawn = drawCase(k, model, P);
  const cells = drawn.cells;
  const sum = summaryOf(model);
  const leftText = `${sum.done} of ${sum.total} topics done, ${sum.total - sum.done} left`;
  const svg = k.figureSvg({
    width: W, height: H,
    label: `The exam syllabus as a type case: ${model.sections.length} rows, one per exam section, with one compartment per topic. ${sum.done} topics are done, ${sum.rated} rated, ${sum.started} practised and ${sum.none} not started.`,
    body: [drawn.svg, `<g class="sa-hits">${hitSvg(k, P, cells)}</g>`],
  });
  const caption = `Each row is an exam section; the bar at its left end is that section's share of the exam. Each compartment is a topic: a full block is done, a shorter block shows your 1 to 5 rating, a low stub means practised but not rated, an empty slot is not started. ${sum.done} done, ${sum.rated} rated, ${sum.started} practised, ${sum.none} not started.${sum.qTotal ? ` Quiz: ${sum.qSeen} of ${sum.qTotal} questions viewed, ${sum.qRight} right last time.` : ''}${sum.cTotal ? ` Flashcards: ${sum.cSeen} of ${sum.cTotal} viewed, ${sum.cLearned} learned, ${sum.cDue} due today.` : ''} Point at a topic for its own quiz and flashcard numbers.`;
  el.innerHTML = `<div class="iso sa" data-theme="${opts.theme === 'light' ? 'light' : 'dark'}">${k.plateHtml({
    fig: 'Fig 1', title: 'Syllabus type case', hint: 'Point at a block, click to open its notes', readout: leftText,
    keys: [
      { mark: 'raised', label: 'Full block: done' },
      { mark: 'flat', label: 'Shorter block: rated 1 to 5' },
      { mark: 'dim', label: 'Empty slot: not started' },
      { mark: 'lit', label: 'The topic you point at' },
    ],
    caption,
    body: `<div class="iso-stage sa-stage" tabindex="0" role="group" aria-label="Syllabus type case: arrow keys move between topics, Enter opens the notes">${svg}</div>`,
  })}</div>`;

  const root = el.firstElementChild;
  const stage = root.querySelector('.sa-stage');
  const readout = root.querySelector('[data-readout]');
  const groups = new Map([...root.querySelectorAll('[data-block]')].map((g) => [g.dataset.block, g]));
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const keyOf = (c) => c.i + ':' + c.j;
  const byKey = new Map(cells.map((c) => [keyOf(c), c]));
  const heights = new Map(cells.map((c) => [keyOf(c), still.matches ? c.h : 0]));
  let sel = null, frame = 0, last = 0, visible = false, touring = !still.matches, tourAt = 0, idleTimer = 0, born = 0;
  const left = cells.filter((c) => c.topic.status !== 'done');
  const tourList = left.length ? left : cells;

  const paint = (c) => {
    const g = groups.get(keyOf(c));
    if (!g) return;
    g.innerHTML = blockSvg(k, P, c.i, c.j, heights.get(keyOf(c)), { status: c.topic.status, lit: sel === c });
  };
  const say = (text) => { if (readout.textContent !== text) readout.textContent = text; };
  const select = (c) => {
    const prev = sel; sel = c || null;
    if (prev) paint(prev);
    if (sel) { paint(sel); say(`${sel.topic.name}: ${STATUS_TEXT(sel.topic)}`); }
    else say(leftText);
  };
  const pause = () => {
    touring = false; clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!still.matches) { touring = true; tourAt = 0; run(); } }, 6000);
  };

  function tick(now) {
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now; born += dt;
    let moving = false;
    for (const c of cells) {
      const key = keyOf(c), cur = heights.get(key);
      if (born < 0.12 * c.i) { moving = true; continue; } // rows rise one after another
      const next = still.matches ? c.h : cur + (c.h - cur) * (1 - Math.exp(-dt / 0.22));
      const done = Math.abs(c.h - next) < 0.02;
      heights.set(key, done ? c.h : next);
      if (cur !== heights.get(key)) paint(c);
      if (!done) moving = true;
    }
    if (touring) {
      tourAt += dt;
      if (tourAt > 2.4 || !sel) { tourAt = 0; const at = sel ? tourList.indexOf(sel) : -1; select(tourList[(at + 1) % tourList.length]); }
    }
    frame = visible && (moving || touring) ? requestAnimationFrame(tick) : 0;
  }
  const run = () => { if (!frame && visible) { last = 0; frame = requestAnimationFrame(tick); } };
  const io = new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; if (visible) run(); }, { rootMargin: '80px 0px' });
  io.observe(stage);

  stage.addEventListener('pointerover', (e) => { const h = e.target.closest('.sa-hit'); if (!h) return; pause(); select(byKey.get(h.dataset.cell)); });
  stage.addEventListener('pointerleave', () => { pause(); });
  stage.addEventListener('click', (e) => { const h = e.target.closest('.sa-hit'); if (!h) return; const c = byKey.get(h.dataset.cell); if (c && opts.onOpen) opts.onOpen(c.topic.id); });
  stage.addEventListener('keydown', (e) => {
    const c = sel || cells[0];
    const go = (di, dj) => {
      let i = c.i + di, j = c.j + dj;
      const secs = model.sections;
      if (di) { i = Math.max(0, Math.min(secs.length - 1, i)); while (secs[i] && !secs[i].topics.length) i += di; j = Math.min(j, (secs[i] || { topics: [] }).topics.length - 1); }
      return byKey.get(i + ':' + Math.max(0, j));
    };
    let to = null;
    if (e.key === 'ArrowRight') to = go(0, 1);
    if (e.key === 'ArrowLeft') to = go(0, -1);
    if (e.key === 'ArrowDown') to = go(1, 0);
    if (e.key === 'ArrowUp') to = go(-1, 0);
    if (e.key === 'Enter' && sel && opts.onOpen) { e.preventDefault(); opts.onOpen(sel.topic.id); return; }
    if (!to) return;
    e.preventDefault(); pause(); select(to);
  });

  if (still.matches) cells.forEach(paint);
  const api = { destroy() { io.disconnect(); cancelAnimationFrame(frame); clearTimeout(idleTimer); el._sa = null; } };
  el._sa = api;
  return api;
}

window.SyllabusAnatomy = { mount };
