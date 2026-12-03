/**
 * Study Ledger: Google Apps Script backend for data-architect.html.
 *
 * Paste into the Sheet's Extensions → Apps Script editor, run setup() once, then
 * Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).
 * Full steps: tools/ledger/README.md
 *
 * Nothing secret lives in this file. The token is kept in Script Properties
 * (setup() creates one), and the web app URL is only stored in your browsers.
 * The web endpoint can only append rows: it never reads data back out.
 */

const SITE = 'https://rishavbhattarai.com.np'; // public data files for the reference tabs
const COMMON = ['id', 'ts', 'track', 'round', 'set_id', 'study_session'];
const LOG = {
  TaskTicks: ['step', 'task_i', 'done'],
  SetMoves: ['from_set', 'to_set'],
  PracticeTests: ['score', 'passed'],
  TopicRatings: ['topic', 'rating', 'retention'],
  QuizAttempts: ['question_id', 'topic', 'ok'],
  CardReviews: ['card_id', 'topic', 'grade', 'interval', 'next_due'],
  Sessions: ['topic', 'minutes'],
  Explains: ['topic', 'status', 'length'],
  Recall: ['point_key', 'topic', 'result'],
  ApexAttempts: ['category', 'mode', 'percent', 'correct', 'total'],
  ApexCards: ['card_id', 'grade'],
  Views: ['kind', 'item_id', 'topic']
};
// "Latest" tables: one row per thing, kept up to date by the script so the
// analysis formulas read small tables instead of the growing logs.
const LATEST = {
  L_Tasks: ['key', 'round', 'set_id', 'step', 'task_i', 'done', 'ts'],
  L_Topics: ['topic', 'track', 'set_id', 'last_rating', 'last_reviewed', 'retention', 'quiz_right', 'quiz_wrong', 'minutes', 'explain'],
  L_Questions: ['question_id', 'topic', 'set_id', 'attempts', 'right', 'wrong', 'last_ok', 'last_ts'],
  L_Cards: ['card_id', 'topic', 'grade', 'interval', 'next_due', 'last_ts'],
  L_Sessions: ['study_session', 'track', 'round', 'start', 'end', 'topics', 'topic_list', 'minutes', 'label'],
  L_Rounds: ['round', 'quiz_right', 'quiz_wrong', 'quiz_acc', 'minutes', 'hours', 'sessions', 'interleaved', 'interleaved_pct', 'best_test', 'passes'],
  L_Weeks: ['key', 'week_start', 'track', 'minutes']
};
const REF = {
  Sets: ['set_id', 'order', 'title', 'topics'],
  SetTasks: ['set_id', 'step', 'task_i', 'text'],
  SetTopics: ['set_id', 'topic'],
  Topics: ['topic', 'track', 'domain', 'type'],
  Questions: ['question_id', 'topic', 'track', 'question'],
  Cards: ['card_id', 'topic', 'track', 'front']
};
const MAX_ROWS = 200, MAX_BYTES = 65536, MAX_PER_MIN = 60;
const PASS_SCORE = 80;

/* ---------------- web endpoint ---------------- */

function doGet() {
  return ContentService.createTextOutput('Study ledger is running.');
}

function doPost(e) {
  try {
    const body = (e && e.postData && e.postData.contents) || '';
    if (body.length > MAX_BYTES) return reply({ ok: false, error: 'too large' });
    const minuteKey = 'rl:' + Math.floor(Date.now() / 60000);
    const cache = CacheService.getScriptCache();
    const hits = Number(cache.get(minuteKey) || 0) + 1;
    cache.put(minuteKey, String(hits), 120);
    if (hits > MAX_PER_MIN) return reply({ ok: false, error: 'rate limited' });

    const msg = JSON.parse(body);
    const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
    if (!token || msg.token !== token) return reply({ ok: false, error: 'bad token' });
    const rows = Array.isArray(msg.rows) ? msg.rows.slice(0, MAX_ROWS) : [];

    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      return reply({ ok: true, ids: store(rows) });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message || err) });
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

const clean = (v) => (typeof v === 'number' || typeof v === 'boolean') ? v : v == null ? '' : String(v).slice(0, 500);

