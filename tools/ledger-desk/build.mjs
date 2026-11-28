#!/usr/bin/env node
// Builds the counting-board figure at the top of todo.html.
//   node tools/ledger-desk/build.mjs   -> js/todo-desk.js, css/todo-desk.css, tools/ledger-desk/preview.html
// The board mirrors the live day: one coin per task on the tray of its column,
// one candle per daily rite (lit when the rite is done), one peg per vigil kept.
// Drawing kit: Anatomy's iso-kit.mjs (MIT), vendored in tools/mule-catalog/.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as k from '../mule-catalog/iso-kit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

const WIDTH = 760;
const HEIGHT = 300;

// ---- world (units ≈ 1px of the real board; x along the board, y toward the viewer, z up)
const BOARD = { x: -196, y: -64, w: 360, d: 128, r: 9 };
const BOARD_H = 10;
const FOOT_H = 5;

const SHELF = { x: -150, y: -58, w: 300, d: 26, r: 3 };
const SHELF_H = 6;
const CANDLES = 8;
const CANDLE_X = (i) => SHELF.x + 20 + i * ((SHELF.w - 40) / (CANDLES - 1));
const CANDLE_Y = SHELF.y + SHELF.d / 2;
const PAN = { r: 7.6, h: 1.4 };
const CUP = { r: 4.6, h: 3.2 };
const CANDLE_R = 3.3;
const CANDLE_H = 22;
const CANDLE_Z = SHELF_H + PAN.h + CUP.h;
const WICK_TOP = CANDLE_Z + CANDLE_H + 2.6;

const TRAY_Y = -20;
const TRAY_D = 56;
const TRAY_W = 74;
const TRAY_X = [-128, -37, 54];
const TRAY_BASE = 2;
const RIM = 3;
const RIM_H = 6;
const COIN_R = 11.5;
const COIN_H = 2.4;
const COINS = 10;

const RAIL = { x: -80, y: 46, w: 230, d: 11, r: 2 };
const RAIL_H = 3;
const PEGS = 8;
const PEG_X = (i) => RAIL.x + 28 + i * 25;
const PEG_Y = RAIL.y + RAIL.d / 2;

const LABEL = { x: -180, y: 42, w: 84, d: 16, r: 1.5 };
const WELL = [-170, -14];

const P = k.fitProjection(
  [...k.boxCorners(BOARD, -BOARD_H - FOOT_H, 0), [SHELF.x, CANDLE_Y, WICK_TOP + 8], [SHELF.x + SHELF.w, CANDLE_Y, WICK_TOP + 8], [WELL[0] - 14, WELL[1] - 30, 60]],
  WIDTH, HEIGHT, { pad: 14, azimuth: 66 },
);

const at = (p) => k.iso(p, P);
const S = (paths, style) => k.solidSvg(paths, style);
const L = (d, style) => k.lineSvg(d, style);
const D = (pts, style) => k.dotsSvg(pts, style);
const depth = ([x, y, z = 0]) => k.depthOf([x, y, z], P);
const byDepth = (pts) => [...pts].sort((a, b) => depth(a) - depth(b));
const rise = k.screenRise(1, P); // screen px per world unit of height

// ---------------------------------------------------------------- board
function board() {
  const out = [`<path class="iso-halo" d="${k.haloOf(BOARD, -BOARD_H - FOOT_H, BOARD_H, P)}"/>`];
  for (const [x, y] of byDepth(k.corners(BOARD, 20))) {
    out.push(S(k.cylinder(x, y, 7.5, -BOARD_H - FOOT_H, 1.6, P, 28), { tone: 'lo' }));
    out.push(S(k.cylinder(x, y, 5.8, -BOARD_H - FOOT_H + 1.6, FOOT_H - 1.6, P, 28), { tone: 'mid' }));
  }
  out.push(S(k.slabOf(BOARD, -BOARD_H, BOARD_H, P, 8, 1.6), { tone: 'mid' }));
  out.push(L(k.planOutline(k.insetPlan(BOARD, 5), 0, P), { tone: 'lo' }));
  const screws = k.corners(BOARD, 10);
  out.push(L(screws.map(([x, y]) => k.ring(x, y, 2.3, 0, P, 16)).join(''), { tone: 'lo' }));
  out.push(D(screws.map(([x, y]) => at([x, y, 0])), { size: 0.55 }));
  return out.join('');
}

