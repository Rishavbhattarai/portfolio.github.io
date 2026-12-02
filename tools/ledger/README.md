# Study ledger: Google Sheet backend for data-architect.html

Every study action in the dashboard (task ticks, topic ratings, quiz answers, card
grades, focus blocks, explain and recall marks, practice tests, ApexLearn attempts and
card grades) is copied to a private Google Sheet, where the analysis tabs live.

```
dashboard click ─► js/study-ledger.js outbox ─► Apps Script doPost ─► log tabs ─► L_* tables ─► analysis tabs
                   (localStorage, batched)      (token, dedupe, lock)  (append only)  (latest state)  (formulas)
```

## Files
- `apps-script.gs`: the whole backend. Paste it into the Sheet's Apps Script editor.
- `../../js/study-ledger.js`: the browser side (outbox, batching, sendBeacon, setup link).
- Hooks: `ledger(...)` calls in `js/data-architect.js`; `StudyLedger.log(...)` in `js/quizzlet.js`.

`refreshReference()` in the script replaces the planned export script: it reads the
public `data/*.json` files straight from the live site.

## Nothing secret is in this repo
- The **token** lives in Apps Script → Project Settings → Script Properties → `TOKEN`.
- The **web app URL** and token live only in each browser's localStorage.
- Before committing, this must print nothing:
  `grep -nE "macros/s/[A-Za-z0-9_-]{20}|[0-9a-f]{32}" js/study-ledger.js js/data-architect.js js/quizzlet.js data-architect.html tools/ledger/*`

## Setup (already done once on 2026-12-01)
1. New Google Sheet → Extensions → Apps Script → paste `apps-script.gs` → Save.
2. Run `setup` once and allow the permissions. It creates all tabs, the token and the reference data.
3. Deploy → New deployment → Web app, Execute as **Me**, Who has access **Anyone** → copy the `/exec` URL.

## Connect a browser (once per device, on the live site)
Open:

```
https://rishavbhattarai.com.np/data-architect.html?sheet=<EXEC_URL>#token=<TOKEN>
```

The page saves both values and wipes them from the address bar. The nav footer then
shows "Sheet sync: on". To disconnect a browser: `data-architect.html?sheet=off`.

## Backfill old progress (once per track, on the live site)
Progress saved before the sheet existed lives in that site's localStorage:

```
data-architect.html?track=mule&sheet-backfill=1
data-architect.html?track=da&sheet-backfill=1
```

Run it **once per device, before studying on that device with the sheet connected**:
quiz and focus totals include everything so far, so a later run would count live-logged
work twice. The page refuses a second run per device and track
(`studyLedger.backfilled.<track>` in localStorage). Each device adds its own id, so two
devices never overwrite each other. Quiz answers and card states had no dates, so they
arrive dated today. Past ApexLearn attempts are not backfilled.

Fastest path on a new device: connect and backfill in one link, then the other track:

```
data-architect.html?track=mule&sheet=<EXEC_URL>&sheet-backfill=1#token=<TOKEN>
data-architect.html?track=da&sheet-backfill=1
```

## Updating the page
Bump the `?v=` number on the CSS and JS links in `data-architect.html` whenever those files change, so browsers load the new copy at once.

## Updating the script
Paste the new code, Save, then Deploy → **Manage deployments** → pencil → Version: **New version** → Deploy.
Never use "New deployment" for an update: it creates a new URL and every browser would need connecting again.

Editor-only helpers: `refreshReference()` after publishing new study content,
`buildAnalysis()` to rebuild the analysis tabs, `resetData()` to clear all logged rows.

## Analysis tabs
| Tab | Shows |
|---|---|
| Overview | round, open set, practice test passes, per-set ticks / rating / quiz / minutes, minutes-per-set chart |
| Gaps | top 5 topics by decay priority = days since review × (6 − rating) |
| Mistake Bank | 10 questions whose latest attempt is still wrong, most-missed first |
| Rounds | quiz accuracy, hours, interleaved share, best test per round |
| Time | study sessions marked Interleaved ✓ (3+ topics) or Blocked (1 topic, 60+ min); minutes per week chart |
| Cards due | flashcards due today by topic |

## Speed (measured 2026-12-01)
| | Before | After |
|---|---|---|
| Data file waves on load | 5, one after another | 1, all at once |
| Bytes per data file on reload | full file (~500 KB total re-downloaded) | ~300 B (304 Not Modified) |
| ApexLearn data on dashboard load | always fetched | only when ApexLearn opens |
| Data downloaded on a reload (live site) | ~500 KB, 27 requests | 83 KB (7 of 10 data files 304), first view ready in under 0.5 s |