// Writes new rows; returns every id it handled (stored, already stored, or dropped as invalid)
function store(rows) {
  const ss = SpreadsheetApp.getActive();
  const seenSheet = sheet('_seen', ['id', 'stored']);
  const seen = new Set(colValues(seenSheet, 1));
  const handled = [], fresh = [], byTab = {};
  rows.forEach((r) => {
    if (!r || typeof r.id !== 'string') return;
    handled.push(r.id); // acknowledge even rows that are dropped, so they leave the outbox
    if (r.id.length > 200) return;
    if (seen.has(r.id) || !LOG[r.tab]) return;
    seen.add(r.id);
    const ts = new Date(r.ts);
    r.ts = isNaN(ts) ? new Date() : ts;
    const cols = COMMON.concat(LOG[r.tab]);
    (byTab[r.tab] = byTab[r.tab] || []).push(cols.map((c) => c === 'ts' ? r.ts : clean(r[c])));
    fresh.push(r);
  });
  Object.keys(byTab).forEach((tab) => appendRows(sheet(tab, COMMON.concat(LOG[tab])), byTab[tab]));
  if (fresh.length) {
    appendRows(seenSheet, fresh.map((r) => [r.id, new Date()]));
    updateLatest(fresh);
  }
  ss.getSheetByName('State') && ss.getSheetByName('State').getRange('B6').setValue(new Date());
  return handled;
}

/* ---------------- latest tables ---------------- */