// ---------------------------------------------------------------- candle shelf
function shelf() {
  const out = [];
  out.push(S(k.slabOf(SHELF, 0, SHELF_H, P, 4, 0.8), { tone: 'mid' }));
  out.push(L(k.lineOnTop([SHELF.x + 4, SHELF.y + 4], [SHELF.x + SHELF.w - 4, SHELF.y + 4], SHELF_H, P), { tone: 'faint' }));
  out.push(D([at([SHELF.x + 6, CANDLE_Y, SHELF_H]), at([SHELF.x + SHELF.w - 6, CANDLE_Y, SHELF_H])], { size: 0.5 }));
  // brackets at each end, screwed to the board
  for (const x of [SHELF.x - 6, SHELF.x + SHELF.w]) {
    out.push(S(k.slabOf({ x, y: SHELF.y + 4, w: 6, d: SHELF.d - 8, r: 1 }, 0, SHELF_H + 2, P, 3, 0.4), { tone: 'mid' }));
    out.push(D([at([x + 3, SHELF.y + 8, SHELF_H + 2]), at([x + 3, SHELF.y + SHELF.d - 8, SHELF_H + 2])], { size: 0.45 }));
  }
  return out.join('');
}

function candle(i) {
  const x = CANDLE_X(i);
  const y = CANDLE_Y;
  const out = [];
  out.push(`<ellipse class="desk-pool" cx="${at([x, y, SHELF_H])[0].toFixed(1)}" cy="${at([x, y, SHELF_H])[1].toFixed(1)}" rx="${(15 * P.scale * 1.26).toFixed(1)}" ry="${(7.5 * P.scale * 1.26).toFixed(1)}"/>`);
  out.push(S(k.cylinder(x, y, PAN.r, SHELF_H, PAN.h, P, 36, 0.4), { tone: 'mid' }));
  out.push(L(k.ring(x, y, PAN.r - 1.6, SHELF_H + PAN.h, P, 32), { tone: 'faint' }));
  out.push(S(k.cylinder(x, y, CUP.r, SHELF_H + PAN.h, CUP.h, P, 28, 0.4), { tone: 'mid' }));
  out.push(L(k.sideArc(x, y, CUP.r, SHELF_H + PAN.h + 1.2, P, 16), { tone: 'lo' }));
  out.push(S(k.cylinder(x, y, CANDLE_R, CANDLE_Z, CANDLE_H, P, 24, 0.5), { tone: 'hi', crease: 'lo', className: 'desk-wax' }));
  out.push(L(k.ring(x, y, CANDLE_R - 1, CANDLE_Z + CANDLE_H, P, 16), { tone: 'lo' }));
  // a drip running down the facing side, ending on the cup's rim
  const [vx, vy] = k.towardViewer(P);
  const dx = x + vx * CANDLE_R * 0.9 - vy * 0.8;
  const dy = y + vy * CANDLE_R * 0.9 + vx * 0.8;
  out.push(L(k.segment([dx, dy, CANDLE_Z + CANDLE_H - 0.4], [dx, dy, CANDLE_Z + CANDLE_H - 7 - (i % 3) * 3], P), { tone: 'lo', free: 'end' }));
  out.push(L(k.rise([x, y], CANDLE_Z + CANDLE_H, WICK_TOP, P), { tone: 'mid' }));
  out.push(D([at([x, y, WICK_TOP])], { size: 0.6, tone: 'mid' }));
  // flame: drawn in screen space at the wick, shown when the rite is done
  const [fx, fy] = at([x, y, WICK_TOP]);
  const s = 1.7 * P.scale * 1.26;
  const tear = (w, h) => `M${fx.toFixed(1)} ${(fy + 0.45 * w).toFixed(1)}C${(fx + 1.15 * w).toFixed(1)} ${(fy + 0.45 * w).toFixed(1)} ${(fx + 0.75 * w).toFixed(1)} ${(fy - 0.5 * h).toFixed(1)} ${fx.toFixed(1)} ${(fy - h).toFixed(1)}C${(fx - 0.75 * w).toFixed(1)} ${(fy - 0.5 * h).toFixed(1)} ${(fx - 1.15 * w).toFixed(1)} ${(fy + 0.45 * w).toFixed(1)} ${fx.toFixed(1)} ${(fy + 0.45 * w).toFixed(1)}Z`;
  out.push(`<g class="desk-flame" style="--d:${(i * 0.37) % 1.3}s"><circle class="desk-glow" cx="${fx.toFixed(1)}" cy="${(fy - 1.4 * s).toFixed(1)}" r="${(9 * s).toFixed(1)}"/><path class="desk-flame-body" d="${tear(s, 3.6 * s)}"/><path class="desk-flame-core" d="${tear(s * 0.5, 1.9 * s)}"/></g>`);
  return `<g class="desk-candle" data-candle="${i}">${out.join('')}</g>`;
}

