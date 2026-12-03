/**
 * Data Architect study dashboard
 * All content is fetched at runtime from data/<track>_*.json (never hardcoded here).
 * Progress lives in localStorage under one key, keyed by stable ids, so content
 * files can grow module by module without resetting anything.
 * NOTE: fetch() requires http(s), e.g. `npx serve` locally.
 *
 * Study system, in three phases:
 *  Understand: syllabus map (bird's-eye tree, recreate-from-memory mode),
 *              notes, Explain it (Feynman box).
 *  Remember:   recall ratings with a forgetting-curve schedule, revision
 *              timetable, red/amber/green recall matrix, memory hooks,
 *              interleaved SM-2 flashcards and quizzes.
 *  Focus:      Pomodoro timer with custom lengths, optional brown noise and isochronic tones.
 */
(function () {
  'use strict';

  // Two exams share this dashboard. Each has its own data files (data/<prefix>_*.json) and its own progress key.
  const TRACKS = {
    mule: { id: 'mule', key: 'muleStudy.v1', prefix: 'mule', name: 'MuleSoft Developer', short: 'MuleSoft', tag: 'Mule', icon: 'ph-plugs-connected', role: 'Main exam', unit: 'exam topic', word: 'topic', ingest: 'mule-ingest', audience: 'a Mule developer', reader: 'has never built an integration' },
    da: { id: 'da', key: 'daStudy.v1', prefix: 'da', name: 'Data Architect', short: 'Data Architect', tag: 'DA', icon: 'ph-database', role: 'Side track', unit: 'Trailhead module', word: 'module', ingest: 'da-ingest', audience: 'an architect', reader: 'has never used Salesforce' }
  };
  const T = TRACKS[(function () {
    const q = new URLSearchParams(location.search).get('track');
    if (TRACKS[q]) { try { localStorage.setItem('studyTrack', q); } catch (e) { /* ignore */ } return q; }
    try { const t = localStorage.getItem('studyTrack'); if (TRACKS[t]) return t; } catch (e) { /* ignore */ }
    return 'mule';
  })()];
  const OTHER = T.id === 'mule' ? TRACKS.da : TRACKS.mule;
  const STORAGE_KEY = T.key;
  const dataFile = (name) => `data/${T.prefix}_${name}.json`;
  const DAY = 86400000;
  const VIEWS = ['home', 'map', 'materials', 'notes', 'quiz', 'cards', 'apex'];
  // Recall rating (1-5) -> days until the next review
  const REVIEW_GAP = { 1: 1, 2: 1, 3: 3, 4: 7, 5: 30 };
  const RATING_LABEL = { 1: 'Blank', 2: 'Shaky', 3: 'Partly', 4: 'Solid', 5: 'Easy' };
  // Forgetting curve: retention R = e^(-t/S). S is set so R falls to this value on the review day.
  const TARGET_RETENTION = 0.8;
  const MAX_GAP = 90;
  // Recall matrix grades, in key order 1-2-3
  const RECALL_GRADES = [['missed', 'Missed', 'ph-x', 'red'], ['partial', 'Partly', 'ph-minus', 'amber'], ['got', 'Got it', 'ph-check', 'green']];
  const TODAY_CAP = 8;

  const state = {
    syllabus: [],      // merged: <track>_syllabus.json + overlay
    meta: null,        // <track>_syllabus_meta.json
    materials: null,
    notes: [],         // domain chapters
    moduleNotes: [],   // per syllabus item, appended over time
    questions: [],
    flashcards: [],
    warnings: [],      // optional files that failed to load
    noteDomain: null,
    route: { view: 'home', arg: null },
    expanded: null,    // syllabus row whose study panel is open
    revealed: new Set(), // recall points and map nodes revealed this visit
    lastRevealed: null,  // recall point the 1-3 keys grade
    quiz: null,        // active quiz session
    cards: null,       // active flashcard session
    progress: null,
    plan: null,        // <prefix>_plan.json: ten study sets and the practice-test loop (optional)
    resources: null,   // <prefix>_resources.json: per-topic course, docs, tools and AI prompts (optional)
    objectives: null,  // <prefix>_objectives.json: exam objectives per section, for the card-catalog figure
    catalogSel: -1,    // drawer open in the card-catalog figure (kept across re-renders)
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const slug = (s) => String(s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const shuffle = (a) => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
  // Interleave: never two items from the same module in a row while another module still has items
  function interleave(list) {
    const groups = new Map();
    shuffle(list).forEach((x) => { const k = x.syllabusItem || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); });
    const out = [];
    let prev = null;
    while (out.length < list.length) {
      let best = null;
      groups.forEach((g, k) => { if (g.length && k !== prev && (best === null || g.length > groups.get(best).length)) best = k; });
      if (best === null) best = prev;
      out.push(groups.get(best).pop());
      prev = best;
    }
    return out;
  }
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* =========================================================
     PROGRESS PERSISTENCE (localStorage)
     ========================================================= */
  function blankProgress() {
    return {
      done: {}, reread: {}, notesRead: {}, examDate: null, theme: null,
      reviews: {},      // itemId -> [{date, rating}]
      explain: {},      // id -> {text, status: 'clear'|'gaps', updated}
      recall: {},       // note point key -> 'got'|'partial'|'missed'
      missed: {},       // note point key -> {front, back, source} (missed or partly recalled)
      recallMode: false,
      mapRecall: false, // syllabus map: hide node names until recalled
      srs: {},          // card id -> SM-2 state
      newPerDay: 20,
      quizStats: {},    // question id -> {right, wrong, last: true|false}
      seen: { q: {}, c: {} }, // question / card id -> first time it was shown (ms)
      focus: {},        // itemId -> minutes
      focusLog: [],     // [{date, itemId, min}]
      timer: null,      // active focus timer
      timerPreset: { work: 25, brk: 5 }, // last custom Pomodoro lengths
      ambient: false,   // brown noise during focus blocks
      iso: 0,           // isochronic tones during focus blocks: index into ISO_PRESETS, 0 = off
    };
  }
  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const p = Object.assign(blankProgress(), raw ? JSON.parse(raw) : {});
      p.seen = Object.assign({ q: {}, c: {} }, p.seen);
      return p;
    } catch (e) {
      return blankProgress();
    }
  }
  function saveProgress() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress)); } catch (e) { /* private mode: keep in memory */ }
  }
  function toggle(map, id) {
    state.progress[map][id] = !state.progress[map][id];
    saveProgress();
  }
  function bumpReread(id) {
    state.progress.reread[id] = (state.progress.reread[id] || 0) + 1;
    saveProgress();
  }

  /* =========================================================
     DATA LOADING (data/<track>_*.json are the single source of truth)
     ========================================================= */
  async function fetchJSON(path) {
    // 'no-cache' revalidates with the server (304 when unchanged) instead of downloading again
    const res = await fetch(path, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${path} (${res.status})`);
    return res.json();
  }

  // Keep only entries with a unique id; warn about the rest instead of breaking metrics
  function cleanList(list, label) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    return list.filter((x) => {
      if (!x || !x.id || seen.has(x.id)) {
        console.warn(`[data-architect] skipped ${label} entry with missing or duplicate id`, x);
        return false;
      }
      seen.add(x.id);
      return true;
    });
  }

  async function loadAll() {
    // Start every request at once: one network wait instead of several in a row
    const settle = (p) => p.then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));
    const mule = T.id === 'mule';
    const pPlan = mule ? fetchJSON(dataFile('plan')).catch(() => null) : Promise.resolve(null);
    const pResources = mule ? fetchJSON(dataFile('resources')).catch(() => null) : Promise.resolve(null);
    const pObjectives = mule ? fetchJSON(dataFile('objectives')).catch(() => null) : Promise.resolve(null);
    const optional = [
      ['materials', dataFile('materials'), null],
      ['notes', dataFile('notes'), []],
      ['moduleNotes', dataFile('module_notes'), []],
      ['questions', dataFile('questions'), []],
      ['flashcards', dataFile('flashcards'), []]
    ];
    // Promise.allSettled is missing on older iPads, so settle each fetch by hand
    const pOptional = Promise.all(optional.map(([, p]) => settle(fetchJSON(p))));
    const [syl, meta] = await Promise.all([fetchJSON(dataFile('syllabus')), fetchJSON(dataFile('syllabus_meta'))]);
    if (!Array.isArray(syl) || !syl.length) throw new Error(`${dataFile('syllabus')} is empty or malformed`);
    state.meta = meta;

    const overlay = meta.items || {};
    state.syllabus = syl.concat(meta.extraItems || []).map((it) => {
      const o = overlay[it.name] || {};
      const link = o.linkOverride || it.link || '';
      return {
        id: slug(it.name),
        name: it.name,
        type: it.type,
        link: /^https?:\/\//.test(link) ? link : '',
        domain: it.domain || o.domain || 'ovr',
        priority: o.priority || 'normal',
        external: !!(it.external || o.external),
        fixed: !!o.linkOverride && o.linkOverride !== it.link,
        note: o.note || ''
      };
    });

    // Only some tracks have a day plan; a missing file is not a warning
    [state.plan, state.resources, state.objectives] = await Promise.all([pPlan, pResources, pObjectives]);
    const results = await pOptional;
    results.forEach((r, i) => {
      const [key, path, fallback] = optional[i];
      if (r.status === 'fulfilled') state[key] = r.value == null ? fallback : r.value;
      else { state[key] = fallback; state.warnings.push(path); }
    });
    state.questions = cleanList(state.questions, 'question').filter(validQuestion);
    state.flashcards = cleanList(state.flashcards, 'flashcard').filter((c) => c.front && c.back);
    state.moduleNotes = cleanList(state.moduleNotes, 'module note');
  }

  function letterOf(opt) {
    const m = /^\s*([A-Z])[).:]/.exec(opt);
    return m ? m[1] : null;
  }
  function validQuestion(q) {
    const letters = (q.options || []).map(letterOf);
    const ok = q.question && letters.length >= 2 && letters.every(Boolean) &&
      Array.isArray(q.answer) && q.answer.length && q.answer.every((a) => letters.includes(a));
    if (!ok) console.warn('[data-architect] skipped malformed question', q.id);
    return ok;
  }

  /* =========================================================
     DATES
     ========================================================= */
  function todayLocal() {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }
  function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const todayIso = () => isoDate(todayLocal());
  function addDaysIso(iso, n) {
    const d = parseDate(iso);
    return isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  }
  // Calendar-day difference; rounding absorbs daylight-saving shifts
  const daysBetween = (fromIso, toIso) => Math.round((parseDate(toIso) - parseDate(fromIso)) / DAY);
  function shortDate(iso) {
    return parseDate(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function examDate() {
    return parseDate(state.progress.examDate) || parseDate(state.meta.exam.defaultExamDate);
  }
  function countdown() {
    const exam = examDate();
    return { exam, daysLeft: Math.round((exam - todayLocal()) / DAY) };
  }

  /* =========================================================
     REVISION DIARY (recall ratings -> next review date)
     ========================================================= */
  function lastReview(id) {
    const list = state.progress.reviews[id];
    return list && list.length ? list[list.length - 1] : null;
  }
  // Gap after the latest rating. Each earlier Solid/Easy rating in an unbroken run
  // doubles it (7 -> 14 -> 28 days), so well-known topics drift out of the way.
  function reviewGap(id) {
    const list = state.progress.reviews[id];
    if (!list || !list.length) return null;
    const last = list[list.length - 1];
    let gap = REVIEW_GAP[last.rating];
    if (last.rating >= 4) for (let i = list.length - 2; i >= 0 && list[i].rating >= 4; i--) gap *= 2;
    return Math.min(gap, MAX_GAP);
  }
  function nextDue(id) {
    const last = lastReview(id);
    return last ? addDaysIso(last.date, reviewGap(id)) : null;
  }
  // Estimated share still remembered today, from the Ebbinghaus curve
  function retention(id) {
    const last = lastReview(id);
    if (!last) return null;
    const t = Math.max(0, daysBetween(last.date, todayIso()));
    const stability = reviewGap(id) / Math.log(1 / TARGET_RETENTION);
    return Math.exp(-t / stability);
  }
  const retentionTone = (r) => (r < 0.6 ? 'red' : r < TARGET_RETENTION ? 'amber' : 'green');
  function rate(id, rating) {
    const list = state.progress.reviews[id] || (state.progress.reviews[id] = []);
    const today = todayIso();
    // One rating per item per day: re-rating today replaces it
    if (list.length && list[list.length - 1].date === today) list.pop();
    const before = retention(id);
    list.push({ date: today, rating });
    saveProgress();
    ledger('TopicRatings', { topic: topicName(id), rating, retention: before == null ? '' : Math.round(before * 100) / 100 });
  }
  const ratingTone = (r) => (r <= 2 ? 'red' : r === 3 ? 'amber' : 'green');

  function studyToday() {
    const p = state.progress;
    const today = todayIso();
    const rows = [];
    state.syllabus.forEach((it) => {
      const last = lastReview(it.id);
      const due = nextDue(it.id);
      const gaps = !!p.explain[it.id] && p.explain[it.id].status === 'gaps';
      let reason = null;
      if (gaps) reason = 'Explanation has gaps';
      else if (due && due <= today) reason = daysBetween(due, today) > 0 ? `Fading, about ${Math.round(retention(it.id) * 100)}% left. Due ${shortDate(due)}` : 'Review due today';
      else if (p.done[it.id] && !last) reason = 'Finished, not rated yet';
      if (reason) rows.push({ it, reason, rating: last ? last.rating : 2.5, due: due || today, gaps });
    });
    rows.sort((a, b) => (b.gaps - a.gaps) || (a.rating - b.rating) || a.due.localeCompare(b.due));
    return rows;
  }

  /* =========================================================
     METRICS (each one computes its own denominator)
     ========================================================= */
  const domainOf = (id) => (state.meta.domains || []).find((d) => d.id === id) || { id, name: id, weight: 0 };
  const studyDomains = () => (state.meta.domains || []).filter((d) => d.id !== 'ovr');

  function focusThisWeek() {
    const since = addDaysIso(todayIso(), -6);
    return state.progress.focusLog.filter((f) => f.date >= since).reduce((a, f) => a + f.min, 0);
  }
  // Topic reviews plus flashcards due in the next 7 days
  function upcomingReviews() {
    const until = addDaysIso(todayIso(), 7);
    const topics = state.syllabus.filter((i) => { const d = nextDue(i.id); return d && d <= until; }).length;
    const cards = Object.values(state.progress.srs).filter((s) => s.dueDate <= until).length;
    return topics + cards;
  }
  function metrics() {
    const p = state.progress;
    const syl = state.syllabus;
    const core = (state.materials && state.materials.core) || [];
    const notes = state.notes || [];
    const rated = syl.map((i) => lastReview(i.id)).filter(Boolean);
    const attempted = Object.values(p.quizStats).filter((s) => s.right + s.wrong > 0);
    const m = {
      syllabus: { n: syl.filter((i) => p.done[i.id]).length, d: syl.length },
      core: { n: core.filter((c) => p.done[c.id]).length, d: core.length },
      notes: { n: notes.filter((c) => p.notesRead[c.domain]).length, d: notes.length },
      recall: rated.length ? rated.reduce((a, r) => a + r.rating, 0) / rated.length : null,
      quizAcc: attempted.length ? attempted.filter((s) => s.last).length / attempted.length : null,
      questions: state.questions.length,
      flashcards: state.flashcards.length,
      focus: focusThisWeek(),
      // Active recall checks so far: quiz questions answered plus note points graded
      tested: attempted.length + Object.keys(p.recall).length,
      fading: syl.filter((i) => { const r = retention(i.id); return r !== null && r < TARGET_RETENTION; }).length,
      upcoming: upcomingReviews(),
      qView: quizCounts(state.questions),
      cView: cardCounts(state.flashcards)
    };
    const parts = [m.syllabus, m.core, m.notes].filter((x) => x.d > 0).map((x) => x.n / x.d);
    if (m.recall !== null) parts.push(m.recall / 5);
    if (m.quizAcc !== null) parts.push(m.quizAcc);
    m.readiness = parts.length ? Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100) : null;
    return m;
  }

  /* =========================================================
     RENDER HELPERS
     ========================================================= */
  function checkBtn(kind, id, checked, label) {
    return `<button class="check" type="button" role="checkbox" aria-checked="${checked}" aria-label="${esc(label)}" data-act="${kind}" data-id="${esc(id)}">
      <span class="check__box"><i class="ph ph-check"></i></span></button>`;
  }
  function rereadBtn(id, withLabel) {
    const n = state.progress.reread[id] || 0;
    return `<button class="btn btn--sm" type="button" data-act="reread" data-id="${esc(id)}" aria-label="Mark re-read, ${n} so far"><i class="ph ph-repeat"></i>${withLabel ? 'Re-read' : ''}<span class="count">${n}</span></button>`;
  }
  function openBtn(url, label = 'Open') {
    if (!url) return `<span class="chip chip--warn"><i class="ph ph-link-break"></i>Link needs fixing</span>`;
    return `<a class="btn btn--sm" href="${esc(url)}" target="_blank" rel="noopener"><i class="ph ph-arrow-square-out"></i>${esc(label)}</a>`;
  }
  function topbar() {
    return `<div class="topbar"><span class="topbar__brand"><span class="nav__mark"><i class="ph ${T.icon}"></i></span>${esc(T.short)}</span>
      <span class="topbar__actions"><a class="btn btn--sm" href="?track=${OTHER.id}#home" aria-label="Switch to ${esc(OTHER.name)}"><i class="ph ph-swap"></i>${esc(OTHER.tag)}</a><button class="btn btn--sm" type="button" data-act="focus-open" aria-label="Focus timer"><i class="ph ph-timer"></i></button>
      <button class="btn btn--sm" type="button" data-act="theme" aria-label="Switch theme"><i class="ph ph-circle-half"></i></button></span></div>`;
  }
  function banner() {
    if (!state.warnings.length) return '';
    return `<div class="banner" role="status"><i class="ph ph-warning"></i><span>Couldn't load ${state.warnings.map(esc).join(', ')}. The rest of the dashboard still works.</span></div>`;
  }
  function backHead(title, sub) {
    return `<header class="view-head"><a class="btn btn--ghost btn--sm back" href="#home"><i class="ph ph-arrow-left"></i>Syllabus</a><h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ''}</header>`;
  }
  const itemById = (id) => state.syllabus.find((i) => i.id === id);

  /* Study ledger (js/study-ledger.js): a copy of each study action goes to a private
     Google Sheet when this browser is connected. Does nothing otherwise. */
  function ledgerContext() {
    if (!window.StudyLedger) return;
    const ss = state.plan && state.plan.sets ? setState() : null;
    const open = ss ? state.plan.sets[ss.cur] : null;
    StudyLedger.setContext({ track: T.id, round: ss ? ss.round : '', set_id: open ? open.id : ss ? 'test' : '' });
  }
  function ledger(tab, fields) {
    if (!window.StudyLedger || !StudyLedger.enabled()) return;
    ledgerContext();
    StudyLedger.log(tab, fields);
  }
  const topicName = (id) => (itemById(id) || {}).name || id || '';
  const isStudy = (it) => it.type === 'Module' || it.type === 'Topic';
  const unitOf = (it) => (it.type === 'Topic' ? 'exam topic' : it.type === 'Module' ? 'Trailhead module' : 'document');
  const itemByName = (name) => state.syllabus.find((i) => i.name === name);
  const countFor = (list, itemName) => list.filter((x) => x.syllabusItem === itemName).length;
  const moduleNotesFor = (itemName) => state.moduleNotes.filter((n) => n.syllabusItem === itemName);
  function noteCount(itemName) {
    return moduleNotesFor(itemName).reduce((a, n) => a + (n.points || []).length + (n.principles || []).length + (n.recall || []).length, 0);
  }
  function dueLabel(id) {
    const due = nextDue(id);
    if (!due) return '';
    const d = daysBetween(todayIso(), due);
    return d < 0 ? 'Review overdue' : d === 0 ? 'Review due' : d === 1 ? 'Review tomorrow' : `Review in ${d} days`;
  }

  /* =========================================================
     EXPLAIN IT (Feynman box)
     ========================================================= */
  function explainBox(id, prompt) {
    const e = state.progress.explain[id] || { text: '', status: null };
    return `<section class="explain">
      <label class="explain__label" for="explain-${esc(id)}"><i class="ph ph-chat-text"></i>Explain it in your own words</label>
      <p class="explain__hint">${esc(prompt)}</p>
      <textarea id="explain-${esc(id)}" data-explain="${esc(id)}" rows="5" placeholder="Write it as if teaching a friend who ${T.reader}.">${esc(e.text)}</textarea>
      <div class="explain__foot">
        <span class="explain__saved" data-saved="${esc(id)}">${e.updated ? `Saved ${shortDate(e.updated)}` : 'Saves as you type'}</span>
        <span class="seg" role="group" aria-label="How clear was your explanation">
          <button type="button" class="seg__btn${e.status === 'clear' ? ' is-on is-green' : ''}" data-act="explain-status" data-id="${esc(id)}" data-val="clear"><i class="ph ph-check-circle"></i>Clear</button>
          <button type="button" class="seg__btn${e.status === 'gaps' ? ' is-on is-red' : ''}" data-act="explain-status" data-id="${esc(id)}" data-val="gaps"><i class="ph ph-warning-circle"></i>Has gaps</button>
        </span>
      </div></section>`;
  }
  let explainTimer = null;
  function onExplainInput(el) {
    const id = el.dataset.explain;
    const e = state.progress.explain[id] || (state.progress.explain[id] = { text: '', status: null });
    e.text = el.value;
    e.updated = todayIso();
    clearTimeout(explainTimer);
    explainTimer = setTimeout(() => {
      saveProgress();
      const s = document.querySelector(`[data-saved="${CSS.escape(id)}"]`);
      if (s) s.textContent = 'Saved';
    }, 400);
  }

  /* =========================================================
     VIEW: HOME / SYLLABUS
     ========================================================= */
  function renderHome() {
    const s = countdown();
    const m = metrics();
    const p = state.progress;
    const C = 2 * Math.PI * 56;
    const ready = m.readiness === null ? 0 : m.readiness;

    const today = studyToday();
    const todayHtml = today.length
      ? `<ol class="today__list">${today.slice(0, TODAY_CAP).map((r) => {
          const last = lastReview(r.it.id);
          return `<li><button type="button" class="today__row" data-act="open-row" data-id="${r.it.id}">
            <span class="conf conf--${last ? ratingTone(last.rating) : 'none'}" aria-hidden="true"></span>
            <span class="today__text"><span class="today__name">${esc(r.it.name)}</span><span class="today__why">${esc(r.reason)}</span></span>
            <i class="ph ph-caret-right"></i></button></li>`;
        }).join('')}</ol>${today.length > TODAY_CAP ? `<p class="today__more">${today.length - TODAY_CAP} more after these.</p>` : ''}`
      : `<p class="today__empty">Nothing due. Finish a ${T.id === 'mule' ? 'topic' : 'module'}, then open it and rate how well you can recall it. It comes back here when it's due.</p>`;

    // Exam map: one bar, each segment as wide as the domain's exam weight
    const segs = studyDomains().map((d, i) => {
      const items = state.syllabus.filter((x) => x.domain === d.id);
      const done = items.filter((x) => p.done[x.id]).length;
      return { d, i, items, done, frac: items.length ? done / items.length : 0 };
    });
    const map = `<div class="exam-map__bar" role="list">${segs.map((x) => `<button type="button" role="listitem" class="exam-map__seg" style="--w:${x.d.weight};--f:${x.frac}" data-act="jump" data-id="${x.d.id}" aria-label="${esc(x.d.name)}, ${x.d.weight}% of exam, ${x.done} of ${x.items.length} done"><span class="exam-map__fill"></span><span class="exam-map__pct mono">${x.d.weight}%</span></button>`).join('')}</div>
      <div class="exam-map__legend">${segs.map((x) => `<button type="button" class="exam-map__key" data-act="jump" data-id="${x.d.id}"><span class="exam-map__name">${esc(x.d.name)}</span><span class="mono">${x.done}/${x.items.length}</span></button>`).join('')}</div>`;

    const order = ['ovr'].concat(studyDomains().map((d) => d.id));
    const groups = order.map((did, gi) => {
      const items = state.syllabus.filter((i) => i.domain === did);
      if (!items.length) return '';
      const d = domainOf(did);
      const done = items.filter((i) => p.done[i.id]).length;
      const open = did === 'ovr' || items.some((i) => i.id === state.expanded);
      return `<details class="group panel enter" style="--i:${gi + 4}" id="group-${did}"${open ? ' open' : ''}>
        <summary><h3>${esc(d.name)}</h3>${d.weight ? `<span class="chip">${d.weight}%</span>` : ''}<span class="grow"></span><span class="mono">${done}/${items.length}</span><i class="ph ph-caret-down"></i></summary>
        <div class="items">${items.map(renderItem).join('')}</div></details>`;
    }).join('');

    // Revision timetable: one row per rated topic, weakest retention first
    const timetable = Object.keys(p.reviews).filter((id) => itemById(id) && p.reviews[id].length)
      .map((id) => ({ id, r: retention(id), list: p.reviews[id].slice(-6) }))
      .sort((a, b) => a.r - b.r);

    return `${topbar()}${banner()}${mainTrackBanner()}
      <header class="view-head enter" style="--i:0"><h1>${state.plan ? esc(T.name) : 'Syllabus'}</h1><p>${T.id === 'mule' ? 'Your current study set first, then the exam syllabus: twelve sections and every topic in them. Open a topic to rate your recall, explain it, or start a focus session.' : 'Every module and document on the official trailmix, grouped by exam domain. Open a module to rate your recall, explain it, or start a focus session.'}</p></header>
      ${renderPlan()}
      <section class="bento" aria-label="Overview">
        <article class="panel bento__count enter" style="--i:1">
          <div class="countdown__num"><span class="mono">${Math.max(s.daysLeft, 0)}</span><span>days to the exam<br>${s.exam.toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric' })}</span></div>
          ${s.daysLeft < 0 ? '<p class="countdown__past">This date has passed. Set your next exam date below.</p>' : ''}
          <div class="date-field"><label for="examDate">Exam date</label><input type="date" id="examDate" value="${isoDate(s.exam)}"></div>
        </article>
        <article class="panel bento__ready enter" style="--i:2">
          <div class="ring" role="img" aria-label="Readiness ${ready} percent" style="--c:${C};--off:${C * (1 - ready / 100)}">
            <svg viewBox="0 0 132 132"><circle class="ring__track" cx="66" cy="66" r="56"/><circle class="ring__fill" cx="66" cy="66" r="56" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - ready / 100)}"/></svg>
            <div class="ring__label"><span class="mono">${ready}%</span><small>ready</small></div>
          </div>
          <dl class="metrics">
            <div><dt>Syllabus</dt><dd>${m.syllabus.n}/${m.syllabus.d}</dd></div>
            <div><dt>Core reading</dt><dd>${m.core.n}/${m.core.d}</dd></div>
            <div><dt>Avg recall</dt><dd class="${m.recall === null ? 'is-empty' : ''}">${m.recall === null ? 'None yet' : m.recall.toFixed(1) + ' / 5'}</dd></div>
            <div><dt>Quiz accuracy</dt><dd class="${m.quizAcc === null ? 'is-empty' : ''}">${m.quizAcc === null ? 'None yet' : Math.round(m.quizAcc * 100) + '%'}</dd></div>
            <div><dt>Quiz viewed</dt><dd>${m.qView.seen}/${m.qView.total}</dd></div>
            <div><dt>Cards viewed</dt><dd>${m.cView.seen}/${m.cView.total}</dd></div>
            <div><dt>Recall checks</dt><dd>${m.tested}</dd></div>
            <div><dt>Fading topics</dt><dd class="${m.fading ? 'is-warn' : ''}">${m.fading}</dd></div>
            <div><dt>Reviews, next 7 days</dt><dd>${m.upcoming}</dd></div>
            <div><dt>Focus, 7 days</dt><dd>${m.focus} min</dd></div>
          </dl>
        </article>
        <article class="panel bento__today today enter" style="--i:3" aria-labelledby="todayTitle">
          <div class="today__head">${today.length ? '<span class="live" aria-hidden="true"></span>' : ''}<h2 id="todayTitle">Study today</h2><span class="mono">${today.length}</span></div>
          ${todayHtml}
        </article>
        ${catalogReady() ? `<article class="panel bento__map catalog enter" style="--i:4" aria-labelledby="mapTitle">
          <div class="exam-map__head"><h2 id="mapTitle">Exam syllabus</h2><span>Twelve sections, filed by weight. Tap a drawer to see what that section tests.</span></div>
          <div class="mcat" id="mcat"></div>
        </article>` : `<article class="panel bento__map exam-map enter" style="--i:4" aria-labelledby="mapTitle">
          <div class="exam-map__head"><h2 id="mapTitle">Exam map</h2><span>Bar width is each domain's share of the exam. The fill is how much of it you've finished.</span></div>
          ${map}
        </article>`}
      </section>
      ${groups}
      <details class="group panel history"${timetable.some((t) => t.r < TARGET_RETENTION) ? ' open' : ''}>
        <summary><h3>Revision timetable</h3><span class="grow"></span><span class="mono">${timetable.length}</span><i class="ph ph-caret-down"></i></summary>
        ${timetable.length ? `<p class="panel__hint timetable__hint">Each square is one review, oldest on the left. Retention is estimated from the forgetting curve. It drops each day after a review, and the topic is due once it falls below ${Math.round(TARGET_RETENTION * 100)}%.</p>
        <div class="timetable" role="table" aria-label="Revision timetable">
          <div class="timetable__row timetable__row--head" role="row"><span role="columnheader">Topic</span><span role="columnheader">Reviews</span><span role="columnheader">Retention</span><span role="columnheader">Next</span></div>
          ${timetable.map((t) => `<div class="timetable__row" role="row">
            <button type="button" class="timetable__name" role="cell" data-act="open-row" data-id="${t.id}">${esc(itemById(t.id).name)}</button>
            <span class="timetable__cells" role="cell">${t.list.map((h) => `<span class="tcell tcell--${ratingTone(h.rating)}" title="${shortDate(h.date)}: ${h.rating} ${RATING_LABEL[h.rating]}"><span class="mono">${h.rating}</span></span>`).join('')}</span>
            <span class="mono timetable__ret tone--${retentionTone(t.r)}" role="cell">${Math.round(t.r * 100)}%</span>
            <span class="timetable__next" role="cell">${esc(dueLabel(t.id).replace('Review ', ''))}</span>
          </div>`).join('')}
        </div>` : '<p class="today__empty history__empty">Rate a ${T.word} after you study it. Each rating lands here, and the forgetting curve decides when it comes back.</p>'}
      </details>`;
  }

  /* =========================================================
     CARD CATALOG (js/mule-catalog.js): the syllabus as twelve drawers
     ========================================================= */
  function catalogReady() {
    return !!(state.objectives && Array.isArray(state.objectives.sections) && window.MuleCatalog);
  }
  function mountCatalog() {
    const el = document.getElementById('mcat');
    if (!el || !catalogReady()) return;
    const p = state.progress;
    const sections = state.objectives.sections.map((s) => {
      const items = state.syllabus.filter((x) => x.domain === s.id);
      const done = items.filter((x) => p.done[x.id]).length;
      return { id: s.id, title: s.title, weight: s.weight, objectives: s.objectives, topics: items.length, done, frac: items.length ? done / items.length : 0 };
    });
    try {
      window.MuleCatalog.mount(el, {
        sections,
        selected: state.catalogSel,
        onSelect: (id) => { state.catalogSel = sections.findIndex((s) => s.id === id); },
        onPick: jumpTo
      });
    } catch (e) {
      console.warn('[data-architect] card catalog failed, showing the plain list', e);
      el.innerHTML = '';
    }
  }
  function jumpTo(id) {
    const g = document.getElementById(`group-${id}`);
    if (g) { g.open = true; g.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); }
  }

  /* =========================================================
     STUDY SETS (data/<prefix>_plan.json): ten sets in order, then a
     practice test, then the loop starts again. No dates. Unticked tasks
     from earlier sets show under Left over. Progress: p.sets + p.done.
     ========================================================= */
  function setState() {
    const p = state.progress;
    if (!p.sets || typeof p.sets !== 'object') p.sets = { round: 1, cur: 0, scores: [] };
    return p.sets;
  }
  // Quiz and flashcard scopes "day:<set id>" pick the set's topics
  function dayItemNames(setId) {
    const s = state.plan && (state.plan.sets || []).find((x) => x.id === setId);
    return s ? s.items || [] : [];
  }
  // Set scope helpers for the Quiz, Flashcards and Notes pages ("day:<set id>")
  const setOf = (scope) => (scope && scope.indexOf('day:') === 0 && state.plan && (state.plan.sets || []).find((x) => x.id === scope.slice(4))) || null;
  const setLabel = (s) => `Set ${state.plan.sets.indexOf(s) + 1} · ${s.title}`;
  // "By set" grid: one card per set, linking to #<view>/day:<id>
  function bySetSection(view, countText) {
    const sets = (state.plan && state.plan.sets) || [];
    if (!sets.length) return '';
    const cur = setState().cur;
    return `<h2 class="section-title">By set</h2><div class="decks">${sets.map((x, i) => `<a class="card deck${i === cur ? ' deck--now' : ''}" href="#${view}/day:${x.id}"><span class="deck__name">${esc(setLabel(x))}${i === cur ? ' <span class="chip chip--accent">Now</span>' : ''}</span><span class="mono">${countText(x)}</span></a>`).join('')}</div>`;
  }
  const setTaskText = (t) => esc(t).replace(/&lt;(\/?)code&gt;/g, '<$1code>');
  function setTasks(s) {
    const plan = state.plan;
    return { learn: s.learn || [], build: s.build || [], ask: plan.ask || [], explain: plan.explain || [] };
  }
  function setTaskIds(si) {
    const ss = setState(), s = state.plan.sets[si], t = setTasks(s), out = [];
    (state.plan.steps || []).forEach((st) => (t[st.id] || []).forEach((x, ti) => out.push({ key: `set:${ss.round}:${s.id}:${st.id}:${ti}`, text: x })));
    return out;
  }
  function setCount(si) {
    const ids = setTaskIds(si);
    return [ids.filter((x) => state.progress.done[x.key]).length, ids.length];
  }
  function setTask(key, text) {
    const on = !!state.progress.done[key];
    return `<li class="${on ? 'is-done' : ''}">${checkBtn('done', key, on, text.replace(/<[^>]+>/g, ''))}<span>${setTaskText(text)}</span></li>`;
  }
  // The set's exam objectives, grouped by section, from <prefix>_objectives.json
  function setObjectives(s) {
    const secs = (state.objectives && state.objectives.sections) || [];
    const groups = [];
    (s.objectives || []).forEach((ref) => {
      const [sid, i] = ref.split(':');
      const sec = secs.find((x) => x.id === sid);
      if (!sec || !sec.objectives[+i]) return;
      let g = groups.find((x) => x.sec === sec);
      if (!g) { g = { sec, items: [] }; groups.push(g); }
      g.items.push(sec.objectives[+i]);
    });
    return groups.map((g) => `<div class="sets-obj__group"><p class="sets-obj__sec">${esc(g.sec.title)}<span class="mono">${g.sec.weight}%</span></p><ul>${g.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('');
  }
  function renderPlan() {
    const plan = state.plan;
    if (!plan || !Array.isArray(plan.sets) || !plan.sets.length) return '';
    const ss = setState(), sets = plan.sets, n = sets.length;
    const cur = Math.min(ss.cur, n);

    const track = sets.map((s, i) => { const [d, t] = setCount(i); return `<span class="${i === cur ? 'is-now' : ''}"><i style="--f:${t ? d / t : 0}"></i></span>`; }).join('')
      + `<span class="is-test${cur >= n ? ' is-now' : ''}"><i style="--f:0"></i></span>`;

    // Left over: unticked tasks from sets already passed this round
    const groups = [];
    for (let si = 0; si < cur; si++) {
      const left = setTaskIds(si).filter((x) => !state.progress.done[x.key]);
      if (!left.length) continue;
      const s = sets[si];
      const fp = left.some((x) => x.key.endsWith(':explain:0')) && s.feynman ? `<p class="sets-left__prompt">Feynman: ${esc(s.feynman)}</p>` : '';
      groups.push(`<details class="sets-left__group"${groups.length ? '' : ' open'}><summary><span>Set ${si + 1} · ${esc(s.title)}</span><span class="chip chip--amber">${left.length} left</span><i class="ph ph-caret-down"></i></summary><ul class="plan-tasks">${left.map((x) => setTask(x.key, x.text)).join('')}</ul>${fp}</details>`);
    }
    const leftover = groups.length ? `<section class="panel sets-left" aria-label="Left over"><div class="sets-left__head"><i class="ph ph-arrow-bend-down-right"></i>Left over from earlier sets</div>${groups.join('')}</section>` : '';

    const hist = (ss.scores || []).length ? `<div class="sets-test__hist">${ss.scores.map((x) => `<span class="chip ${x.score >= ((plan.practiceTest || {}).passScore || 80) ? 'chip--green' : 'chip--amber'}">Round ${x.round}: ${x.score}%</span>`).join('')}</div>` : '';
    const pt = plan.practiceTest || {};
    const test = cur >= n
      ? `<section class="panel sets-test" aria-labelledby="testTitle">
          <span class="chip chip--accent">Round ${ss.round} · after Set ${n}</span>
          <h2 id="testTitle">Practice test</h2>
          <p>All questions, timed, no notes, one sitting. Then enter your score. Every miss becomes a flashcard before the next round.</p>
          <div class="panel__row"><button class="btn btn--sm btn--primary" type="button" data-act="quiz-start" data-id="all" data-val="mock"><i class="ph ph-timer"></i>Start the mock exam</button></div>
          <div class="sets-test__score"><input id="setScore" type="number" min="0" max="100" inputmode="numeric" placeholder="Score" aria-label="Practice test score in percent"><span>%</span>
            <button class="btn btn--sm" type="button" data-act="set-loop">Save and start Round ${ss.round + 1}<i class="ph ph-arrow-counter-clockwise"></i></button></div>
          ${hist}
          <div class="panel__row"><button class="btn btn--sm btn--ghost" type="button" data-act="set-open" data-val="${n - 1}"><i class="ph ph-arrow-left"></i>Back to Set ${n}</button></div>
          <p class="panel__hint">${pt.passCount || 2} practice tests at ${pt.passScore || 80}% or more, the latest one timed, and you're ready to book.</p>
        </section>`
      : `<section class="panel sets-test sets-test--locked"><h2><i class="ph ph-lock-simple"></i> Practice test</h2><p>Opens after Set ${n}. Then the loop starts again from Set 1.</p>${hist}</section>`;

    let now = '';
    if (cur < n) {
      const s = sets[cur], t = setTasks(s);
      const [d, total] = setCount(cur);
      const steps = (plan.steps || []).map((st, i) => `<div class="plan-block"><div class="plan-block__head"><span class="mono">${i + 1}</span><h3>${esc(st.title)}</h3></div>${st.hint ? `<p class="sets-hint">${esc(st.hint)}</p>` : ''}
        <ul class="plan-tasks">${(t[st.id] || []).map((x, ti) => setTask(`set:${ss.round}:${s.id}:${st.id}:${ti}`, x)).join('')}</ul></div>`).join('');
      const items = (s.items || []).map(itemByName).filter(Boolean);
      const nQ = state.questions.filter((q) => (s.items || []).includes(q.syllabusItem)).length;
      const nC = state.flashcards.filter((c) => (s.items || []).includes(c.syllabusItem)).length;
      const nN = (s.items || []).reduce((a, name) => a + noteCount(name), 0);
      const obj = setObjectives(s);
      const left = total - d;
      const next = cur === n - 1 ? 'the practice test' : `Set ${cur + 2}`;
      now = `<article class="panel plan-today">
          <div class="plan-today__head">
            <div><span class="chip chip--accent">${d === 0 ? 'Start here' : 'In progress'} · Set ${cur + 1} of ${n}</span><h2 id="planTitle">${esc(s.title)}</h2></div>
            <span class="mono plan-today__count">${d}/${total}</span>
          </div>
          ${items.length ? `<div class="plan-topics">${items.map((it) => `<button type="button" class="chip chip--link" data-act="open-row" data-id="${it.id}">${esc(it.name)}</button>`).join('')}</div>` : ''}
          ${obj ? `<details class="sets-obj" open><summary><h3>What the exam asks</h3><span class="chip">${(s.objectives || []).length} objectives</span><i class="ph ph-caret-down"></i></summary>${obj}</details>` : ''}
          <div class="panel__row plan-actions">
            ${nQ ? `<button class="btn btn--sm btn--primary" type="button" data-act="quiz-start" data-id="day:${s.id}" data-val="practice"><i class="ph ph-list-checks"></i>Quiz this set<span class="count">${nQ}</span></button>` : ''}
            ${nC ? `<button class="btn btn--sm" type="button" data-act="cards-start" data-id="day:${s.id}"><i class="ph ph-cards"></i>This set's flashcards<span class="count">${nC}</span></button>` : ''}
            ${nN ? `<a class="btn btn--sm" href="#notes/day:${s.id}"><i class="ph ph-notebook"></i>This set's notes<span class="count">${nN}</span></a>` : ''}
            <button class="btn btn--sm" type="button" data-act="focus-start" data-id="" data-val="50" data-brk="10"><i class="ph ph-timer"></i>Focus 50 + 10</button>
          </div>
          ${steps}
          ${s.feynman ? explainBox(`feynman-${s.id}`, s.feynman) : ''}
          <div class="sets-foot">
            <small>${left ? `${left} task${left === 1 ? '' : 's'} left. Anything unticked moves to Left over.` : 'Every task is done.'}</small>
            <span class="sets-foot__btns">${cur > 0 ? `<button class="btn btn--sm btn--ghost" type="button" data-act="set-open" data-val="${cur - 1}"><i class="ph ph-arrow-left"></i>Back to Set ${cur}</button>` : ''}
            <button class="btn btn--sm${left ? '' : ' btn--primary'}" type="button" data-act="set-next">${left ? 'Move on to' : 'Done, open'} ${next}<i class="ph ph-arrow-right"></i></button></span>
          </div>
        </article>`;
    }

    const row = (si, kind) => {
      const s = sets[si], [d, total] = setCount(si);
      const right = kind === 'done'
        ? (d === total ? '<span class="chip chip--green"><i class="ph ph-check"></i>Done</span>' : `<span class="chip chip--amber">${total - d} left</span>`)
        : '<i class="ph ph-lock-simple sets-row__lock"></i>';
      return `<details class="sets-row sets-row--${kind}"><summary><span class="sets-row__num mono">Set ${si + 1}</span><span class="sets-row__title">${esc(s.title)}<small>${(s.items || []).length} topics · ${(s.objectives || []).length} objectives</small></span>${right}</summary>
        <div class="sets-row__body"><p class="sets-obj__sec">Topics</p><ul>${(s.items || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul><div class="sets-obj">${setObjectives(s)}</div>${kind === 'done' ? `<div class="panel__row"><button class="btn btn--sm" type="button" data-act="set-open" data-val="${si}"><i class="ph ph-arrow-counter-clockwise"></i>Open Set ${si + 1} again</button></div>` : ''}</div></details>`;
    };
    const upcoming = sets.map((s, i) => i).filter((i) => i > cur);
    const done = sets.map((s, i) => i).filter((i) => i < cur);

    return `<section class="plan sets enter" style="--i:1" aria-labelledby="planTitle">
      <div class="sets-track" aria-hidden="true">${track}</div>
      <div class="sets-legend"><span>Round ${ss.round}</span><span>${cur >= n ? 'Practice test' : `Set ${cur + 1} of ${n}`}</span></div>
      ${leftover}
      ${cur < n ? now : test}
      ${upcoming.length ? `<p class="sets-label">Coming up</p><section class="panel sets-rows">${upcoming.map((i) => row(i, 'up')).join('')}</section>` : ''}
      ${cur < n ? test : ''}
      ${done.length ? `<p class="sets-label">Earlier sets</p><section class="panel sets-rows">${done.map((i) => row(i, 'done')).join('')}</section>` : ''}
    </section>`;
  }
  // On the side track's home page, a pointer back to the main exam
  function mainTrackBanner() {
    if (T.id !== 'da') return '';
    return `<a class="panel main-track" href="?track=mule#home"><span class="nav__mark nav__mark--alt"><i class="ph ${TRACKS.mule.icon}"></i></span><span><strong>Main exam: ${esc(TRACKS.mule.name)}</strong><small>Keep this side track to about 15 minutes a day, then switch back.</small></span><i class="ph ph-arrow-right"></i></a>`;
  }

  function renderItem(it) {
    const p = state.progress;
    const done = !!p.done[it.id];
    const isModule = isStudy(it);
    const q = countFor(state.questions, it.name);
    const f = countFor(state.flashcards, it.name);
    const n = noteCount(it.name);
    const last = lastReview(it.id);
    const open = state.expanded === it.id;
    const chips = [
      `<span class="chip${isModule ? ' chip--accent' : ''}">${it.type === 'Topic' ? '<i class="ph ph-book-open"></i>Topic' : isModule ? '<i class="ph ph-graduation-cap"></i>Trailhead' : '<i class="ph ph-file-text"></i>Doc'}</span>`,
      last ? `<span class="chip chip--${ratingTone(last.rating)}">${last.rating}/5 ${dueLabel(it.id)}</span>` : '',
      p.explain[it.id] && p.explain[it.id].status === 'gaps' ? '<span class="chip chip--red"><i class="ph ph-warning-circle"></i>Gaps</span>' : '',
      p.focus[it.id] ? `<span class="chip"><i class="ph ph-clock"></i>${p.focus[it.id]} min</span>` : '',
      it.priority === 'low' ? '<span class="chip">Low priority</span>' : '',
      it.external ? '<span class="chip">Third party</span>' : '',
      it.fixed && it.note ? '<span class="chip chip--ok"><i class="ph ph-link"></i>Link updated</span>' : ''
    ].join('');
    return `<div class="item${done ? ' is-done' : ''}${open ? ' is-open' : ''}" id="row-${it.id}">
      ${checkBtn('done', it.id, done, `Mark ${it.name} done`)}
      <div class="item__body">
        <button type="button" class="item__name" data-act="expand" data-id="${it.id}" aria-expanded="${open}">${esc(it.name)}<i class="ph ph-caret-down"></i></button>
        <div class="item__meta">${chips}</div>${it.note ? `<span class="item__note">${esc(it.note)}</span>` : ''}</div>
      <div class="item__actions">
        ${isModule || q ? (() => { const k = quizCounts(quizPool(it.id)); return `<a class="btn btn--sm btn--quiz" href="#quiz/${esc(it.id)}" data-act="quiz-next-left" data-id="${esc(it.id)}" title="${quizLine(k)}" aria-label="Quiz, ${k.left ? `${k.left} of ${k.total} questions left` : 'all answered, review'}"><i class="ph ph-list-checks"></i>Quiz<span class="count${k.left || !k.total ? '' : ' count--done'}">${k.total && !k.left ? '✓' : k.left}</span></a>`; })() : ''}
        ${isModule || f ? (() => { const k = cardCounts(deckFor(it.id)); return `<a class="btn btn--sm btn--cards" href="#cards/${esc(it.id)}" data-act="cards-next-left" data-id="${esc(it.id)}" title="${cardLine(k)}" aria-label="Flashcards, ${k.left ? `${k.left} of ${k.total} cards left` : 'all learned, review'}"><i class="ph ph-cards"></i>Flashcards<span class="count${k.left || !k.total ? '' : ' count--done'}">${k.total && !k.left ? '✓' : k.left}</span></a>`; })() : ''}
        ${isModule || n ? `<a class="btn btn--sm btn--notes" href="#notes/${esc(it.id)}" aria-label="Notes, ${n} points"><i class="ph ph-notebook"></i>Notes<span class="count">${n}</span></a>` : ''}
        ${openBtn(it.link, it.type === 'Topic' ? 'Docs' : isModule ? 'Trail' : 'Open')}
      </div>
      ${open ? renderPanel(it) : ''}
    </div>`;
  }

  // Per-topic resources: docs, course module, practice tool, own tools, AI prompts
  function topicResources(it) {
    const r = state.resources;
    if (!r) return '';
    const dom = (r.byDomain || {})[it.domain] || {};
    const link = (l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener"><i class="ph ph-arrow-square-out"></i>${esc(l.label)}</a>${l.note ? `<small>${esc(l.note)}</small>` : ''}</li>`;
    const group = (title, list) => (list && list.length ? `<div class="tres__group"><h5>${title}</h5><ul>${list.map(link).join('')}</ul></div>` : '');
    const docs = (it.link ? [{ label: 'Official docs', url: it.link }] : []).concat((r.byTopic || {})[it.name] || []);
    const over = (r.promptOverrides || {})[it.name] || {};
    const fill = (s) => String(s || '').replace(/\{topic\}/g, it.name).replace(/\{section\}/g, domainOf(it.domain).name);
    const prompts = [['notebooklm', 'NotebookLM: study chat'], ['audio', 'NotebookLM: Audio Overview → Customize'], ['gemini', 'Gemini: tutor session (paste NotebookLM\'s answer at the end)']]
      .map(([k, label]) => { const text = fill(over[k] || (r.prompts || {})[k]); if (!text) return '';
        const pid = `prompt-${it.id}-${k}`;
        return `<details class="tres__prompt"><summary>${esc(label)}<i class="ph ph-caret-down"></i></summary>
          <pre id="${pid}">${esc(text)}</pre><button class="btn btn--sm" type="button" data-act="copy" data-id="${pid}"><i class="ph ph-copy"></i>Copy prompt</button></details>`; }).join('');
    return `<section class="panel__block tres" aria-label="Resources">
      <h4><i class="ph ph-books"></i>Resources</h4>
      <div class="tres__grid">${group('Read', docs)}${group('Course', dom.course)}${group('Practice', dom.practice)}${group('Your tools', r.common)}</div>
      ${prompts ? `<div class="tres__group"><h5>AI study prompts</h5>${prompts}<p class="panel__hint">Add the docs page to NotebookLM as a Website source, run the first prompt, then paste its answer into the Gemini prompt.</p></div>` : ''}
    </section>`;
  }

  function renderPanel(it) {
    const last = lastReview(it.id);
    const rateBtns = [1, 2, 3, 4, 5].map((r) => `<button type="button" class="rate rate--${ratingTone(r)}${last && last.date === todayIso() && last.rating === r ? ' is-on' : ''}" data-act="rate" data-id="${it.id}" data-val="${r}"><span class="mono">${r}</span><small>${RATING_LABEL[r]}</small></button>`).join('');
    return `<div class="study-panel">
      <section class="panel__block">
        <h4>How well can you recall this without looking?</h4>
        <div class="rates" role="group" aria-label="Recall rating">${rateBtns}</div>
        <p class="panel__hint">${last ? `Last rated ${last.rating}/5 on ${shortDate(last.date)}. ${dueLabel(it.id)}.` : `Rate it after you finish the ${T.word}. Low ratings come back tomorrow, high ones in a week or a month.`}</p>
      </section>
      ${explainBox(it.id, `What is "${it.name}" about, and when would ${T.audience} use it?`)}
      ${topicResources(it)}
      <section class="panel__block panel__row">
        ${rereadBtn(it.id, true)}
        <button class="btn btn--sm" type="button" data-act="focus-start" data-id="${it.id}" data-val="25" data-brk="5"><i class="ph ph-timer"></i>Focus 25 min</button>
        <button class="btn btn--sm" type="button" data-act="focus-start" data-id="${it.id}" data-val="50" data-brk="10"><i class="ph ph-timer"></i>Focus 50 min</button>
      </section>
    </div>`;
  }

  /* =========================================================
     VIEW: MATERIALS
     ========================================================= */
  function renderMaterials() {
    const mat = state.materials;
    if (!mat) return `${topbar()}${banner()}<div class="card error-card"><h2>Materials not available</h2><p>${dataFile('materials')} didn't load.</p></div>`;
    const p = state.progress;
    const core = mat.core.map((c) => `<article class="core__card">
        <div class="core__top"><h3>${esc(c.title)}</h3><span class="chip">${esc(domainOf(c.domain).name)}</span></div>
        <p>${esc(c.why)}</p>
        <div class="core__links">${c.links.map((l) => openBtn(l.url, l.label)).join('')}</div>
        <div class="core__foot"><span class="done-label">${checkBtn('done', c.id, !!p.done[c.id], `Mark ${c.title} read`)}${p.done[c.id] ? 'Read' : 'Not read yet'}</span>${rereadBtn(c.id)}</div>
      </article>`).join('');
    const res = mat.resources.map((r) => `<div class="card res">
        <div class="res__body"><span class="res__title">${esc(r.title)}</span>
          <div class="item__meta"><span class="chip">${esc(r.type)}</span><span class="chip">${r.free ? 'Free' : 'Paid'}</span></div></div>
        <div class="res__actions">${checkBtn('done', r.id, !!p.done[r.id], `Mark ${r.title} done`)}${openBtn(r.url)}</div></div>`).join('');
    const avoid = (mat.avoid || []).map((a) => `<li><strong>${esc(a.name)}.</strong> ${esc(a.reason)}</li>`).join('');
    return `${topbar()}${banner()}
      <header class="view-head"><h1>Materials</h1><p>Start with the ${mat.core.length} core sources that most exam questions come from. Everything else supports them.</p></header>
      <h2 class="section-title" style="margin-top:0">High-yield core</h2>
      <section class="core">${core}</section>
      <h2 class="section-title">More resources</h2>
      <section class="res-list">${res}</section>
      ${avoid ? `<section class="avoid"><h3><i class="ph ph-prohibit"></i>Avoid: brain dumps</h3><ul>${avoid}</ul></section>` : ''}`;
  }

  /* =========================================================
     RECALL MODE (notes hidden behind tap-to-reveal)
     ========================================================= */
  function cueOf(text) {
    const colon = text.indexOf(':');
    if (colon > 0 && colon <= 48) return text.slice(0, colon);
    const q = text.indexOf('?');
    if (q > 0 && q <= 120) return text.slice(0, q + 1);
    return text.split(/\s+/).slice(0, 4).join(' ') + '...';
  }
  function recallPoint(key, front, back, source) {
    const p = state.progress;
    const shown = state.revealed.has(key);
    const mark = p.recall[key];
    return `<li class="recall${mark ? ' recall--' + mark : ''}">
      ${shown
        ? `<div class="recall__answer"><span class="recall__cue">${esc(front)}</span><span>${esc(back)}</span></div>
           <span class="seg recall__grade" role="group" aria-label="How well did you recall it">${RECALL_GRADES.map(([val, label, icon, tone], i) =>
             `<button type="button" class="seg__btn${mark === val ? ' is-on is-' + tone : ''}" data-act="recall-mark" data-id="${esc(key)}" data-val="${val}" data-front="${esc(front)}" data-back="${esc(back)}" data-source="${esc(source)}"><i class="ph ${icon}"></i>${label}<kbd>${i + 1}</kbd></button>`).join('')}
           </span>`
        : `<button type="button" class="recall__hidden" data-act="reveal" data-id="${esc(key)}"><span class="recall__cue">${esc(front)}</span><span class="recall__tap"><i class="ph ph-eye"></i>Recall, then tap</span></button>`}
    </li>`;
  }
  // A note point is plain text; in recall mode its cue is shown and the rest hidden
  function pointList(arr, keyBase, source, cls = '') {
    if (!state.progress.recallMode) return `<ul class="${cls}">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    // The cue is shown as the heading, so drop a "Label:" prefix from the revealed text
    const body = (x, cue) => (x.startsWith(cue + ':') ? x.slice(cue.length + 1).trim().replace(/^./, (c) => c.toUpperCase()) : x);
    return `<ul class="recall-list ${cls}">${arr.map((x, i) => { const cue = cueOf(x); return recallPoint(`${keyBase}:${i}`, cue, body(x, cue), source); }).join('')}</ul>`;
  }
  function recallToggle() {
    const on = state.progress.recallMode;
    return `${on ? '<span class="kbd-hint">Space reveals the next point. 1, 2, 3 grade it.</span>' : ''}<button type="button" class="btn btn--sm${on ? ' btn--primary' : ''}" data-act="recall-toggle" aria-pressed="${on}"><i class="ph ${on ? 'ph-eye-slash' : 'ph-brain'}"></i>${on ? 'Recall mode on' : 'Recall mode'}</button>`;
  }
  function recallScore(prefix) {
    const marks = Object.entries(state.progress.recall).filter(([k]) => k.startsWith(prefix + ':'));
    if (!marks.length) return '';
    const n = (v) => marks.filter(([, x]) => x === v).length;
    return `<span class="chip chip--green">${n('got')} got</span>${n('partial') ? `<span class="chip chip--amber">${n('partial')} partly</span>` : ''}${n('missed') ? `<span class="chip chip--red">${n('missed')} missed</span>` : ''}`;
  }

  /* =========================================================
     VIEW: NOTES (domain chapters, and module notes at #notes/<item>)
     ========================================================= */
  function renderNotes() {
    if (setOf(state.route.arg)) return renderSetNotes(setOf(state.route.arg));
    if (state.route.arg) return renderModuleNotes(itemById(state.route.arg));
    const notes = state.notes;
    if (!notes.length) {
      const withNotes = state.syllabus.filter((i) => noteCount(i.name));
      return `${topbar()}${banner()}
        <header class="view-head"><h1>Notes</h1><p>Read a topic's notes once, then switch on recall mode: try to recall each point before you reveal it.</p></header>
        ${bySetSection('notes', (x) => `${(x.items || []).reduce((a, n) => a + noteCount(n), 0)} points`)}
        ${withNotes.length ? `<h2 class="section-title">${T.id === 'mule' ? 'By topic' : 'By module'}</h2><div class="decks">${withNotes.map((i) => `<a class="card deck" href="#notes/${i.id}"><span class="deck__name">${esc(i.name)}</span><span class="mono">${noteCount(i.name)} points</span></a>`).join('')}</div>` : `<div class="card empty"><div class="empty__icon"><i class="ph ph-notebook"></i></div><h2>No notes yet</h2><p>Paste notes for a topic into the ${T.ingest} agent and they appear here.</p></div>`}
        ${memoryHooks()}`;
    }
    if (!state.noteDomain || !notes.some((n) => n.domain === state.noteDomain)) state.noteDomain = notes[0].domain;
    const ch = notes.find((n) => n.domain === state.noteDomain);
    const p = state.progress;
    const read = !!p.notesRead[ch.domain];
    const rid = `notes-${ch.domain}`;
    const block = (icon, title, body) => `<section class="note-block"><h3><i class="ph ${icon}"></i>${title}</h3>${body}</section>`;
    const src = ch.title;

    const pills = notes.map((n) => `<button type="button" class="pill" data-act="chapter" data-id="${n.domain}" aria-pressed="${n.domain === ch.domain}">${p.notesRead[n.domain] ? '<i class="ph ph-check"></i>' : ''}${esc(domainOf(n.domain).name)}</button>`).join('');
    const withNotes = state.syllabus.filter((i) => noteCount(i.name));
    const numbers = p.recallMode
      ? pointList(ch.numbers || [], `${rid}:numbers`, src)
      : `<div class="numbers">${(ch.numbers || []).map((x) => `<div>${esc(x)}</div>`).join('')}</div>`;

    return `${topbar()}${banner()}
      <header class="view-head"><h1>Notes</h1><p>Read a chapter once, then switch on recall mode: try to recall each point before you reveal it.</p></header>
      <nav class="pills" aria-label="Chapters">${pills}</nav>
      <article class="card chapter">
        <div class="chapter__head"><h2>${esc(ch.title)}</h2>
          <div class="item__meta">${recallScore(rid)}<span class="chip">${domainOf(ch.domain).weight}% of exam</span>${ch.status === 'draft' ? '<span class="chip chip--warn">Draft: check against sources</span>' : ''}${recallToggle()}</div></div>
        ${ch.verified ? `<p class="chapter__flag"><i class="ph ph-seal-check"></i> ${esc(ch.verified)}</p>` : ''}
        ${(ch.concepts || []).length ? block('ph-lightbulb', 'Key concepts', pointList(ch.concepts, `${rid}:concepts`, src)) : ''}
        ${(ch.rules || []).length ? block('ph-git-branch', 'Decision rules', pointList(ch.rules, `${rid}:rules`, src)) : ''}
        ${(ch.numbers || []).length ? block('ph-hash', 'Numbers to memorize', numbers) : ''}
        ${(ch.traps || []).length ? block('ph-warning', 'Exam traps', pointList(ch.traps, `${rid}:traps`, src, 'traps')) : ''}
        ${(ch.keywords || []).length ? block('ph-key', 'Scenario keywords', pointList(ch.keywords, `${rid}:keywords`, src)) : ''}
        ${(ch.sources || []).length ? block('ph-link', 'Sources', `<div class="sources">${ch.sources.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, ''))}</a>`).join('')}</div>`) : ''}
        ${explainBox(rid, `Explain ${ch.title} to a friend in a few sentences. Where you get stuck is what to study next.`)}
        <div class="chapter__foot">
          <button class="btn ${read ? '' : 'btn--primary'}" type="button" data-act="noteread" data-id="${ch.domain}"><i class="ph ${read ? 'ph-check-circle' : 'ph-check'}"></i>${read ? 'Read' : 'Mark as read'}</button>
          ${rereadBtn(rid, true)}
        </div>
      </article>
      ${memoryHooks()}
      ${bySetSection('notes', (x) => `${(x.items || []).reduce((a, n) => a + noteCount(n), 0)} points`)}
      ${withNotes.length ? `<h2 class="section-title">${T.id === 'mule' ? 'Topic notes' : 'Module notes'}</h2><div class="decks">${withNotes.map((i) => `<a class="card deck" href="#notes/${i.id}"><span class="deck__name">${esc(i.name)}</span><span class="mono">${noteCount(i.name)} points</span></a>`).join('')}</div>` : ''}`;
  }

  /* =========================================================
     MEMORY HOOKS (cheat sheet of every flashcard that carries a mnemonic)
     ========================================================= */
  function memoryHooks() {
    const hooks = state.flashcards.filter((c) => c.mnemonic);
    if (!hooks.length) return '';
    const body = state.progress.recallMode
      ? `<ul class="recall-list">${hooks.map((c) => recallPoint(`hook:${c.id}`, c.front, `${c.back} Hook: ${c.mnemonic}`, c.syllabusItem)).join('')}</ul>`
      : `<div class="hooks">${hooks.map((c) => `<article class="hook"><span class="hook__mnemonic"><i class="ph ph-lightbulb"></i>${esc(c.mnemonic)}</span><span class="hook__front">${esc(c.front)}</span><span class="hook__back">${esc(c.back)}</span><span class="hook__src">${esc(c.syllabusItem)}</span></article>`).join('')}</div>`;
    return `<section class="card chapter hooks-wrap" aria-labelledby="hooksTitle">
      <div class="chapter__head"><h2 id="hooksTitle">Memory hooks</h2><div class="item__meta">${recallScore('hook')}<span class="chip">${hooks.length}</span></div></div>
      <p class="panel__hint">Short phrases that link a fact to something easy to picture. Read the hook first, then say the fact out loud.</p>
      ${body}</section>`;
  }

  /* =========================================================
     VIEW: MAP (bird's-eye syllabus tree; recreate it from memory)
     ========================================================= */
  // Concept labels come from "Label: detail" note points
  function conceptsFor(itemName) {
    return [].concat(...moduleNotesFor(itemName).map((n) => n.points || []))
      .map((x) => { const c = x.indexOf(':'); return c > 0 && c <= 48 ? x.slice(0, c) : null; })
      .filter(Boolean);
  }
  function mapNode(key, label, cls) {
    if (state.progress.mapRecall && !state.revealed.has(key)) {
      return `<button type="button" class="mm__blank ${cls}" data-act="map-reveal" data-id="${esc(key)}" aria-label="Hidden. Recall it, then reveal"><span aria-hidden="true">${'&nbsp;'.repeat(Math.min(28, Math.max(8, label.length)))}</span></button>`;
    }
    return `<span class="${cls}">${esc(label)}</span>`;
  }
  function renderMap() {
    const p = state.progress;
    const on = p.mapRecall;
    let total = 0;
    const domains = studyDomains().map((d) => {
      const items = state.syllabus.filter((i) => i.domain === d.id);
      if (!items.length) return '';
      const rows = items.map((it) => {
        const concepts = conceptsFor(it.name);
        const last = lastReview(it.id);
        total += 1 + concepts.length;
        const head = `<span class="conf conf--${last ? ratingTone(last.rating) : 'none'}" aria-hidden="true"></span>${mapNode(`map:${it.id}`, it.name, 'mm__item-name')}
          ${on ? '' : `<a class="mm__go" href="#notes/${it.id}" aria-label="Notes for ${esc(it.name)}"><i class="ph ph-arrow-right"></i></a>`}`;
        if (!concepts.length) return `<li class="mm__item"><div class="mm__row">${head}</div></li>`;
        return `<li class="mm__item"><details${on ? ' open' : ''}><summary class="mm__row">${head}<span class="mono mm__n">${concepts.length}</span></summary>
          <ul class="mm__concepts">${concepts.map((c, i) => `<li>${mapNode(`map:${it.id}:${i}`, c, 'mm__concept')}</li>`).join('')}</ul></details></li>`;
      }).join('');
      return `<li class="mm__domain"><details open><summary><h2>${esc(d.name)}</h2><span class="chip">${d.weight}%</span><span class="mono mm__n">${items.length}</span><i class="ph ph-caret-down"></i></summary>
        <ul class="mm__items">${rows}</ul></details></li>`;
    }).join('');
    const shown = [...state.revealed].filter((k) => k.startsWith('map:')).length;
    return `${topbar()}${banner()}
      <header class="view-head"><h1>Syllabus map</h1><p>The whole exam on one page: domains, the ${T.word}s in each, and the concepts in your notes. Read it top-down before the details. Later, hide the names and rebuild the map from memory.</p></header>
      <div class="mm__bar">
        <button type="button" class="btn btn--sm${on ? ' btn--primary' : ''}" data-act="map-recall" aria-pressed="${on}"><i class="ph ${on ? 'ph-eye-slash' : 'ph-brain'}"></i>${on ? 'Recreating from memory' : 'Recreate from memory'}</button>
        ${on ? `<span class="chip mono">${shown}/${total} revealed</span><button type="button" class="btn btn--sm" data-act="map-hide"><i class="ph ph-arrow-counter-clockwise"></i>Hide all again</button><span class="kbd-hint">Say each name out loud before you reveal it. Space reveals the next one.</span>` : ''}
      </div>
      <div id="syllabusAnatomy" class="sa-host" aria-live="off"></div>
      <section class="panel mm"><div class="mm__root"><span class="nav__mark"><i class="ph ${T.icon}"></i></span><span><strong>${esc(state.meta.exam.name)}</strong><small>${state.meta.exam.questions} questions, ${state.meta.exam.minutes} minutes</small></span></div>
        <ul class="mm__domains">${domains}</ul></section>`;
  }

  // A set's notes: every topic in the set, one after another, same recall mode
  function renderSetNotes(set) {
    const items = (set.items || []).map(itemByName).filter(Boolean);
    const total = items.reduce((a, it) => a + noteCount(it.name), 0);
    const nQ = quizPool('day:' + set.id).length, nC = deckFor('day:' + set.id).length;
    return `${topbar()}${banner()}${backHead(setLabel(set), `Notes for the ${items.length} topics in this set${total ? `, ${total} points` : ''}. Read each topic once, then switch on recall mode.`)}
      <div class="panel__row set-notes__actions">
        ${nQ ? `<button class="btn btn--sm btn--primary" type="button" data-act="quiz-start" data-id="day:${set.id}" data-val="practice"><i class="ph ph-list-checks"></i>Quiz this set<span class="count">${nQ}</span></button>` : ''}
        ${nC ? `<button class="btn btn--sm" type="button" data-act="cards-start" data-id="day:${set.id}"><i class="ph ph-cards"></i>This set's flashcards<span class="count">${nC}</span></button>` : ''}
      </div>
      <nav class="pills" aria-label="Topics in this set">${items.map((it) => `<a class="pill" href="#notes/${it.id}">${state.progress.notesRead[it.id] ? '<i class="ph ph-check"></i>' : ''}${esc(it.name)}</a>`).join('')}</nav>
      <div class="set-notes">${items.map((it) => moduleNotesCard(it, true)).join('')}</div>`;
  }
  function renderModuleNotes(item) {
    if (!item) return `${topbar()}${backHead('Notes not found', '')}`;
    return `${topbar()}${banner()}${backHead(item.name, `Your notes for this ${unitOf(item)}.`)}
      ${moduleNotesCard(item, false)}
      ${state.resources ? `<article class="card chapter">${topicResources(item)}</article>` : ''}`;
  }
  // One topic's notes card. In a set, the heading is the topic name and empty topics say so briefly.
  function moduleNotesCard(item, inSet) {
    const entries = moduleNotesFor(item.name);
    const points = [].concat(...entries.map((e) => e.points || []));
    const principles = [].concat(...entries.map((e) => e.principles || []));
    const pairs = [].concat(...entries.map((e) => e.recall || []));
    const key = `mod-${item.id}`;
    const p = state.progress;
    const pairHtml = pairs.length
      ? `<section class="note-block"><h3><i class="ph ph-question"></i>Recall questions</h3><ul class="recall-list">${pairs.map((pr, i) => recallPoint(`${key}:qa:${i}`, pr.q, pr.a, item.name)).join('')}</ul></section>`
      : '';
    return `${entries.length ? `<article class="card chapter" id="set-note-${item.id}">
        <div class="chapter__head"><h2>${inSet ? `<a href="#notes/${item.id}">${esc(item.name)}</a>` : 'Notes'}</h2><div class="item__meta">${recallScore(key)}${recallToggle()}</div></div>
        ${points.length ? `<section class="note-block"><h3><i class="ph ph-lightbulb"></i>Key concepts</h3>${pointList(points, `${key}:pts`, item.name)}</section>` : ''}
        ${principles.length ? `<section class="note-block"><h3><i class="ph ph-git-branch"></i>Core principles</h3>${pointList(principles, `${key}:prn`, item.name)}</section>` : ''}
        ${pairHtml}
        ${explainBox(item.id, `What is "${item.name}" about, and when would ${T.audience} use it?`)}
        <div class="chapter__foot">
          <button class="btn ${p.notesRead[item.id] ? '' : 'btn--primary'}" type="button" data-act="noteread" data-id="${item.id}"><i class="ph ph-check"></i>${p.notesRead[item.id] ? 'Read' : 'Mark as read'}</button>
          ${rereadBtn(item.id, true)}
        </div>
      </article>` : inSet
        ? `<article class="card chapter set-notes__empty"><div class="chapter__head"><h2><a href="#notes/${item.id}">${esc(item.name)}</a></h2></div><p class="panel__hint">No notes for this topic yet. Paste them into the ${T.ingest} agent and they appear here.</p></article>`
        : `<div class="card empty"><div class="empty__icon"><i class="ph ph-notebook"></i></div><h2>No notes here yet</h2><p>Paste your notes for this ${T.word} into the ${T.ingest} agent and they appear here.</p>${explainBox(item.id, `What is "${item.name}" about, and when would ${T.audience} use it?`)}</div>`}`;
  }

  /* =========================================================
     VIEW: QUIZ (practice with instant feedback, or a timed mock)
     ========================================================= */
  function quizPool(scope) {
    const qs = state.questions;
    if (scope === 'all') return qs;
    if (scope === 'wrong') return qs.filter((q) => (state.progress.quizStats[q.id] || {}).last === false);
    if (scope.indexOf('day:') === 0) { const names = dayItemNames(scope.slice(4)); return qs.filter((q) => names.includes(q.syllabusItem)); }
    const item = itemById(scope);
    return item ? qs.filter((q) => q.syllabusItem === item.name) : [];
  }
  // Mock exam: questions drawn per domain in proportion to the exam weights
  function mockPool() {
    const total = Math.min(60, state.questions.length);
    const picked = [];
    const byDomain = studyDomains().map((d) => ({ d, pool: shuffle(state.questions.filter((q) => q.domain === d.id)) }));
    byDomain.forEach(({ d, pool }) => picked.push(...pool.slice(0, Math.round((total * d.weight) / 100))));
    const rest = shuffle(state.questions.filter((q) => !picked.includes(q)));
    while (picked.length < total && rest.length) picked.push(rest.pop());
    return shuffle(picked.slice(0, total));
  }
  function startQuiz(scope, mode) {
    const pool = mode === 'mock' ? interleave(mockPool()) : interleave(quizPool(scope));
    if (!pool.length) return;
    const minutes = Math.ceil((state.meta.exam.minutes * pool.length) / state.meta.exam.questions);
    state.quiz = { scope, mode, ids: pool.map((q) => q.id), idx: 0, picks: {}, checked: {}, endAt: mode === 'mock' ? Date.now() + minutes * 60000 : null, finished: false };
  }
  const qById = (id) => state.questions.find((q) => q.id === id);
  const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  function recordAnswer(q, picks) {
    const ok = sameSet(picks, q.answer);
    const s = state.progress.quizStats[q.id] || (state.progress.quizStats[q.id] = { right: 0, wrong: 0, last: null });
    if (ok) s.right++; else s.wrong++;
    s.last = ok;
    saveProgress();
    ledger('QuizAttempts', { question_id: q.id, topic: q.syllabusItem || '', ok });
    return ok;
  }

  function renderQuiz() {
    const scope = state.route.arg;
    const item = scope && scope !== 'all' && scope !== 'wrong' ? itemById(scope) : null;
    const set = setOf(scope);
    const z = state.quiz;
    if (z && z.scope === (scope || 'all') && !z.finished) return renderQuestion(z, item);
    if (z && z.scope === (scope || 'all') && z.finished) return renderQuizResult(z, item);

    if (set) {
      const pool = quizPool(scope);
      return `${topbar()}${banner()}${backHead(setLabel(set), `Quiz questions for the ${set.items.length} topics in this set.`)}
        <div class="card empty">
          <div class="empty__icon"><i class="ph ph-list-checks"></i></div>
          <h2>${pool.length ? `${pool.length} questions` : 'No questions here yet'}</h2>
          <p>${pool.length ? 'Practice mode, mixed across the set\'s topics: answer, check, read the explanation. Wrong answers go into your review queue.' : `Paste quizzes for this set's topics into the ${T.ingest} agent and they appear here.`}</p>
          ${pool.length ? `<button class="btn btn--primary" type="button" data-act="quiz-start" data-id="${esc(scope)}" data-val="practice"><i class="ph ph-play"></i>Start practice</button>` : ''}
        </div>`;
    }
    if (item) {
      const pool = quizPool(item.id);
      return `${topbar()}${banner()}${backHead(item.name, `Quiz questions for this ${unitOf(item)}.`)}
        <div class="card empty">
          <div class="empty__icon"><i class="ph ph-list-checks"></i></div>
          <h2>${pool.length ? `${pool.length} questions` : 'No questions here yet'}</h2>
          ${pool.length ? `<p class="mono">${quizLine(quizCounts(pool))}</p>` : ''}
          <p>${pool.length ? 'Practice mode: answer, check, read the explanation. Wrong answers go into your review queue.' : `Paste your quiz for this ${T.word} into the ${T.ingest} agent and it appears here.`}</p>
          ${pool.length ? `<button class="btn btn--primary" type="button" data-act="quiz-start" data-id="${item.id}" data-val="practice"><i class="ph ph-play"></i>Start practice</button>` : ''}
        </div>`;
    }

    const all = state.questions;
    const wrong = quizPool('wrong');
    const perItem = state.syllabus.map((i) => ({ i, n: countFor(all, i.name) })).filter((x) => x.n);
    const minutes = Math.ceil((state.meta.exam.minutes * Math.min(60, all.length)) / state.meta.exam.questions);
    return `${topbar()}${banner()}
      <header class="view-head"><h1>Quiz</h1><p>Mixing ${T.word}s in one session is harder than drilling one, and it sticks better.</p>${all.length ? `<p class="mono view-head__stat">All questions: ${quizLine(quizCounts(all))}</p>` : ''}</header>
      ${all.length ? `<section class="quiz-modes">
        <button class="card mode" type="button" data-act="quiz-start" data-id="all" data-val="practice"><i class="ph ph-shuffle"></i><strong>Mixed practice</strong><span>All ${all.length} questions, shuffled across ${T.word}s, with instant feedback.</span></button>
        <button class="card mode" type="button" data-act="quiz-start" data-id="wrong" data-val="practice"${wrong.length ? '' : ' disabled'}><i class="ph ph-arrow-counter-clockwise"></i><strong>Wrong answers</strong><span>${wrong.length ? `${wrong.length} questions you missed last time.` : 'Nothing to redo yet.'}</span></button>
        <button class="card mode" type="button" data-act="quiz-start" data-id="all" data-val="mock"><i class="ph ph-alarm"></i><strong>Mock exam</strong><span>${Math.min(60, all.length)} questions weighted like the real exam, ${minutes} minutes, scored at the end.</span></button>
      </section>
      <h2 class="section-title">By ${T.word}</h2>
      <div class="decks">${perItem.map((x) => `<a class="card deck" href="#quiz/${x.i.id}"><span class="deck__name">${esc(x.i.name)}</span><span class="mono">${quizLine(quizCounts(quizPool(x.i.id)))}</span></a>`).join('')}</div>`
      : `<div class="card empty"><div class="empty__icon"><i class="ph ph-list-checks"></i></div><h2>No questions yet</h2><p>As you finish each ${T.unit}, paste its quiz into the ${T.ingest} agent. Questions show up here and on the ${T.word}'s row.</p></div>`}`;
  }

  function renderQuestion(z, item) {
    const q = qById(z.ids[z.idx]);
    markSeen('q', q);
    const picks = z.picks[q.id] || [];
    const checked = z.mode === 'practice' && z.checked[q.id];
    const multi = q.answer.length > 1;
    const left = z.endAt ? Math.max(0, z.endAt - Date.now()) : null;
    const opts = q.options.map((o) => {
      const L = letterOf(o);
      const on = picks.includes(L);
      let cls = on ? ' is-picked' : '';
      if (checked) cls += q.answer.includes(L) ? ' is-right' : on ? ' is-wrong' : '';
      return `<button type="button" class="option${cls}" data-act="quiz-pick" data-val="${L}"${checked ? ' disabled' : ''}><span class="option__letter mono">${L}</span><span>${esc(o.replace(/^\s*[A-Z][).:]\s*/, ''))}</span></button>`;
    }).join('');
    const ok = checked && sameSet(picks, q.answer);
    const last = z.idx === z.ids.length - 1;
    return `${topbar()}
      <div class="quiz-top">
        <button class="btn btn--sm" type="button" data-act="quiz-exit"><i class="ph ph-x"></i>Exit</button>
        <span class="mono">${z.idx + 1} / ${z.ids.length}</span>
        ${left !== null ? `<span class="chip mono" id="quizClock">${fmtClock(left)}</span>` : `<span class="chip">${z.mode === 'mock' ? 'Mock' : 'Practice'}</span>`}
      </div>
      <article class="card question">
        <div class="item__meta"><span class="chip">${esc(domainOf(q.domain).name)}</span>${item ? '' : `<span class="chip">${esc(q.syllabusItem || '')}</span>`}${multi ? `<span class="chip chip--accent">Choose ${q.answer.length}</span>` : ''}</div>
        <p class="question__text">${esc(q.question)}</p>
        ${codeBlock(q.code)}
        <div class="options">${opts}</div>
        ${checked ? `<div class="feedback feedback--${ok ? 'ok' : 'bad'}"><strong>${ok ? 'Correct' : `Not quite. Answer: ${q.answer.join(', ')}`}</strong>${q.explanation ? `<p>${esc(q.explanation)}</p>` : ''}${q.source ? `<a href="${esc(q.source)}" target="_blank" rel="noopener">Source</a>` : ''}</div>` : ''}
        <div class="question__foot">
          ${z.mode === 'mock' && z.idx > 0 ? '<button class="btn" type="button" data-act="quiz-prev"><i class="ph ph-arrow-left"></i>Back</button>' : '<span></span>'}
          ${z.mode === 'practice' && !checked
            ? `<button class="btn btn--primary" type="button" data-act="quiz-check"${picks.length ? '' : ' disabled'}>Check</button>`
            : `<button class="btn btn--primary" type="button" data-act="${last ? 'quiz-finish' : 'quiz-next'}">${last ? (z.mode === 'mock' ? 'Submit exam' : 'Finish') : 'Next'}<i class="ph ph-arrow-right"></i></button>`}
        </div>
      </article>`;
  }

  function renderQuizResult(z, item) {
    const rows = z.ids.map((id) => { const q = qById(id); return { q, ok: sameSet(z.picks[id] || [], q.answer) }; });
    const right = rows.filter((r) => r.ok).length;
    const pctScore = Math.round((right / rows.length) * 100);
    const pass = state.meta.exam.passingScore;
    const byDomain = studyDomains().map((d) => {
      const r = rows.filter((x) => x.q.domain === d.id);
      return r.length ? `<div><dt>${esc(d.name)}</dt><dd>${r.filter((x) => x.ok).length}/${r.length}</dd></div>` : '';
    }).join('');
    const wrong = rows.filter((r) => !r.ok);
    return `${topbar()}${item ? backHead(item.name, '') : '<header class="view-head"><h1>Quiz results</h1></header>'}
      <section class="card result">
        <div class="result__score"><span class="mono">${pctScore}%</span><span>${right} of ${rows.length} correct${z.mode === 'mock' ? `. The exam pass mark is ${pass}%.` : '.'}</span></div>
        <dl class="metrics">${byDomain}</dl>
        <div class="panel__row"><button class="btn btn--primary" type="button" data-act="quiz-again"><i class="ph ph-arrow-clockwise"></i>Go again</button>${wrong.length ? '<button class="btn" type="button" data-act="quiz-start" data-id="wrong" data-val="practice"><i class="ph ph-arrow-counter-clockwise"></i>Redo wrong ones</button>' : ''}<button class="btn" type="button" data-act="quiz-exit">Done</button></div>
      </section>
      ${wrong.length && z.mode === 'mock' ? `<h2 class="section-title">Review your misses</h2>${wrong.map((r) => `<article class="card question"><p class="question__text">${esc(r.q.question)}</p>${codeBlock(r.q.code)}<p><strong>Answer: ${r.q.answer.join(', ')}</strong> (you picked ${(z.picks[r.q.id] || []).join(', ') || 'nothing'})</p>${r.q.explanation ? `<p class="panel__hint">${esc(r.q.explanation)}</p>` : ''}</article>`).join('')}` : ''}`;
  }
  const codeBlock = (code) => (code ? `<pre class="code"><code>${esc(code)}</code></pre>` : '');
  function fmtClock(ms) {
    const s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
  }

  /* =========================================================
     FLASHCARDS (SM-2, ported from js/quizzlet.js; separate from the quiz)
     ========================================================= */
  function sm2Update(s0, quality) {
    const s = Object.assign({}, s0);
    if (quality < 3) {
      s.repetitions = 0;
      s.interval = 1;
      s.lapses = (s.lapses || 0) + 1;
    } else {
      s.repetitions += 1;
      if (s.repetitions === 1) s.interval = 1;
      else if (s.repetitions === 2) s.interval = 6;
      else s.interval = Math.round(s.interval * s.easeFactor);
      s.easeFactor = Math.max(1.3, s.easeFactor + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
    }
    s.dueDate = addDaysIso(todayIso(), s.interval);
    return s;
  }
  const srsOf = (id) => state.progress.srs[id] || { interval: 0, repetitions: 0, easeFactor: 2.5, dueDate: todayIso(), lapses: 0 };
  const isNew = (id) => !state.progress.srs[id];

  // Viewed = shown on screen at least once. Answered questions and graded cards
  // count as viewed too, so progress from before this was tracked still shows.
  function markSeen(kind, item) {
    const box = state.progress.seen[kind];
    if (!item || box[item.id] || String(item.id).indexOf('missed:') === 0) return;
    box[item.id] = Date.now();
    saveProgress();
    ledger('Views', { kind: kind === 'q' ? 'quiz' : 'card', item_id: item.id, topic: item.syllabusItem || '' });
  }
  const qSeen = (id) => !!(state.progress.seen.q[id] || state.progress.quizStats[id]);
  const cSeen = (id) => !!(state.progress.seen.c[id] || state.progress.srs[id]);
  const qAnswered = (id) => { const x = state.progress.quizStats[id]; return !!(x && x.right + x.wrong > 0); };
  function quizCounts(qs) {
    const st = state.progress.quizStats;
    return { total: qs.length, seen: qs.filter((q) => qSeen(q.id)).length, answered: qs.filter((q) => qAnswered(q.id)).length,
      right: qs.filter((q) => (st[q.id] || {}).last === true).length, left: qs.filter((q) => !qAnswered(q.id)).length };
  }
  function cardCounts(cards) {
    const today = todayIso();
    return { total: cards.length, seen: cards.filter((c) => cSeen(c.id)).length, learned: cards.filter((c) => !isNew(c.id)).length,
      due: cards.filter((c) => !isNew(c.id) && srsOf(c.id).dueDate <= today).length, left: cards.filter((c) => isNew(c.id)).length };
  }
  const quizLine = (k) => `${k.seen}/${k.total} viewed, ${k.answered} answered, ${k.right} right`;
  const cardLine = (k) => `${k.seen}/${k.total} viewed, ${k.learned} learned, ${k.due} due`;
  // Syllabus row buttons: start straight at the next question or card not done yet
  function startQuizNext(id) {
    const pool = quizPool(id);
    const left = pool.filter((q) => !qAnswered(q.id));
    const order = left.length ? left : pool.filter((q) => (state.progress.quizStats[q.id] || {}).last === false).concat(interleave(pool.filter((q) => (state.progress.quizStats[q.id] || {}).last !== false)));
    if (!order.length) return false;
    state.quiz = { scope: id, mode: 'practice', ids: order.map((q) => q.id), idx: 0, picks: {}, checked: {}, endAt: null, finished: false };
    return true;
  }
  function startCardsNext(id) {
    const cards = deckFor(id);
    const today = todayIso();
    const fresh = cards.filter((c) => isNew(c.id));
    const due = cards.filter((c) => !isNew(c.id) && srsOf(c.id).dueDate <= today);
    const queue = fresh.length ? fresh : due.length ? due : shuffle(cards.slice());
    if (!queue.length) return false;
    state.cards = { scope: id, queue, idx: 0, flipped: false, graded: 0, again: 0 };
    return true;
  }

  function missedDeck() {
    return Object.entries(state.progress.missed).map(([key, c]) => ({ id: `missed:${key}`, front: c.front, back: c.back, syllabusItem: c.source, missed: true }));
  }
  function deckFor(scope) {
    if (scope === 'missed') return missedDeck();
    if (scope === 'all') return state.flashcards;
    if (scope.indexOf('day:') === 0) { const names = dayItemNames(scope.slice(4)); return state.flashcards.filter((c) => names.includes(c.syllabusItem)); }
    const item = itemById(scope);
    return item ? state.flashcards.filter((c) => c.syllabusItem === item.name) : [];
  }
  function deckStats(cards) {
    const today = todayIso();
    return { due: cards.filter((c) => !isNew(c.id) && srsOf(c.id).dueDate <= today).length, fresh: cards.filter((c) => isNew(c.id)).length, total: cards.length };
  }
  function startCards(scope, cram) {
    const cards = deckFor(scope);
    const today = todayIso();
    const picked = cram
      ? cards
      : cards.filter((c) => !isNew(c.id) && srsOf(c.id).dueDate <= today).concat(shuffle(cards.filter((c) => isNew(c.id))).slice(0, state.progress.newPerDay));
    // Mixed decks alternate modules; a single-module deck is just shuffled
    const queue = interleave(picked);
    state.cards = { scope, queue, idx: 0, flipped: false, graded: 0, again: 0 };
  }
  function gradeCard(quality) {
    const s = state.cards;
    const card = s.queue[s.idx];
    const next = state.progress.srs[card.id] = sm2Update(srsOf(card.id), quality);
    saveProgress();
    ledger('CardReviews', { card_id: card.id, topic: card.syllabusItem || '', grade: quality, interval: next.interval, next_due: next.dueDate });
    s.graded++;
    if (quality === 0) { s.again++; s.queue.push(card); }
    s.idx++;
    s.flipped = false;
  }

  function renderCards() {
    const scope = state.route.arg || null;
    const item = scope && !['all', 'missed'].includes(scope) ? itemById(scope) : null;
    const s = state.cards;
    if (s && s.scope === (scope || 'all')) return renderCardSession(s, item);

    if (scope) {
      const cards = deckFor(scope);
      const st = deckStats(cards);
      const set = setOf(scope);
      const title = item ? item.name : scope === 'missed' ? 'Missed from notes' : set ? setLabel(set) : 'All flashcards';
      const nextDueIso = cards.filter((c) => !isNew(c.id)).map((c) => srsOf(c.id).dueDate).sort()[0];
      return `${topbar()}${banner()}${backHead(title, item ? `Flashcards for this ${unitOf(item)}. One fact per card.` : '')}
        <div class="card empty">
          <div class="empty__icon"><i class="ph ph-cards"></i></div>
          <h2>${st.total ? `${st.due} due, ${st.fresh} new` : 'No flashcards here yet'}</h2>
          ${st.total && scope !== 'missed' ? `<p class="mono">${cardLine(cardCounts(cards))}</p>` : ''}
          <p>${st.total
            ? (st.due + st.fresh ? `Recall the answer before you flip. Then grade yourself honestly: cards you miss come back sooner.` : `All caught up. Next card is due ${nextDueIso ? shortDate(nextDueIso) : 'later'}.`)
            : scope === 'missed' ? 'Points you mark Missed or Partly in recall mode collect here.' : `Paste your flashcards for this ${T.word} into the ${T.ingest} agent and they appear here.`}</p>
          ${st.total ? `<div class="panel__row">${st.due + st.fresh ? `<button class="btn btn--primary" type="button" data-act="cards-start" data-id="${esc(scope)}"><i class="ph ph-play"></i>Start review</button>` : ''}<button class="btn" type="button" data-act="cards-cram" data-id="${esc(scope)}"><i class="ph ph-shuffle"></i>Go through all ${st.total}</button></div>` : ''}
        </div>`;
    }

    const decks = state.syllabus.map((i) => ({ i, cards: deckFor(i.id) })).filter((x) => x.cards.length);
    const all = deckStats(state.flashcards);
    const missed = missedDeck();
    return `${topbar()}${banner()}
      <header class="view-head"><h1>Flashcards</h1><p>One deck per ${T.word}, scheduled with spaced repetition. Review what's due every day, even for 10 minutes.</p>${all.total ? `<p class="mono view-head__stat">All cards: ${cardLine(cardCounts(state.flashcards))}</p>` : ''}</header>
      <section class="quiz-modes">
        <button class="card mode" type="button" data-act="cards-start" data-id="all"${all.due + all.fresh ? '' : ' disabled'}><i class="ph ph-shuffle"></i><strong>Review all due</strong><span>${all.total ? `${all.due} due and ${all.fresh} new, interleaved so no two cards in a row come from the same ${T.word}.` : 'No cards yet.'}</span></button>
        <a class="card mode" href="#cards/missed"><i class="ph ph-crosshair"></i><strong>Missed from notes</strong><span>${missed.length ? `${missed.length} ${missed.length === 1 ? 'point' : 'points'} you missed or only partly recalled.` : 'Points you mark Missed or Partly in recall mode land here.'}</span></a>
      </section>
      <div class="new-cap"><label for="newPerDay">New cards per session</label><input type="number" id="newPerDay" min="1" max="100" value="${state.progress.newPerDay}"></div>
      ${decks.length ? `<h2 class="section-title">By ${T.word}</h2><div class="decks">${decks.map((x) => { const st = deckStats(x.cards); return `<a class="card deck" href="#cards/${x.i.id}"><span class="deck__name">${esc(x.i.name)}</span><span class="mono">${st.due} due · ${st.fresh} new</span><span class="mono deck__sub">${cardLine(cardCounts(x.cards))}</span></a>`; }).join('')}</div>`
        : `<div class="card empty"><div class="empty__icon"><i class="ph ph-cards"></i></div><h2>No decks yet</h2><p>As you finish each ${T.unit}, paste its flashcards into the ${T.ingest} agent. Each ${T.word} gets its own deck.</p></div>`}`;
  }

  function renderCardSession(s, item) {
    const card = s.queue[s.idx];
    if (!card) {
      return `${topbar()}${item ? backHead(item.name, '') : '<header class="view-head"><h1>Session done</h1></header>'}
        <div class="card empty"><div class="empty__icon"><i class="ph ph-check-circle"></i></div><h2>${s.graded} cards reviewed</h2>
        <p>${s.again ? `${s.again} needed another pass.` : 'No misses this round.'} Come back tomorrow for the next due cards.</p>
        <div class="panel__row"><button class="btn btn--primary" type="button" data-act="cards-exit">Done</button></div></div>`;
    }
    const remaining = s.queue.length - s.idx;
    markSeen('c', card);
    return `${topbar()}
      <div class="quiz-top"><button class="btn btn--sm" type="button" data-act="cards-exit"><i class="ph ph-x"></i>Exit</button><span class="mono">${remaining} left</span></div>
      <p class="flash__topic"><span class="chip">${esc(card.syllabusItem || '')}</span></p>
      <button type="button" class="flash${s.flipped ? ' is-flipped' : ''}" data-act="cards-flip" aria-label="${s.flipped ? 'Show question' : 'Show answer'}">
        <span class="flash__face flash__front"><small>Question</small><span>${esc(card.front)}</span><em>Recall it, then tap to flip</em></span>
        <span class="flash__face flash__back"><small>Answer</small><span>${esc(card.back)}</span>${card.mnemonic ? `<em><i class="ph ph-lightbulb"></i> ${esc(card.mnemonic)}</em>` : ''}</span>
      </button>
      <div class="grades" role="group" aria-label="How well did you recall it">
        <button type="button" class="grade grade--red" data-act="cards-grade" data-val="0">Again<small>1</small></button>
        <button type="button" class="grade grade--amber" data-act="cards-grade" data-val="3">Hard<small>2</small></button>
        <button type="button" class="grade grade--green" data-act="cards-grade" data-val="4">Good<small>3</small></button>
        <button type="button" class="grade grade--accent" data-act="cards-grade" data-val="5">Easy<small>4</small></button>
      </div>
      <p class="panel__hint flash__hint">Tap the card or press Space to flip it. Keys 1 to 4 grade it.</p>`;
  }
  // Flip in place: a re-render would replace the card and skip the animation
  function flipCard() {
    const s = state.cards;
    const el = $('.flash');
    s.flipped = !s.flipped;
    el.classList.toggle('is-flipped', s.flipped);
    el.setAttribute('aria-label', s.flipped ? 'Show question' : 'Show answer');
  }

  /* =========================================================
     FOCUS TIMER (clock-based, survives reloads)
     ========================================================= */
  /* Sound: brown noise and a chime, made with Web Audio so there are no audio files to load.
     Browsers only allow audio after a tap, so the context is created on Start. */
  const audio = { ctx: null, src: null, gain: null, iso: null };
  /* Isochronic tones: a soft sine that pulses on and off at a set rate, like the
     generator on mynoise.net. Off, then alpha (calm focus), beta (alert), gamma. */
  const ISO_PRESETS = [null, { name: 'Alpha', hz: 10, carrier: 200 }, { name: 'Beta', hz: 15, carrier: 220 }, { name: 'Gamma', hz: 40, carrier: 250 }];
  const MYNOISE_ISO = 'https://mynoise.net/NoiseMachines/isochronicBrainwaveGenerator.php';
  function audioCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audio.ctx) audio.ctx = new AC();
    if (audio.ctx.state === 'suspended') audio.ctx.resume();
    return audio.ctx;
  }
  function noiseStart() {
    const ctx = audioCtx();
    if (!ctx || audio.src) return;
    // Brown noise: integrated white noise, low-passed. Steady and low, like rain on a roof.
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 900;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.22, ctx.currentTime, 0.8);
    src.connect(lp); lp.connect(gain); gain.connect(ctx.destination);
    src.start();
    audio.src = src; audio.gain = gain;
  }
  function noiseStop() {
    if (!audio.src) return;
    const { ctx, src, gain } = audio;
    gain.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
    src.stop(ctx.currentTime + 1.5);
    audio.src = null;
  }
  function isoStart(preset) {
    const ctx = audioCtx();
    if (!ctx || !preset) return;
    if (audio.iso && audio.iso.preset === preset) return;
    isoStop();
    // Carrier tone, gated by a square wave at the pulse rate. The gate is low-passed so each pulse has soft edges and doesn't click.
    const tone = ctx.createOscillator();
    tone.type = 'sine'; tone.frequency.value = preset.carrier;
    const pulse = ctx.createGain();
    pulse.gain.value = 0.5;
    const lfo = ctx.createOscillator();
    lfo.type = 'square'; lfo.frequency.value = preset.hz;
    const depth = ctx.createGain();
    depth.gain.value = 0.5;
    const soften = ctx.createBiquadFilter();
    soften.type = 'lowpass'; soften.frequency.value = preset.hz * 6;
    lfo.connect(depth); depth.connect(soften); soften.connect(pulse.gain);
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.06, ctx.currentTime, 0.8);
    tone.connect(pulse); pulse.connect(gain); gain.connect(ctx.destination);
    tone.start(); lfo.start();
    audio.iso = { preset, tone, lfo, gain };
  }
  function isoStop() {
    if (!audio.iso) return;
    const { tone, lfo, gain } = audio.iso, ctx = audio.ctx;
    gain.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
    tone.stop(ctx.currentTime + 1.5); lfo.stop(ctx.currentTime + 1.5);
    audio.iso = null;
  }
  function syncNoise() {
    const t = state.progress.timer;
    const working = t && t.phase === 'work' && t.pausedLeft === null;
    if (state.progress.ambient && working) noiseStart(); else noiseStop();
    const preset = ISO_PRESETS[state.progress.iso || 0];
    if (preset && working) isoStart(preset); else isoStop();
  }
  function chime() {
    const ctx = audio.ctx;
    if (!ctx) return;
    [0, 0.18].forEach((delay, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = i ? 784 : 659;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + delay);
      g.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + delay + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delay + 0.9);
      o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + delay); o.stop(ctx.currentTime + delay + 1);
    });
  }
  // Sidebar button doubles as a live clock while a session runs
  function updateFocusToggle() {
    const label = $('#focusToggle span');
    if (!label) return;
    const t = state.progress.timer;
    if (!t || t.phase === 'done') { label.textContent = t ? 'Session done' : 'Focus timer'; return; }
    const left = t.pausedLeft != null ? t.pausedLeft : Math.max(0, t.endAt - Date.now());
    label.textContent = `${t.phase === 'work' ? 'Focus' : 'Break'} ${fmtClock(left)}${t.pausedLeft != null ? ', paused' : ''}`;
  }

  function startFocus(itemId, workMin, breakMin) {
    workMin = Math.min(120, Math.max(1, workMin || 25));
    breakMin = Math.min(60, Math.max(1, breakMin || (workMin >= 50 ? 10 : 5)));
    audioCtx();
    state.progress.timer = { itemId: itemId || null, workMin, breakMin, phase: 'work', endAt: Date.now() + workMin * 60000, pausedLeft: null, startedAt: Date.now(), min: false };
    saveProgress();
    renderTimer();
  }
  function logFocus(itemId, min) {
    if (min < 1) return;
    ledger('Sessions', { topic: itemId ? topicName(itemId) : '', minutes: min });
    const p = state.progress;
    if (itemId) p.focus[itemId] = (p.focus[itemId] || 0) + min;
    p.focusLog.push({ date: todayIso(), itemId, min });
    if (p.focusLog.length > 500) p.focusLog = p.focusLog.slice(-500);
  }
  function stopFocus() {
    const t = state.progress.timer;
    if (t && t.phase === 'work') {
      const left = t.pausedLeft != null ? t.pausedLeft : Math.max(0, t.endAt - Date.now());
      logFocus(t.itemId, Math.floor((t.workMin * 60000 - left) / 60000));
    }
    state.progress.timer = null;
    saveProgress();
    renderTimer();
    render(true);
  }
  function tickTimer() {
    const t = state.progress.timer;
    if (!t || t.pausedLeft !== null || t.phase === 'done') return;
    if (Date.now() >= t.endAt) {
      if (t.phase === 'work') {
        logFocus(t.itemId, t.workMin);
        t.phase = 'break';
        t.endAt = Date.now() + t.breakMin * 60000;
        t.min = false;
      } else {
        t.phase = 'done';
      }
      chime();
      saveProgress();
      renderTimer();
      return;
    }
    updateFocusToggle();
    const clock = $('#focusClock');
    if (clock) clock.textContent = fmtClock(t.endAt - Date.now());
    const qc = $('#quizClock');
    if (qc && state.quiz && state.quiz.endAt) qc.textContent = fmtClock(Math.max(0, state.quiz.endAt - Date.now()));
  }
  function renderTimer() {
    let host = $('#focus');
    if (!host) { host = document.createElement('div'); host.id = 'focus'; document.body.appendChild(host); }
    const t = state.progress.timer;
    syncNoise();
    updateFocusToggle();
    if (!t) { host.innerHTML = ''; host.className = ''; return; }
    const item = t.itemId ? itemById(t.itemId) : null;
    const left = t.pausedLeft != null ? t.pausedLeft : Math.max(0, t.endAt - Date.now());
    const label = t.phase === 'work' ? 'Focus' : t.phase === 'break' ? 'Break' : 'Session done';
    if (t.min) {
      host.className = 'focus-pill';
      host.innerHTML = `<button type="button" class="focus-pill__btn" data-act="focus-max"><i class="ph ph-clock"></i><span>${label}</span><span class="mono" id="focusClock">${t.phase === 'done' ? '' : fmtClock(left)}</span></button>`;
      return;
    }
    host.className = 'focus-overlay';
    host.innerHTML = `<div class="focus-box" role="dialog" aria-label="Focus timer">
      <span class="chip ${t.phase === 'work' ? 'chip--accent' : 'chip--green'}">${label}</span>
      <h2>${esc(item ? item.name : 'Study session')}</h2>
      ${t.phase === 'done'
        ? `<p class="focus-note">Nice work. ${t.workMin} minutes logged${item ? ` on this ${T.word}` : ''}.</p>
           <div class="panel__row"><button class="btn btn--primary" type="button" data-act="focus-start" data-id="${t.itemId || ''}" data-val="${t.workMin}" data-brk="${t.breakMin}"><i class="ph ph-play"></i>Another ${t.workMin} min</button><button class="btn" type="button" data-act="focus-stop">Close</button></div>`
        : `<span class="focus-clock mono" id="focusClock">${fmtClock(left)}</span>
           <p class="focus-note">${t.phase === 'work' ? 'Phone on Do Not Disturb and out of reach. One tab, one topic.' : 'Stand up, drink water, look away from the screen.'}</p>
           <div class="panel__row">
             <button class="btn" type="button" data-act="focus-pause"><i class="ph ${t.pausedLeft !== null ? 'ph-play' : 'ph-pause'}"></i>${t.pausedLeft !== null ? 'Resume' : 'Pause'}</button>
             ${noiseBtn()}${isoBtn()}
             <button class="btn" type="button" data-act="focus-min"><i class="ph ph-arrows-in"></i>Minimize</button>
             <button class="btn" type="button" data-act="focus-stop"><i class="ph ph-stop"></i>Stop</button>
           </div>`}
    </div>`;
  }
  function openFocusPicker() {
    let host = $('#focus');
    if (!host) { host = document.createElement('div'); host.id = 'focus'; document.body.appendChild(host); }
    if (state.progress.timer) { state.progress.timer.min = false; saveProgress(); renderTimer(); return; }
    const pre = state.progress.timerPreset || { work: 25, brk: 5 };
    host.className = 'focus-overlay';
    host.innerHTML = `<div class="focus-box" role="dialog" aria-label="Start a focus session">
      <h2>Start a focus session</h2>
      <p class="focus-note">To log time on a specific ${T.word}, start the timer from that ${T.word}'s panel on the Syllabus page.</p>
      <div class="panel__row">
        <button class="btn btn--primary" type="button" data-act="focus-start" data-id="" data-val="25" data-brk="5"><i class="ph ph-timer"></i>25 + 5 break</button>
        <button class="btn btn--primary" type="button" data-act="focus-start" data-id="" data-val="50" data-brk="10"><i class="ph ph-timer"></i>50 + 10 break</button>
      </div>
      <div class="focus-custom">
        <div class="date-field"><label for="focusWork">Focus minutes</label><input type="number" id="focusWork" min="1" max="120" value="${pre.work}"></div>
        <div class="date-field"><label for="focusBreak">Break minutes</label><input type="number" id="focusBreak" min="1" max="60" value="${pre.brk}"></div>
        <button class="btn" type="button" data-act="focus-custom"><i class="ph ph-play"></i>Start custom</button>
      </div>
      <div class="panel__row">${noiseBtn()}${isoBtn()}<button class="btn" type="button" data-act="focus-cancel">Cancel</button></div>
      <p class="focus-sound-note">Tones cycle Off, Alpha 10 Hz, Beta 15 Hz, Gamma 40 Hz. Use headphones at low volume. For more control, open the <a href="${MYNOISE_ISO}" target="_blank" rel="noopener">myNoise isochronic generator</a>.</p></div>`;
  }
  function isoBtn() {
    const pr = ISO_PRESETS[state.progress.iso || 0];
    return `<button class="btn${pr ? ' btn--on' : ''}" type="button" data-act="focus-iso" aria-label="Isochronic tones: ${pr ? `${pr.name} ${pr.hz} hertz` : 'off'}. Tap for the next setting."><i class="ph ph-wave-sine"></i>Tones ${pr ? `${pr.name} ${pr.hz} Hz` : 'off'}</button>`;
  }
  function noiseBtn() {
    const on = state.progress.ambient;
    return `<button class="btn${on ? ' btn--on' : ''}" type="button" data-act="focus-noise" aria-pressed="${on}"><i class="ph ${on ? 'ph-speaker-high' : 'ph-speaker-slash'}"></i>Brown noise ${on ? 'on' : 'off'}</button>`;
  }

  /* =========================================================
     ROUTER AND EVENTS
     ========================================================= */
  function parseRoute() {
    const [v, arg] = location.hash.replace('#', '').split('/');
    state.route = { view: VIEWS.includes(v) ? v : 'home', arg: arg || null };
    return state.route.view;
  }
  function render(keepScroll) {
    const v = state.route.view;
    const main = $('#main');
    const y = window.scrollY;
    // ApexLearn (merged from sfquiz.html) is static markup driven by js/quizzlet.js, so it is shown, not rendered
    const apex = v === 'apex';
    main.hidden = apex;
    $('#apexHost').hidden = !apex;
    document.querySelectorAll('#navLinks a').forEach((a) => { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (apex) { if (!keepScroll) window.scrollTo(0, 0); updateThemeLabel(); return; }
    main.classList.toggle('is-entering', !keepScroll);
    main.innerHTML = { home: renderHome, map: renderMap, materials: renderMaterials, notes: renderNotes, quiz: renderQuiz, cards: renderCards }[v]();
    if (v === 'home') mountCatalog();
    if (v === 'map') mountAnatomy();
    document.querySelectorAll('#navLinks a').forEach((a) => { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    window.scrollTo(0, keepScroll ? y : 0);
    updateThemeLabel();
  }

  // Syllabus type case on the Map page (js/syllabus-anatomy.js, built by tools/anatomy):
  // every section a row, every topic a compartment, a block as tall as how far it has got.
  // The script loads the first time the Map page opens.
  function anatomyModel() {
    const p = state.progress;
    const touched = (name) => state.questions.some((q) => q.syllabusItem === name && p.quizStats && p.quizStats[q.id])
      || state.flashcards.some((c) => c.syllabusItem === name && p.srs && p.srs[c.id]);
    const sections = studyDomains().map((d) => ({
      name: d.name, weight: d.weight,
      topics: state.syllabus.filter((i) => i.domain === d.id).map((it) => {
        const last = lastReview(it.id);
        const status = p.done[it.id] ? 'done' : last ? 'rated' : touched(it.name) ? 'started' : 'none';
        const qs = state.questions.filter((q) => q.syllabusItem === it.name);
        const cs = state.flashcards.filter((c) => c.syllabusItem === it.name);
        return { id: it.id, name: it.name, status, rating: last ? last.rating : 0,
          quiz: quizCounts(qs), cards: cardCounts(cs) };
      }),
    })).filter((s) => s.topics.length);
    return { sections };
  }
  let anatomyLoading = null;
  function mountAnatomy() {
    const host = document.getElementById('syllabusAnatomy');
    if (!host) return;
    const draw = () => {
      if (!window.SyllabusAnatomy || !document.body.contains(host)) return;
      const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      window.SyllabusAnatomy.mount(host, anatomyModel(), { theme: dark ? 'dark' : 'light', onOpen: (id) => { location.hash = '#notes/' + id; } });
    };
    if (window.SyllabusAnatomy) return draw();
    if (!anatomyLoading) {
      anatomyLoading = new Promise((ok) => { const s = document.createElement('script'); s.src = 'js/syllabus-anatomy.js?v=20261210'; s.onload = ok; document.head.appendChild(s); });
    }
    anatomyLoading.then(draw);
  }

  // Sidebar brand shows the current exam, with a switch to the other one
  function renderTrackSwitch() {
    document.title = `${T.name} Study | Rishav Bhattarai`;
    const brand = $('.nav__brand');
    if (brand) brand.innerHTML = `<span class="nav__mark" aria-hidden="true"><i class="ph ${T.icon}"></i></span><span class="nav__title">${esc(T.name)}<small>${esc(T.role)}</small></span>`;
    const sw = $('#trackSwitch');
    if (sw) sw.innerHTML = [TRACKS.mule, TRACKS.da].map((t) => `<a href="?track=${t.id}#home" class="track-switch__opt"${t.id === T.id ? ' aria-current="true"' : ''}><i class="ph ${t.icon}"></i>${esc(t.short)}</a>`).join('');
  }

  function cycleTheme() {
    const order = [null, 'light', 'dark'];
    const next = order[(order.indexOf(state.progress.theme) + 1) % order.length];
    state.progress.theme = next;
    try { localStorage.setItem('studyTheme', next || 'auto'); } catch (e) { /* ignore */ }
    if (next) document.documentElement.dataset.theme = next; else delete document.documentElement.dataset.theme;
    saveProgress();
    updateThemeLabel();
  }
  function updateThemeLabel() {
    const t = state.progress && state.progress.theme;
    const label = $('#themeLabel');
    if (label) label.textContent = t === 'light' ? 'Light theme' : t === 'dark' ? 'Dark theme' : 'Auto theme';
  }

  function onClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const { act, id, val } = el.dataset;
    const p = state.progress;
    switch (act) {
      case 'done': {
        toggle('done', id);
        const m = /^set:(\d+):([^:]+):([^:]+):(\d+)$/.exec(id);
        if (m) ledger('TaskTicks', { round: +m[1], set_id: m[2], step: m[3], task_i: +m[4], done: !!p.done[id] });
        return render(true);
      }
      case 'reread': bumpReread(id); return render(true);
      case 'noteread': toggle('notesRead', id); return render(true);
      case 'chapter': state.noteDomain = id; return render(true);
      case 'set-next': { const ss = setState(); const from = (state.plan.sets[ss.cur] || {}).id || 'test'; ss.cur = Math.min(ss.cur + 1, state.plan.sets.length); saveProgress();
        ledger('SetMoves', { from_set: from, to_set: (state.plan.sets[ss.cur] || {}).id || 'test' }); render(true); window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); return; }
      case 'set-open': { const ss = setState(); const to = Math.max(0, Math.min(Number(val), state.plan.sets.length - 1)); if (!Number.isFinite(to) || to === ss.cur) return;
        const from = (state.plan.sets[ss.cur] || {}).id || 'test'; ss.cur = to; saveProgress();
        ledger('SetMoves', { from_set: from, to_set: state.plan.sets[to].id }); render(true); window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); return; }
      case 'set-loop': {
        const inp = document.getElementById('setScore');
        const v = inp ? parseInt(inp.value, 10) : NaN;
        if (!(v >= 0 && v <= 100)) { if (inp) inp.focus(); return; }
        const ss = setState(); ss.scores = (ss.scores || []).concat({ round: ss.round, score: v, date: todayIso() });
        ledger('PracticeTests', { score: v, passed: v >= ((state.plan.practiceTest || {}).passScore || 80) });
        ss.round++; ss.cur = 0;
        saveProgress(); render(true); window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); return;
      }
      case 'theme': return cycleTheme();
      case 'copy': {
        const src = document.getElementById(id);
        if (!src) return;
        const done = () => { el.innerHTML = '<i class="ph ph-check"></i>Copied'; setTimeout(() => { el.innerHTML = '<i class="ph ph-copy"></i>Copy prompt'; }, 1600); };
        const fallback = () => { const r = document.createRange(); r.selectNodeContents(src); const s = getSelection(); s.removeAllRanges(); s.addRange(r); try { document.execCommand('copy'); done(); } catch (_) { /* text stays selected */ } };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(src.textContent).then(done, fallback); else fallback();
        return;
      }
      case 'jump': return jumpTo(id);
      case 'expand': state.expanded = state.expanded === id ? null : id; return render(true);
      case 'open-row': {
        state.expanded = id;
        render(true);
        const row = document.getElementById(`row-${id}`);
        if (row) row.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
        return;
      }
      case 'rate': rate(id, Number(val)); return render(true);
      case 'explain-status': {
        const ex = p.explain[id] || (p.explain[id] = { text: '', status: null });
        ex.status = ex.status === val ? null : val;
        ex.updated = todayIso();
        saveProgress();
        // Set Feynman prompts are saved as "feynman-<set id>": log them against the set, not a topic
        const fey = /^feynman-(.+)$/.exec(id);
        ledger('Explains', Object.assign({ topic: fey ? '' : topicName(id), status: ex.status || 'cleared', length: (ex.text || '').length }, fey ? { set_id: fey[1] } : {}));
        return render(true);
      }
      case 'recall-toggle': p.recallMode = !p.recallMode; state.revealed.clear(); saveProgress(); return render(true);
      case 'reveal': state.revealed.add(id); state.lastRevealed = id; return render(true);
      case 'recall-mark':
        p.recall[id] = val;
        // Missed and partly recalled points both go to the "Missed from notes" deck
        if (val === 'got') delete p.missed[id];
        else p.missed[id] = { front: el.dataset.front, back: el.dataset.back, source: el.dataset.source };
        saveProgress();
        ledger('Recall', { point_key: id, topic: el.dataset.source || '', result: val });
        return render(true);
      case 'map-reveal': state.revealed.add(id); return render(true);
      case 'map-recall': p.mapRecall = !p.mapRecall; saveProgress(); return render(true);
      case 'map-hide': [...state.revealed].filter((k) => k.startsWith('map:')).forEach((k) => state.revealed.delete(k)); return render(true);
      case 'quiz-start': startQuiz(id, val); state.route.arg === id || (id === 'all' && !state.route.arg) ? render(false) : (location.hash = `#quiz/${id}`); return;
      case 'quiz-pick': {
        const z = state.quiz; const q = qById(z.ids[z.idx]);
        const cur = z.picks[q.id] || [];
        z.picks[q.id] = q.answer.length > 1 ? (cur.includes(val) ? cur.filter((x) => x !== val) : cur.concat(val)) : [val];
        return render(true);
      }
      case 'quiz-check': { const z = state.quiz; const q = qById(z.ids[z.idx]); z.checked[q.id] = true; recordAnswer(q, z.picks[q.id] || []); return render(true); }
      case 'quiz-next': state.quiz.idx++; return render(false);
      case 'quiz-prev': state.quiz.idx--; return render(false);
      case 'quiz-finish': {
        const z = state.quiz;
        if (z.mode === 'mock') z.ids.forEach((qid) => recordAnswer(qById(qid), z.picks[qid] || []));
        z.finished = true;
        return render(false);
      }
      case 'quiz-again': { const z = state.quiz; startQuiz(z.scope, z.mode); return render(false); }
      case 'quiz-exit': state.quiz = null; return render(false);
      case 'quiz-next-left': if (e) e.preventDefault(); if (!startQuizNext(id)) { location.hash = `#quiz/${id}`; return; } state.route.view === 'quiz' && state.route.arg === id ? render(false) : (location.hash = `#quiz/${id}`); return;
      case 'cards-next-left': if (e) e.preventDefault(); if (!startCardsNext(id)) { location.hash = `#cards/${id}`; return; } state.route.view === 'cards' && state.route.arg === id ? render(false) : (location.hash = `#cards/${id}`); return;
      case 'cards-start': startCards(id, false); (state.route.arg || 'all') === id ? render(false) : (location.hash = `#cards/${id}`); return;
      case 'cards-cram': startCards(id, true); return render(false);
      case 'cards-flip': return flipCard();
      case 'cards-grade': gradeCard(Number(val)); return render(true);
      case 'cards-exit': state.cards = null; return render(false);
      case 'focus-open': return openFocusPicker();
      case 'focus-cancel': return renderTimer();
      case 'focus-start': startFocus(id || null, Number(val), Number(el.dataset.brk) || null); return;
      case 'focus-custom': {
        const work = parseInt(($('#focusWork') || {}).value, 10) || 25;
        const brk = parseInt(($('#focusBreak') || {}).value, 10) || 5;
        p.timerPreset = { work, brk };
        startFocus(null, work, brk);
        return;
      }
      case 'focus-noise': {
        p.ambient = !p.ambient;
        saveProgress();
        audioCtx();
        // Swap only the button, so typed custom lengths in the picker survive
        el.outerHTML = noiseBtn();
        return syncNoise();
      }
      case 'focus-iso': {
        p.iso = ((p.iso || 0) + 1) % ISO_PRESETS.length;
        saveProgress();
        audioCtx();
        el.outerHTML = isoBtn();
        return syncNoise();
      }
      case 'focus-pause': {
        const t = p.timer;
        if (t.pausedLeft !== null) { t.endAt = Date.now() + t.pausedLeft; t.pausedLeft = null; } else t.pausedLeft = Math.max(0, t.endAt - Date.now());
        saveProgress();
        return renderTimer();
      }
      case 'focus-min': p.timer.min = true; saveProgress(); return renderTimer();
      case 'focus-max': p.timer.min = false; saveProgress(); return renderTimer();
      case 'focus-stop': return stopFocus();
    }
  }
  function onChange(e) {
    if (e.target.id === 'examDate' && parseDate(e.target.value)) {
      state.progress.examDate = e.target.value;
      saveProgress();
      render(true);
    }
    if (e.target.id === 'newPerDay') {
      const n = Math.min(100, Math.max(1, parseInt(e.target.value, 10) || 20));
      state.progress.newPerDay = n;
      saveProgress();
    }
  }
  function onInput(e) {
    if (e.target.dataset.explain !== undefined) onExplainInput(e.target);
  }
  // Recall matrix keys (notes and map): Space reveals the next hidden point, 1-3 grade the last one revealed
  function recallKey(e) {
    const v = state.route.view;
    const inNotes = v === 'notes' && state.progress.recallMode;
    const inMap = v === 'map' && state.progress.mapRecall;
    if (!inNotes && !inMap) return false;
    if (e.key === ' ' && !e.target.closest('button, a, summary')) {
      const next = $(inMap ? '.mm__blank' : '.recall__hidden');
      if (!next) return false;
      e.preventDefault();
      next.click();
      const shown = inMap ? null : $(`[data-act="recall-mark"][data-id="${CSS.escape(state.lastRevealed)}"]`);
      if (shown) shown.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
      return true;
    }
    if (inNotes && state.lastRevealed && ['1', '2', '3'].includes(e.key)) {
      const btn = $(`[data-act="recall-mark"][data-id="${CSS.escape(state.lastRevealed)}"][data-val="${RECALL_GRADES[Number(e.key) - 1][0]}"]`);
      if (btn) { btn.click(); return true; }
    }
    return false;
  }
  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || /input|textarea|select/i.test(e.target.tagName)) return;
    if (recallKey(e)) return;
    if (state.route.view !== 'cards' || !state.cards) return;
    const s = state.cards;
    if (!s.queue[s.idx]) return;
    if (e.key === ' ') {
      if (e.target.closest('.flash')) return; // the focused card flips itself through its click
      e.preventDefault();
      if (!e.repeat) flipCard();
    }
    else if (s.flipped && ['1', '2', '3', '4'].includes(e.key)) { gradeCard([0, 3, 4, 5][Number(e.key) - 1]); render(true); }
  }

  /* =========================================================
     ERROR STATE (e.g. a required file is missing or blocked)
     ========================================================= */
  function renderError(err) {
    $('#main').innerHTML = `<div class="card error-card" role="alert"><h2>The dashboard couldn't load its data</h2>
      <p>${esc(err.message)}</p>
      <p>Check that the data/ folder sits next to this page and that it's served over http(s). Opening the file directly (file://) blocks the fetch in most browsers.</p></div>`;
  }

  // One-time copy of progress saved before the sheet existed (?sheet-backfill=1).
  // Ids are fixed per item, so running it twice adds nothing new.
  function ledgerBackfill() {
    if (!window.StudyLedger || !StudyLedger.enabled()) return;
    const p = state.progress, rows = [], now = new Date().toISOString();
    const add = (key, row) => rows.push({ key: `${T.id}:${key}`, row: Object.assign({ ts: now, track: T.id }, row) });
    Object.keys(p.done).forEach((k) => {
      const m = /^set:(\d+):([^:]+):([^:]+):(\d+)$/.exec(k);
      if (m && p.done[k]) add(k, { tab: 'TaskTicks', round: +m[1], set_id: m[2], step: m[3], task_i: +m[4], done: true });
    });
    Object.keys(p.reviews).forEach((id) => (p.reviews[id] || []).forEach((r, i) => add(`rate:${id}:${i}`, { tab: 'TopicRatings', ts: r.date + 'T12:00:00Z', topic: topicName(id), rating: r.rating, retention: '' })));
    (p.focusLog || []).forEach((f, i) => add(`focus:${i}:${f.date}`, { tab: 'Sessions', ts: f.date + 'T12:00:00Z', topic: f.itemId ? topicName(f.itemId) : '', minutes: f.min }));
    const ss = p.sets || {};
    (ss.scores || []).forEach((x, i) => add(`test:${i}`, { tab: 'PracticeTests', ts: (x.date || todayIso()) + 'T12:00:00Z', round: x.round, score: x.score, passed: x.score >= 80 }));
    // No dates were saved for quiz answers and cards: one snapshot row each, dated today
    Object.keys(p.quizStats).forEach((qid) => {
      const s = p.quizStats[qid], q = qById(qid);
      const one = (ok, i) => add(`quiz:${qid}:${ok ? 'r' : 'w'}${i}`, { tab: 'QuizAttempts', question_id: qid, topic: q ? q.syllabusItem : '', ok });
      // Send the latest result last, so the sheet sees it as the current state
      const order = s.last === false ? [true, false] : [false, true];
      order.forEach((ok) => { for (let i = 0; i < (ok ? s.right : s.wrong); i++) one(ok, i); });
    });
    Object.keys(p.srs).forEach((cid) => {
      const s = p.srs[cid], c = state.flashcards.find((x) => x.id === cid);
      add(`card:${cid}`, { tab: 'CardReviews', card_id: cid, topic: c ? c.syllabusItem : '', grade: '', interval: s.interval, next_due: s.dueDate });
    });
    Object.keys(p.explain).forEach((id) => { const e = p.explain[id]; if (e && e.status) add(`explain:${id}`, { tab: 'Explains', topic: topicName(id), status: e.status, length: (e.text || '').length }); });
    Object.keys(p.recall).forEach((k) => add(`recall:${k}`, { tab: 'Recall', point_key: k, topic: '', result: p.recall[k] }));
    const n = StudyLedger.backfill(rows, T.id);
    console.info(`[study-ledger] backfill queued ${n} rows for ${T.id}`);
  }

  /* =========================================================
     INIT
     ========================================================= */
  async function init() {
    state.progress = loadProgress();
    // Theme is shared by both exams
    try { const th = localStorage.getItem('studyTheme'); if (th) state.progress.theme = th === 'auto' ? null : th; } catch (e) { /* ignore */ }
    if (state.progress.theme) document.documentElement.dataset.theme = state.progress.theme; else delete document.documentElement.dataset.theme;
    renderTrackSwitch();
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    document.addEventListener('input', onInput);
    document.addEventListener('keydown', onKey);
    $('#themeToggle').addEventListener('click', cycleTheme);
    const focusBtn = $('#focusToggle');
    if (focusBtn) focusBtn.addEventListener('click', openFocusPicker);
    window.addEventListener('hashchange', () => { parseRoute(); render(false); });
    parseRoute();
    try {
      await loadAll();
      ledgerContext();
      if (new URLSearchParams(location.search).has('sheet-backfill')) ledgerBackfill();
      render(false);
      renderTimer();
      setInterval(tickTimer, 1000);
    } catch (err) {
      console.error('[data-architect]', err);
      renderError(err);
    }
  }

  init();
})();