function updateLatest(rows) {
  const setOf = refMap('SetTopics', 1, 0);
  const trackOf = refMap('Topics', 0, 1);
  const T = {};
  const tbl = (name) => T[name] || (T[name] = loadTable(name));
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const topicRow = (topic, track) => {
    const t = tbl('L_Topics');
    if (!t.map.has(topic)) t.map.set(topic, [topic, trackOf[topic] || track || '', setOf[topic] || '', '', '', '', 0, 0, 0, '']);
    return t.map.get(topic);
  };
  const roundRow = (round) => {
    const t = tbl('L_Rounds'), k = String(round || 1);
    if (!t.map.has(k)) t.map.set(k, [Number(k) || k, 0, 0, '', 0, '', 0, 0, '', '', 0]);
    return t.map.get(k);
  };
  let lastCtx = null;

  rows.forEach((r) => {
    // Where you are now: the latest live MuleSoft row (task ticks carry the task's own set)
    if (r.track === 'mule' && r.study_session !== 'backfill' && r.tab !== 'TaskTicks') lastCtx = r;
    const topic = r.topic ? String(r.topic) : '';
    switch (r.tab) {
      case 'TaskTicks': {
        const key = [r.round, r.set_id, r.step, r.task_i].join('|');
        tbl('L_Tasks').map.set(key, [key, r.round, r.set_id, r.step, r.task_i, r.done === true, r.ts]);
        break;
      }
      case 'TopicRatings': {
        const t = topicRow(topic, r.track);
        t[3] = r.rating; t[4] = day(r.ts); t[5] = r.retention === '' ? '' : r.retention;
        break;
      }
      case 'QuizAttempts': {
        const ok = r.ok === true;
        if (topic) { const t = topicRow(topic, r.track); t[ok ? 6 : 7] = Number(t[ok ? 6 : 7] || 0) + 1; }
        const q = tbl('L_Questions');
        const row = q.map.get(r.question_id) || [r.question_id, topic, setOf[topic] || '', 0, 0, 0, '', ''];
        row[3] += 1; row[ok ? 4 : 5] += 1; row[6] = ok; row[7] = r.ts;
        q.map.set(r.question_id, row);
        const rr = roundRow(r.round); rr[ok ? 1 : 2] += 1;
        break;
      }
      case 'CardReviews': {
        const due = /^\d{4}-\d{2}-\d{2}$/.test(r.next_due) ? new Date(r.next_due + 'T00:00:00') : '';
        tbl('L_Cards').map.set(r.card_id, [r.card_id, topic, r.grade, r.interval, due, r.ts]);
        break;
      }
      case 'Sessions': {
        const min = Number(r.minutes) || 0;
        if (topic) { const t = topicRow(topic, r.track); t[8] = Number(t[8] || 0) + min; }
        roundRow(r.round)[4] += min;
        const ws = day(r.ts); ws.setDate(ws.getDate() - ((ws.getDay() + 6) % 7));
        const wk = Utilities.formatDate(ws, Session.getScriptTimeZone(), 'yyyy-MM-dd') + '|' + r.track;
        const w = tbl('L_Weeks');
        const wr = w.map.get(wk) || [wk, ws, r.track, 0];
        wr[3] += min; w.map.set(wk, wr);
        break;
      }
      case 'Explains':
        if (topic) topicRow(topic, r.track)[9] = r.status;
        break;
      case 'PracticeTests': {
        const rr = roundRow(r.round);
        rr[9] = Math.max(Number(rr[9]) || 0, Number(r.score) || 0);
        if (r.passed === true || Number(r.score) >= PASS_SCORE) rr[10] += 1;
        break;
      }
    }
    // Study sessions: which topics, how long, interleaved or blocked
    if (r.study_session && r.study_session !== 'backfill') {
      const s = tbl('L_Sessions');
      const row = s.map.get(r.study_session) || [r.study_session, r.track, r.round, r.ts, r.ts, 0, '', 0, ''];
      if (r.ts < row[3]) row[3] = r.ts;
      if (r.ts > row[4]) row[4] = r.ts;
      const list = row[6] ? String(row[6]).split(' | ') : [];
      if (topic && list.indexOf(topic) < 0) list.push(topic);
      row[6] = list.join(' | ');
      row[5] = list.length;
      if (r.tab === 'Sessions') row[7] += Number(r.minutes) || 0;
      row[8] = row[5] >= 3 ? 'Interleaved ✓' : (row[5] === 1 && row[7] >= 60 ? 'Blocked' : '–');
      s.map.set(r.study_session, row);
    }
  });

  // Round summaries: accuracy, hours, share of interleaved sessions
  if (T.L_Rounds || T.L_Sessions) {
    const rt = tbl('L_Rounds'), st = tbl('L_Sessions');
    const per = {};
    st.map.forEach((s) => { const k = String(s[2] || 1); per[k] = per[k] || [0, 0]; per[k][0]++; if (s[8] === 'Interleaved ✓') per[k][1]++; });
    Object.keys(per).forEach((k) => roundRow(k));
    rt.map.forEach((r, k) => {
      const tot = r[1] + r[2];
      r[3] = tot ? r[1] / tot : '';
      r[5] = Math.round(r[4] / 6) / 10;
      const p = per[k] || [0, 0];
      r[6] = p[0]; r[7] = p[1]; r[8] = p[0] ? p[1] / p[0] : '';
    });
  }
  Object.keys(T).forEach((k) => saveTable(T[k]));

  if (lastCtx) {
    const st = SpreadsheetApp.getActive().getSheetByName('State');
    if (st) st.getRange('B3:B4').setValues([[lastCtx.round], [lastCtx.set_id]]);
  }
}

/* ---------------- sheet helpers ---------------- */

function sheet(name, headers) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
function appendRows(sh, rows) {
  if (!rows.length) return;
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}
function colValues(sh, col) {
  const n = sh.getLastRow();
  return n > 1 ? sh.getRange(2, col, n - 1, 1).getValues().map((r) => String(r[0])) : [];
}
function loadTable(name) {
  const headers = LATEST[name];
  const sh = sheet(name, headers);
  const n = sh.getLastRow();
  const vals = n > 1 ? sh.getRange(2, 1, n - 1, headers.length).getValues() : [];
  return { sh, headers, map: new Map(vals.map((r) => [String(r[0]), r])) };
}
function saveTable(t) {
  const rows = Array.from(t.map.values());
  const n = t.sh.getLastRow();
  if (n > 1) t.sh.getRange(2, 1, n - 1, t.headers.length).clearContent();
  if (rows.length) t.sh.getRange(2, 1, rows.length, t.headers.length).setValues(rows);
}
function refMap(name, keyCol, valCol) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  const out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues().forEach((r) => { if (r[keyCol]) out[r[keyCol]] = r[valCol]; });
  return out;
}

/* ---------------- one-time setup ---------------- */