// ---------------------------------------------------------------- inkwell and quill
function inkwell() {
  const [x, y] = WELL;
  const out = [`<path class="iso-halo" d="${k.haloOf({ x: x - 10, y: y - 10, w: 20, d: 20, r: 10 }, 0, 0.1, P)}" style="filter:blur(4px)"/>`];
  out.push(S(k.slabOf({ x: x - 13, y: y - 13, w: 26, d: 26, r: 3 }, 0, 2, P, 4, 0.4), { tone: 'mid' }));
  out.push(D(k.corners({ x: x - 13, y: y - 13, w: 26, d: 26 }, 3).map(([px, py]) => at([px, py, 2])), { size: 0.4 }));
  out.push(S(k.cylinder(x, y, 9, 2, 9, P, 40, 0.8), { tone: 'mid' }));
  out.push(L(k.sideArc(x, y, 9, 6, P, 24), { tone: 'faint' }));
  out.push(S(k.cylinder(x, y, 5.2, 11, 1.4, P, 32, 0.3), { tone: 'mid' }));
  out.push(S(k.cylinder(x, y, 4, 12.4, 2.6, P, 28, 0.4), { tone: 'mid' }));
  out.push(`<path class="desk-ink" d="${k.ring(x, y, 2.6, 15, P, 24)}"/>`);
  // quill: shaft from inside the well, leaning back; vanes as a narrowing pair of lines
  const base = [x + 0.6, y + 0.4, 15];
  const tip = [x - 16, y - 34, 58];
  const lerp = (t) => [base[0] + (tip[0] - base[0]) * t, base[1] + (tip[1] - base[1]) * t, base[2] + (tip[2] - base[2]) * t];
  const vane = (side) => {
    const pts = [];
    for (let t = 0.3; t <= 1.0001; t += 0.05) {
      const w = Math.sin(((t - 0.3) / 0.7) * Math.PI) * 4.2 * (1 - (t - 0.3) * 0.5);
      const p = lerp(t);
      pts.push(at([p[0] + side * w * 0.9, p[1] - side * w * 0.4, p[2]]));
    }
    return k.pathOf(pts);
  };
  out.push(`<path class="desk-vane" d="${vane(1)}${vane(-1).replace('M', 'L')}Z"/>`);
  for (let t = 0.35; t < 0.9; t += 0.05) {
    const u = t + 0.05; // barbs reach the vane edge exactly at its sample points
    const w = Math.sin(((u - 0.3) / 0.7) * Math.PI) * 4.2 * (1 - (u - 0.3) * 0.5);
    const p = lerp(t), q = lerp(u);
    out.push(L(k.pathOf([at([q[0] + w * 0.9, q[1] - w * 0.4, q[2]]), at(p)]) + k.pathOf([at(p), at([q[0] - w * 0.9, q[1] + w * 0.4, q[2]])]).replace('M', 'L'), { tone: 'faint' }));
  }
  out.push(L(k.pathOf([at(base), at(tip)]), { tone: 'hi' }));
  out.push(D([at(tip)], { size: 0.6, tone: 'hi' }));
  return out.join('');
}

// ---------------------------------------------------------------- trays and coins
const TRAY_TONE = ['mid', 'mid', 'hi'];
function tray(t) {
  const plan = { x: TRAY_X[t], y: TRAY_Y, w: TRAY_W, d: TRAY_D, r: 3 };
  const cx = plan.x + plan.w / 2, cy = plan.y + plan.d / 2;
  const out = [`<g class="desk-tray" data-tray="${t}" tabindex="0" role="button" aria-label="${['Sworn', 'Underway', 'Enacted'][t]} tray">`];
  out.push(`<path class="iso-halo" d="${k.haloOf(k.insetPlan(plan, 2), 0, 0.1, P)}" style="filter:blur(5px)"/>`);
  out.push(S(k.slabOf(plan, 0, TRAY_BASE, P, 6, 0.4), { tone: 'mid' }));
  const felt = k.insetPlan(plan, RIM);
  out.push(S(k.slabOf(felt, TRAY_BASE, 0.4, P, 4), { tone: 'lo', flat: true, className: 'desk-felt' }));
  out.push(L(k.ring(cx, cy, COIN_R + 1.5, TRAY_BASE + 0.4, P, 48), { tone: 'faint' }));
  // walls: west and north stand behind the coins, east and south in front
  const west = { x: plan.x, y: plan.y, w: RIM, d: plan.d, r: 1 };
  const north = { x: plan.x, y: plan.y, w: plan.w, d: RIM, r: 1 };
  const east = { x: plan.x + plan.w - RIM, y: plan.y, w: RIM, d: plan.d, r: 1 };
  const south = { x: plan.x, y: plan.y + plan.d - RIM, w: plan.w, d: RIM, r: 1 };
  const wall = (p) => S(k.slabOf(p, TRAY_BASE, RIM_H, P, 3, 0.4), { tone: 'mid' });
  out.push(wall(north), wall(west));
  for (let i = 0; i < COINS; i++) {
    const z = TRAY_BASE + 0.4 + i * COIN_H;
    // a real stack drifts a little
    const jx = cx + Math.sin(i * 2.1 + t) * 0.6, jy = cy + Math.cos(i * 1.7 + t * 2) * 0.6;
    const coin = [
      S(k.cylinder(jx, jy, COIN_R, z, COIN_H, P, 48, 0.5), { tone: TRAY_TONE[t], crease: 'lo' }),
      L(k.knurl(jx, jy, COIN_R, z, z + COIN_H, 60, P, 0.5), { tone: 'faint' }),
      L(k.ring(jx, jy, COIN_R - 2.2, z + COIN_H, P, 40), { tone: 'lo' }),
    ].join('');
    out.push(`<g class="desk-coin" data-coin="${i}" style="display:none">${coin}</g>`);
  }
  out.push(wall(east), wall(south));
  out.push(D([at([plan.x + RIM / 2, plan.y + 8, TRAY_BASE + RIM_H]), at([plan.x + RIM / 2, plan.y + plan.d - 8, TRAY_BASE + RIM_H]), at([plan.x + plan.w - RIM / 2, plan.y + 8, TRAY_BASE + RIM_H]), at([plan.x + plan.w - RIM / 2, plan.y + plan.d - 8, TRAY_BASE + RIM_H])], { size: 0.4 }));
  // overflow mark: a small brass tab on the south wall, shown past 10 coins
  out.push(`<g class="desk-more" style="display:none">${S(k.slabOf({ x: cx - 6, y: plan.y + plan.d - RIM - 0.4, w: 12, d: RIM + 0.8, r: 0.8 }, TRAY_BASE + RIM_H, 1.2, P, 2), { tone: 'hi', lit: true })}</g>`);
  out.push('</g>');
  return out.join('');
}