// Run once from the editor. Safe to run again: it only adds what is missing.
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN')) props.setProperty('TOKEN', Utilities.getUuid().replace(/-/g, ''));

  Object.keys(REF).forEach((k) => sheet(k, REF[k]));
  Object.keys(LOG).forEach((k) => sheet(k, COMMON.concat(LOG[k])));
  Object.keys(LATEST).forEach((k) => sheet(k, LATEST[k]).hideSheet());
  sheet('_seen', ['id', 'stored']).hideSheet();
  refreshReference();
  buildAnalysis();

  const ss = SpreadsheetApp.getActive();
  const blank = ss.getSheetByName('Sheet1');
  if (blank && ss.getSheets().length > 1) ss.deleteSheet(blank);
  Logger.log('Setup done. Token is in Project Settings → Script Properties → TOKEN.');
}

// Re-run whenever new study content is published to the site
function refreshReference() {
  const get = (f) => JSON.parse(UrlFetchApp.fetch(SITE + '/data/' + f, { muteHttpExceptions: true }).getContentText() || 'null');
  const plan = get('mule_plan.json') || { sets: [] };
  const fill = (name, rows) => {
    const sh = sheet(name, REF[name]);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, REF[name].length).clearContent();
    if (rows.length) sh.getRange(2, 1, rows.length, REF[name].length).setValues(rows);
  };
  fill('Sets', plan.sets.map((s, i) => [s.id, i + 1, s.title, (s.items || []).length]));
  const tasks = [];
  plan.sets.forEach((s) => {
    const steps = { learn: s.learn || [], build: s.build || [], ask: plan.ask || [], explain: plan.explain || [] };
    Object.keys(steps).forEach((st) => steps[st].forEach((t, i) => tasks.push([s.id, st, i, String(t).replace(/<[^>]+>/g, '')])));
  });
  fill('SetTasks', tasks);
  fill('SetTopics', [].concat.apply([], plan.sets.map((s) => (s.items || []).map((t) => [s.id, t]))));
  const topics = [], qs = [], cards = [];
  ['mule', 'da'].forEach((tr) => {
    (get(tr + '_syllabus.json') || []).forEach((t) => topics.push([t.name, tr, t.domain || '', t.type || '']));
    (get(tr + '_questions.json') || []).forEach((q) => qs.push([q.id, q.syllabusItem || '', tr, String(q.question || '').slice(0, 200)]));
    (get(tr + '_flashcards.json') || []).forEach((c) => cards.push([c.id, c.syllabusItem || '', tr, String(c.front || '').slice(0, 200)]));
  });
  fill('Topics', topics);
  fill('Questions', qs);
  fill('Cards', cards);
}