// ---------------------------------------------------------------- vigil rail and label plate
function rail() {
  const out = [];
  out.push(S(k.slabOf(RAIL, 0, RAIL_H, P, 4, 0.5), { tone: 'mid' }));
  // ruler strip along the rail's front edge
  const strip = { x: RAIL.x + 4, y: RAIL.y + RAIL.d - 3.4, w: RAIL.w - 8, d: 3, r: 0.6 };
  out.push(S(k.slabOf(strip, RAIL_H, 0.5, P, 2), { tone: 'lo', crease: 'none' }));
  const ticks = k.topTicks(strip.x + 3, strip.x + strip.w - 3, 5, 5, strip.y + 0.3, RAIL_H + 0.5, [1.2, 2.4], P);
  out.push(L(ticks.minor, { tone: 'lo' }), L(ticks.major, { tone: 'mid' }));
  for (let i = 0; i < PEGS; i++) out.push(L(k.ring(PEG_X(i), PEG_Y - 1.4, 2.4, RAIL_H, P, 16), { tone: 'lo' }));
  out.push(D([at([RAIL.x + 6, PEG_Y - 1.4, RAIL_H]), at([RAIL.x + RAIL.w - 6, PEG_Y - 1.4, RAIL_H])], { size: 0.45 }));
  for (let i = 0; i < PEGS; i++) {
    const x = PEG_X(i), y = PEG_Y - 1.4;
    const peg = S(k.cylinder(x, y, 2, RAIL_H, 7, P, 20, 0.3), { tone: 'hi', crease: 'lo' })
      + S(k.cylinder(x, y, 2.9, RAIL_H + 7, 1.6, P, 24, 0.3), { tone: 'hi', crease: 'lo' });
    out.push(`<g class="desk-peg" data-peg="${i}" style="display:none">${peg}</g>`);
  }
  return out.join('');
}

function label() {
  const out = [];
  out.push(S(k.slabOf(LABEL, 0, 0.8, P, 4), { tone: 'lo' }));
  out.push(L(k.planOutline(k.insetPlan(LABEL, 1.6), 0.8, P), { tone: 'faint' }));
  out.push(k.faceTextSvg(k.topMatrix([LABEL.x + 5, LABEL.y + 7], 0.8, P, 'x'), 'LEDGER', { size: 4.2, tone: 'mid' }));
  for (const [y, w] of [[10, 52], [12.4, 38]]) out.push(L(k.lineOnTop([LABEL.x + 5, LABEL.y + y], [LABEL.x + 5 + w, LABEL.y + y], 0.8, P), { tone: 'faint', free: true }));
  out.push(D([at([LABEL.x + 2.6, LABEL.y + LABEL.d / 2, 0.8]), at([LABEL.x + LABEL.w - 2.6, LABEL.y + LABEL.d / 2, 0.8])], { size: 0.45 }));
  return out.join('');
}

// ---------------------------------------------------------------- assemble, back to front
const items = [
  { at: [SHELF.x + SHELF.w / 2, SHELF.y, 0], svg: shelf() },
  ...Array.from({ length: CANDLES }, (_, i) => ({ at: [CANDLE_X(i), CANDLE_Y, 0], svg: candle(i) })),
  { at: [WELL[0], WELL[1], 0], svg: inkwell() },
  ...TRAY_X.map((x, t) => ({ at: [x + TRAY_W / 2, TRAY_Y + TRAY_D / 2, 0], svg: tray(t) })),
  { at: [RAIL.x + RAIL.w / 2, RAIL.y + RAIL.d / 2, 0], svg: rail() },
  { at: [LABEL.x + LABEL.w / 2, LABEL.y + LABEL.d / 2, 0], svg: label() },
];
// shelf first (it sits behind everything), then by depth
const [shelfItem, ...rest] = items;
rest.sort((a, b) => depth(a.at) - depth(b.at));

const svg = k.figureSvg({
  width: WIDTH,
  height: HEIGHT,
  className: 'desk-svg',
  label: 'A counting board for the day. Three trays hold one coin for each task: sworn, underway and enacted. Eight candles on the back shelf stand for the daily rites and burn once a rite is done. Pegs in the front rail count the vigils kept.',
  body: [board(), shelfItem.svg, ...rest.map((r) => r.svg)],
});

const plate = k.plateHtml({
  fig: 'Fig. I',
  title: 'The counting board',
  hint: 'Live · tap a tray',
  readout: '',
  body: `<div class="desk-stage">${svg}</div>`,
});

// ---------------------------------------------------------------- live script (Safari 12 safe)
const live = `/* Built by tools/ledger-desk/build.mjs. Do not edit by hand. Drawing kit: Anatomy (MIT). */
(function () {
  var host = document.getElementById('ledger-desk');
  if (!host) return;
  host.innerHTML = ${JSON.stringify(plate)};
  var RISE = ${rise.toFixed(4)};
  var COINS = ${COINS}, PEGS = ${PEGS};
  var HABITS = ['coffee', 'skincare', 'jobs', 'projects', 'nutrition', 'workout', 'salesforce', 'ritual'];
  var DONE = ['completed', 'active', 'active-nutrition', 'active-workout', 'active-salesforce', 'active-ritual'];
  var COLS = ['not-started', 'doing', 'done'];
  var still = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  var readout = host.querySelector('[data-readout]');
  var trays = [].slice.call(host.querySelectorAll('.desk-tray'));
  var candles = [].slice.call(host.querySelectorAll('.desk-candle'));
  var pegs = [].slice.call(host.querySelectorAll('.desk-peg'));
  var shown = [0, 0, 0], falling = [];
  var frame = 0, last = 0;

  function num(id) { var el = document.getElementById(id); var n = el ? parseInt(el.textContent, 10) : 0; return isNaN(n) ? 0 : n; }
  function isDone(id) {
    var el = document.getElementById('habit-' + id);
    if (!el) return false;
    for (var i = 0; i < DONE.length; i++) if (el.classList.contains(DONE[i])) return true;
    return false;
  }

  function tick(now) {
    var dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;
    var moving = false;
    for (var i = 0; i < falling.length; i++) {
      var f = falling[i];
      if (f.z === 0 && f.v === 0) continue;
      f.v -= 900 * dt; f.z += f.v * dt;
      if (f.z <= 0) { f.z = 0; f.v = -f.v * 0.28; if (f.v < 30) f.v = 0; }
      if (f.z !== 0 || f.v !== 0) moving = true;
      f.el.setAttribute('transform', 'translate(0 ' + (-f.z * RISE).toFixed(2) + ')');
    }
    falling = falling.filter(function (f) { return f.z !== 0 || f.v !== 0; });
    frame = moving ? requestAnimationFrame(tick) : 0;
  }

  function sync() {
    var counts = COLS.map(function (c) { return num('count-' + c); });
    trays.forEach(function (tray, t) {
      var n = Math.min(counts[t], COINS);
      var coins = tray.querySelectorAll('.desk-coin');
      for (var i = 0; i < COINS; i++) {
        var on = i < n;
        coins[i].style.display = on ? '' : 'none';
        if (on && i >= shown[t] && !still.matches && document.visibilityState !== 'hidden') {
          var drop = { el: coins[i], z: 34 + (i - shown[t]) * 10, v: 0 };
          coins[i].setAttribute('transform', 'translate(0 ' + (-drop.z * RISE).toFixed(2) + ')');
          falling.push(drop);
        }
        if (!on) coins[i].removeAttribute('transform');
      }
      shown[t] = n;
      tray.querySelector('.desk-more').style.display = counts[t] > COINS ? '' : 'none';
      tray.setAttribute('aria-label', ['Sworn', 'Underway', 'Enacted'][t] + ' tray, ' + counts[t] + ' task' + (counts[t] === 1 ? '' : 's'));
    });
    var lit = 0;
    candles.forEach(function (c, i) { var on = isDone(HABITS[i]); if (on) lit++; c.classList.toggle('is-lit', on); });
    var vigils = num('pomodoro-count');
    pegs.forEach(function (p, i) { p.style.display = i < Math.min(vigils, PEGS) ? '' : 'none'; });
    var text = counts[0] + ' sworn · ' + counts[1] + ' underway · ' + counts[2] + ' enacted · ' + lit + '/8 rites · ' + vigils + (vigils === 1 ? ' vigil' : ' vigils');
    if (readout.textContent !== text) readout.textContent = text;
    if (falling.length && !frame) { last = 0; frame = requestAnimationFrame(tick); }
  }

  var queued = false;
  function soon() { if (queued) return; queued = true; requestAnimationFrame(function () { queued = false; sync(); }); }
  var app = document.getElementById('app') || document.body;
  new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) { if (!host.contains(list[i].target)) { soon(); return; } }
  }).observe(app, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });

  function open(t) {
    var status = COLS[t];
    var tab = document.querySelector('.kanban-tab-btn[data-status="' + status + '"]');
    if (tab && tab.offsetParent !== null) tab.click();
    var col = document.querySelector('.kanban-column[data-status="' + status + '"]');
    var console_ = document.getElementById('core-console');
    if (console_ && console_.scrollIntoView) console_.scrollIntoView({ behavior: still.matches ? 'auto' : 'smooth', block: 'start' });
    if (col) { col.classList.remove('desk-ping'); void col.offsetWidth; col.classList.add('desk-ping'); }
  }
  trays.forEach(function (tray, t) {
    tray.addEventListener('click', function () { open(t); });
    tray.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(t); } });
  });
  sync();
})();
`;
writeFileSync(join(ROOT, 'js', 'todo-desk.js'), live);