function buildAnalysis() {
  const ss = SpreadsheetApp.getActive();
  const tab = (name, i) => ss.getSheetByName(name) || ss.insertSheet(name, i);

  // State: today's date in one cell, plus where you are
  const st = tab('State', 0);
  st.getRange('A1:B6').setValues([['key', 'value'], ['today', ''], ['round', 1], ['open_set', 's1'], ['passes', ''], ['last_sync', '']]);
  st.getRange('B2').setFormula('=TODAY()');
  st.getRange('B5').setFormula('=SUM(L_Rounds!K2:K)');
  st.hideSheet();

  // Overview
  const ov = tab('Overview', 0);
  ov.clear();
  ov.getRange('A1').setValue('STUDY LEDGER').setFontSize(16).setFontWeight('bold');
  ov.getRange('A2:F2').setFormulas([[
    '="ROUND "&State!B3', '="OPEN SET: "&IFERROR(VLOOKUP(State!B4,Sets!A:C,3,0),"Practice test")',
    '="PRACTICE TEST: "&State!B5&" of 2 passes at 80%"', '="CARDS DUE: "&COUNTIFS(L_Cards!E2:E,"<="&State!B2,L_Cards!E2:E,"<>")',
    '="QUIZ (all): "&IFERROR(TEXT(SUM(L_Topics!G2:G)/(SUM(L_Topics!G2:G)+SUM(L_Topics!H2:H)),"0%"),"–")', '="HOURS: "&ROUND(SUM(L_Topics!I2:I)/60,1)']]).setFontWeight('bold');
  const head = ['Set', 'Title', 'Learn', 'Build', 'Ask', 'Explain', 'Rating', 'Quiz', 'Minutes', ''];
  ov.getRange(4, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#E8F0EC');
  const rows = [];
  for (let i = 0; i < 10; i++) {
    const r = 5 + i, A = '$A' + r;
    // @A is this row's set id cell, @N its row in Sets, @S the step name
    const f = (x, s) => x.replace(/@A/g, A).replace(/@N/g, String(i + 2)).replace(/@S/g, s || '');
    const step = (s) => f('=IF(@A="","",COUNTIFS(L_Tasks!$B:$B,State!$B$3,L_Tasks!$C:$C,@A,L_Tasks!$D:$D,"@S",L_Tasks!$F:$F,TRUE)&"/"&COUNTIFS(SetTasks!$A:$A,@A,SetTasks!$B:$B,"@S"))', s);
    rows.push([f('=IFERROR(INDEX(Sets!$A:$A,@N),"")'), f('=IFERROR(INDEX(Sets!$C:$C,@N),"")'),
      step('learn'), step('build'), step('ask'), step('explain'),
      f('=IFERROR(ROUND(AVERAGEIFS(L_Topics!$D:$D,L_Topics!$C:$C,@A,L_Topics!$D:$D,"<>"),1),"–")'),
      f('=IFERROR(SUMIFS(L_Topics!$G:$G,L_Topics!$C:$C,@A)/(SUMIFS(L_Topics!$G:$G,L_Topics!$C:$C,@A)+SUMIFS(L_Topics!$H:$H,L_Topics!$C:$C,@A)),"–")'),
      f('=SUMIFS(L_Topics!$I:$I,L_Topics!$C:$C,@A)'),
      f('=IF(@A=State!$B$4,"◄ now","")')]);
  }
  ov.getRange(5, 1, 10, head.length).setFormulas(rows);
  ov.getRange('H5:H14').setNumberFormat('0%');
  ov.setColumnWidth(2, 220);

  // Gaps: decay priority = days since last review × (6 − latest rating)
  const gp = tab('Gaps', 1);
  gp.clear();
  gp.getRange('A1').setValue('REVISE FIRST: decay priority = days since review × (6 − rating)').setFontWeight('bold');
  gp.getRange('A2:F2').setValues([['Topic', 'Track', 'Rating', 'Priority', 'Quiz', 'Explain']]).setFontWeight('bold').setBackground('#E8F0EC');
  gp.getRange('A3').setFormula('=IFERROR(QUERY({L_Topics!A2:A,L_Topics!B2:B,L_Topics!D2:D,ARRAYFORMULA(IF(L_Topics!E2:E="",,ROUND((State!B2-L_Topics!E2:E)*(6-L_Topics!D2:D),1))),ARRAYFORMULA(IF(L_Topics!G2:G+L_Topics!H2:H=0,,L_Topics!G2:G/(L_Topics!G2:G+L_Topics!H2:H))),L_Topics!J2:J},"select Col1,Col2,Col3,Col4,Col5,Col6 where Col4 is not null order by Col4 desc limit 5",0),"No rated topics yet")');
  gp.getRange('E3:E7').setNumberFormat('0%');
  gp.setColumnWidth(1, 300);

  // Mistake Bank: questions whose latest attempt is still wrong
  const mb = tab('Mistake Bank', 2);
  mb.clear();
  mb.getRange('A1').setValue('MISTAKE BANK: latest attempt still wrong, most-missed first').setFontWeight('bold');
  mb.getRange('A2:E2').setValues([['Question id', 'Topic', 'Times wrong', 'Last tried', 'Question']]).setFontWeight('bold').setBackground('#FBE9E7');
  mb.getRange('A3').setFormula('=IFERROR(QUERY(L_Questions!A2:H,"select A,B,F,H where G = FALSE order by F desc, H desc limit 10",0),"No open mistakes")');
  mb.getRange('E3').setFormula('=ARRAYFORMULA(IF(A3:A12="",,IFERROR(VLOOKUP(A3:A12,Questions!A:D,4,0),"")))');
  mb.getRange('D3:D12').setNumberFormat('d mmm');
  mb.setColumnWidth(5, 480);

  // Rounds
  const rd = tab('Rounds', 3);
  rd.clear();
  rd.getRange('A1').setValue('ROUNDS: is each loop better than the last?').setFontWeight('bold');
  rd.getRange('A2:G2').setValues([['Round', 'Quiz', 'Hours', 'Sessions', 'Interleaved', 'Best test', 'Passes']]).setFontWeight('bold').setBackground('#E8F0EC');
  rd.getRange('A3').setFormula('=IFERROR(QUERY(L_Rounds!A2:K,"select A,D,F,G,I,J,K where A is not null order by A",0),"")');
  rd.getRange('B3:B20').setNumberFormat('0%');
  rd.getRange('E3:E20').setNumberFormat('0%');

  // Time: minutes per week by track, and each study session marked interleaved or blocked
  const tm = tab('Time', 4);
  tm.clear();
  tm.getRange('A1').setValue('STUDY SESSIONS (newest first): 3+ topics = Interleaved ✓, 1 topic for 60+ min = Blocked').setFontWeight('bold');
  tm.getRange('A2').setFormula('="Interleaved share: "&IFERROR(TEXT(COUNTIF(L_Sessions!I2:I,"Interleaved ✓")/COUNTA(L_Sessions!A2:A),"0%"),"–")');
  tm.getRange('A3:E3').setValues([['Started', 'Track', 'Topics', 'Minutes', 'Mode']]).setFontWeight('bold').setBackground('#E8F0EC');
  tm.getRange('A4').setFormula('=IFERROR(QUERY(L_Sessions!A2:I,"select D,B,F,H,I where A is not null order by D desc limit 20",0),"")');
  tm.getRange('A4:A23').setNumberFormat('d mmm HH:mm');
  tm.getRange('H3').setValue('Minutes per week').setFontWeight('bold');
  tm.getRange('H4').setFormula('=IFERROR(QUERY(L_Weeks!B1:D,"select B, sum(D) where B is not null group by B pivot C",1),"")');
  tm.getRange('H5:H40').setNumberFormat('d mmm');

  tm.getCharts().forEach((c) => tm.removeChart(c));
  tm.insertChart(tm.newChart().setChartType(Charts.ChartType.COLUMN)
    .addRange(tm.getRange('H4:J30')).setPosition(26, 1, 0, 0)
    .setOption('title', 'Minutes per week').setOption('isStacked', true).build());
  ov.getCharts().forEach((c) => ov.removeChart(c));
  ov.insertChart(ov.newChart().setChartType(Charts.ChartType.BAR)
    .addRange(ov.getRange('B4:B14')).addRange(ov.getRange('I4:I14')).setPosition(17, 1, 0, 0)
    .setOption('title', 'Minutes per set').setOption('legend', { position: 'none' }).build());

  // Cards
  const cd = tab('Cards due', 5);
  cd.clear();
  cd.getRange('A1').setFormula('="FLASHCARDS DUE TODAY: "&COUNTIFS(L_Cards!E2:E,"<="&State!B2,L_Cards!E2:E,"<>")').setFontWeight('bold');
  cd.getRange('A2:B2').setValues([['Topic', 'Due']]).setFontWeight('bold').setBackground('#E8F0EC');
  cd.getRange('A3').setFormula('=IFERROR(QUERY(L_Cards!A2:F,"select B, count(A) where E <= date \'"&TEXT(State!B2,"yyyy-mm-dd")&"\' group by B order by count(A) desc label count(A) \'\'",0),"Nothing due")');
  cd.setColumnWidth(1, 300);
}

/* ---------------- editor-only maintenance ---------------- */

// Clears every logged row and the Latest tables, keeping headers and reference data.
// Run from the editor only (never reachable from the web endpoint), e.g. after testing.
function resetData() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(LOG).concat(Object.keys(LATEST), ['_seen']).forEach((name) => {
    const sh = ss.getSheetByName(name);
    if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
  });
  const st = ss.getSheetByName('State');
  if (st) st.getRange('B3:B4').setValues([[1], ['s1']]);
  Logger.log('All logged study data cleared.');
}