// ---------------------------------------------------------------- stylesheet: kit CSS in the ledger's crimson and gold
const css = `/* Built by tools/ledger-desk/build.mjs. Kit styles: Anatomy (MIT), re-toned to the Dragon's Ledger. */
${k.ISO_CSS.replace(/\.iso\[data-theme="light"\]\{[\s\S]*?\n\}/, '')}
.iso{
  --anatomy-page:#0a0608;--anatomy-card:#140a0c;--anatomy-text:#c4956a;--anatomy-strong:#f0e0c8;--anatomy-muted:#7a5040;
  --anatomy-paper:#140a0c;--anatomy-face:#3a2016;--anatomy-top:#3a1d17;
  --anatomy-shade-0:#190c0c;--anatomy-shade-1:#221110;--anatomy-shade-2:#2c1613;--anatomy-shade-3:#361b15;
  --anatomy-lit-top:#5a3a18;--anatomy-lit-shade:#3a2410;
  --anatomy-hi:#f0dcb4;--anatomy-mid:#a8714e;--anatomy-lo:#6e402e;--anatomy-faint:#4a2820;--anatomy-lit:#f0c060;
  --anatomy-halo:#030102;--anatomy-halo-opacity:.95;--anatomy-dot:#f0e0c8;
  --anatomy-mono:'Spectral SC','Spectral',Georgia,serif;
}
.desk-figure{width:100%;max-width:1080px;margin:0 auto 14px}
.desk-figure .iso-figure{margin:0}
.desk-figure .iso-plate{
  padding:40px 18px 38px;border-radius:var(--radius-lg,18px);
  background:radial-gradient(120% 90% at 50% 0%, rgba(196,48,32,.10), transparent 60%),var(--anatomy-card);
  box-shadow:0 0 0 1px rgba(180,60,30,.30),0 26px 60px rgba(0,0,0,.55);
}
.desk-figure .iso-plate::before{content:'';position:absolute;inset:7px;border:1px solid rgba(212,160,64,.10);border-radius:calc(var(--radius-lg,18px) - 6px);pointer-events:none}
.desk-figure .iso-plate-corners{inset:16px 22px}
.desk-figure .iso-plate-corner{font-size:12px;letter-spacing:.08em}
.desk-figure .iso-plate-corner[data-corner="fig"]{color:var(--accent-2,#d4a040)}
.desk-figure .iso-plate-corner[data-corner="readout"]{color:var(--anatomy-strong)}
.desk-svg{max-height:340px}
.desk-svg .desk-felt .iso-fill{fill:#2a0e0c}
.desk-svg .desk-ink{fill:#050203;stroke:var(--anatomy-lo);stroke-width:.6}
.desk-svg .desk-vane{fill:var(--anatomy-top);stroke:var(--anatomy-mid);stroke-width:.6;stroke-linejoin:round}
.desk-svg .desk-pool{fill:url(#desk-pool);opacity:0;transition:opacity .9s ease}
.desk-svg .desk-flame{opacity:0;transition:opacity .7s ease}
.desk-svg .desk-glow{fill:url(#desk-glow);mix-blend-mode:screen}
.desk-svg .desk-flame-body{fill:#e8902c;transform-box:fill-box;transform-origin:50% 88%;animation:desk-flicker 2.6s ease-in-out infinite;animation-delay:calc(var(--d) * -1)}
.desk-svg .desk-flame-core{fill:#fff1c4;transform-box:fill-box;transform-origin:50% 88%;animation:desk-flicker 2.6s ease-in-out infinite;animation-delay:calc(var(--d) * -1)}
.desk-svg .is-lit .desk-flame,.desk-svg .is-lit .desk-pool{opacity:1}
.desk-svg .is-lit .desk-wax .iso-top{fill:#5a3418}
@keyframes desk-flicker{0%,100%{transform:scale(1,1)}30%{transform:scale(.94,1.08)}55%{transform:scale(1.04,.95)}80%{transform:scale(.97,1.04)}}
.desk-tray{cursor:pointer;outline:none}
.desk-tray .iso-edge{transition:stroke .25s ease}
.desk-tray:hover .iso-edge,.desk-tray:focus-visible .iso-edge{stroke:var(--accent-2,#d4a040)}
.kanban-column.desk-ping{animation:desk-ping 1.2s ease-out}
@keyframes desk-ping{0%{box-shadow:0 0 0 0 rgba(212,160,64,.55)}100%{box-shadow:0 0 0 14px rgba(212,160,64,0)}}
@media (max-width:620px){
  .desk-figure .iso-plate{padding:34px 8px 40px}
  .desk-figure .iso-plate-corners{inset:12px 14px}
  .desk-figure .iso-plate-corner{font-size:10.5px}
  .desk-figure .iso-plate-corner[data-corner="hint"]{display:none}
  .desk-figure .iso-plate-corner[data-corner="readout"]{white-space:normal;text-align:right;max-width:100%;line-height:1.3}
}
@media (prefers-reduced-motion:reduce){.desk-svg .desk-flame-body,.desk-svg .desk-flame-core{animation:none}}
`;
writeFileSync(join(ROOT, 'css', 'todo-desk.css'), css);

// gradients the flames use, injected once into the svg
const defs = `<defs><radialGradient id="desk-glow"><stop offset="0" stop-color="#f0a040" stop-opacity=".55"/><stop offset=".4" stop-color="#c44820" stop-opacity=".16"/><stop offset="1" stop-color="#c43020" stop-opacity="0"/></radialGradient><radialGradient id="desk-pool"><stop offset="0" stop-color="#e8902c" stop-opacity=".22"/><stop offset="1" stop-color="#e8902c" stop-opacity="0"/></radialGradient></defs>`;
const withDefs = (s) => s.replace(/(<svg[^>]*>)/, `$1${defs}`);
writeFileSync(join(ROOT, 'js', 'todo-desk.js'), live.replace(JSON.stringify(plate), JSON.stringify(withDefs(plate))));

// ---------------------------------------------------------------- preview page (static, sample state) for checks
const sample = withDefs(plate);
const preview = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Counting board</title>
<link href="https://fonts.googleapis.com/css2?family=Spectral+SC:wght@500&display=swap" rel="stylesheet"><link rel="stylesheet" href="../../css/todo-desk.css">
<style>body{margin:0;background:#0a0608}.wrap{width:min(1080px,100% - 32px);margin:40px auto}
#count-not-started,#count-doing,#count-done,#pomodoro-count,.h{display:none}</style></head>
<body class="iso"><div id="app"><div class="wrap"><div class="desk-figure" id="ledger-desk"></div></div>
<span id="count-not-started">4</span><span id="count-doing">2</span><span id="count-done">7</span><span id="pomodoro-count">3</span>
<span class="h completed" id="habit-coffee"></span><span class="h" id="habit-skincare"></span><span class="h active" id="habit-jobs"></span><span class="h active" id="habit-projects"></span>
<span class="h" id="habit-nutrition"></span><span class="h active-workout" id="habit-workout"></span><span class="h" id="habit-salesforce"></span><span class="h" id="habit-ritual"></span></div>
<script src="../../js/todo-desk.js"></script></body></html>`;
writeFileSync(join(HERE, 'preview.html'), preview);
console.log('wrote js/todo-desk.js, css/todo-desk.css, tools/ledger-desk/preview.html', `(${(live.length / 1024).toFixed(0)} KB)`);
