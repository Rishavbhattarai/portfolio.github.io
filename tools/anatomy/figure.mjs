// Syllabus type case: the exam syllabus drawn as a printer's type case on feet.
// One row per exam section, one compartment per topic. A block standing in a
// compartment is how far that topic has got: full height when done, shorter
// for a 1-5 self-rating, a low stub when only practised, nothing when not
// started. The gauge bar at the left end of each row is the section's share of
// the exam. Pure: takes the kit `k` and a model, returns markup and the cells.
//
// model = { sections: [{ name, weight, topics: [{ id, name, status, rating }] }] }
// status: "done" | "rated" | "started" | "none"

export const CASE = {
  CELL: 16,      // compartment pitch along x (topics)
  ROW: 18,       // row pitch along y (sections)
  GAUGE: 28,     // width of the weight gauge at each row's left end
  WALL: 1.6,     // divider thickness
  RIM: 6,        // outer wall height
  DIV: 3.2,      // inner divider height
  FLOOR: 0,      // compartment floor height
  FULL: 15,      // height of a done block
  BASE_H: 7,
  FOOT_H: 4,
  MARGIN: 9,
};

export function blockHeight(topic) {
  const C = CASE;
  if (!topic) return 0;
  if (topic.status === "done") return C.FULL;
  if (topic.status === "rated") return 3 + (Math.max(1, Math.min(5, topic.rating || 1)) / 5) * (C.FULL - 5);
  if (topic.status === "started") return 2.2;
  return 0;
}

export function layout(model) {
  const C = CASE;
  const rows = model.sections.length;
  const cols = Math.max(1, ...model.sections.map((s) => s.topics.length));
  const inner = { x: 0, y: 0, w: C.GAUGE + cols * C.CELL, d: rows * C.ROW };
  const tray = { x: inner.x - C.WALL, y: inner.y - C.WALL, w: inner.w + 2 * C.WALL, d: inner.d + 2 * C.WALL, r: 2 };
  const base = { x: tray.x - C.MARGIN, y: tray.y - C.MARGIN, w: tray.w + 2 * C.MARGIN, d: tray.d + 2 * C.MARGIN + 12, r: 6 };
  return { rows, cols, inner, tray, base };
}

export function projectionFor(k, model, width, height) {
  const C = CASE;
  const L = layout(model);
  return k.fitProjection(
    [...k.boxCorners(L.base, -C.BASE_H - C.FOOT_H, 0), ...k.boxCorners(L.tray, 0, C.FULL + 1)],
    width, height, { pad: 22, azimuth: 52, elevation: 34 },
  );
}

// Plan of one compartment's floor (row i, col j; j = -1 is the gauge)
export function cellPlan(i, j) {
  const C = CASE;
  const x = j < 0 ? 0 : C.GAUGE + j * C.CELL;
  const w = j < 0 ? C.GAUGE : C.CELL;
  return { x: x + C.WALL / 2, y: i * C.ROW + C.WALL / 2, w: w - C.WALL, d: C.ROW - C.WALL, r: 0.8 };
}
export const blockPlan = (i, j) => k_inset(cellPlan(i, j), 2.2);
function k_inset(p, by) { return { x: p.x + by, y: p.y + by, w: p.w - 2 * by, d: p.d - 2 * by, r: Math.max(0.6, p.r) }; }

export function blockSvg(k, P, i, j, h, { lit = false, status = "none" } = {}) {
  if (h <= 0.05) return "";
  const plan = blockPlan(i, j);
  const tone = status === "done" ? "hi" : status === "rated" ? "mid" : "lo";
  const out = [k.solidSvg(k.slabOf(plan, 0, h, P, 3, h > 3 ? 0.5 : 0), { tone, crease: "lo", lit })];
  if (h > 3) out.push(k.lineSvg(k.planOutline(k.insetPlan(plan, 1.6), h, P, 3), { tone: lit ? "hi" : "faint" }));
  if (status === "done") {
    // the face of a cast type: a small raised square on the block's top
    const face = k.insetPlan(plan, 3.4);
    out.push(k.solidSvg(k.slabOf(face, h, 0.8, P, 2), { tone: lit ? "hi" : "mid", crease: "none", lit }));
  }
  return out.join("");
}

export function drawCase(k, model, P) {
  const C = CASE;
  const L = layout(model);
  const S = (paths, style) => k.solidSvg(paths, style);
  const Ln = (d, style) => k.lineSvg(d, style);
  const D = (pts, style) => k.dotsSvg(pts, style);
  const at = (p) => k.iso(p, P);
  const depth = (x, y, z = 0) => k.depthOf([x, y, z], P);
  const out = [];

  // ---- base: halo, feet, plate, groove, screws, ruler strip, label plate
  out.push(`<path class="iso-halo" d="${k.haloOf(L.base, -C.BASE_H - C.FOOT_H, C.BASE_H, P)}"/>`);
  const feet = k.corners(L.base, 12).sort((a, b) => depth(a[0], a[1]) - depth(b[0], b[1]));
  for (const [x, y] of feet) {
    out.push(S(k.cylinder(x, y, 6, -C.BASE_H - C.FOOT_H, 1.4, P, 24), { tone: "lo" }));
    out.push(S(k.cylinder(x, y, 4.6, -C.BASE_H - C.FOOT_H + 1.4, C.FOOT_H - 1.4, P, 24), { tone: "mid" }));
  }
  out.push(S(k.slabOf(L.base, -C.BASE_H, C.BASE_H, P, 8, 1.2), { tone: "mid" }));
  out.push(Ln(k.planOutline(k.insetPlan(L.base, 4), 0, P, 8), { tone: "lo" }));
  const screws = k.corners(L.base, 8);
  out.push(Ln(screws.map(([x, y]) => k.ring(x, y, 2, 0, P, 16)).join(""), { tone: "lo" }));
  out.push(D(screws.map(([x, y]) => at([x, y, 0])), { size: 0.5 }));
  // ruler strip along the front edge, one major tick per compartment
  const strip = { x: L.tray.x + C.GAUGE, y: L.tray.y + L.tray.d + 3.5, w: L.cols * C.CELL + C.WALL, d: 6, r: 1 };
  out.push(S(k.slabOf(strip, 0, 0.6, P, 3), { tone: "lo", crease: "none" }));
  const ticks = k.topTicks(strip.x + C.WALL / 2, strip.x + strip.w - C.WALL / 2 + 0.01, C.CELL / 4, 4, strip.y + 0.6, 0.6, [1.6, 3.2], P);
  out.push(Ln(ticks.minor, { tone: "lo" }), Ln(ticks.major, { tone: "mid" }));
  // label plate with three rule lines, screwed to the base under the gauge column
  const label = { x: L.tray.x + 1, y: L.tray.y + L.tray.d + 2.5, w: C.GAUGE - 4, d: 8, r: 1 };
  out.push(S(k.slabOf(label, 0, 0.8, P, 3, 0.3), { tone: "mid", crease: "none" }));
  out.push(D([at([label.x + 1.6, label.y + label.d / 2, 0.8]), at([label.x + label.w - 1.6, label.y + label.d / 2, 0.8])], { size: 0.4 }));
  [2.4, 4, 5.6].forEach((dy, n) => out.push(Ln(k.lineOnTop([label.x + 3.4, label.y + dy], [label.x + label.w - (n === 2 ? 9 : 3.4), label.y + dy], 0.8, P), { tone: "lo", free: true })));
  // tray floor
  out.push(S(k.slabOf(L.tray, 0, 1, P, 4, 0.4), { tone: "lo" }));

  // ---- the grid: each slot paints its back edges, then its block; the nearest
  // row and column add their front edges, so nearer walls cover farther blocks.
  const slots = [];
  for (let i = 0; i < L.rows; i++) for (let j = -1; j < L.cols; j++) {
    const p = cellPlan(i, j);
    slots.push({ i, j, key: depth(p.x + p.w / 2, p.y + p.d / 2) });
  }
  slots.sort((a, b) => a.key - b.key);
  const cells = [];
  const maxW = Math.max(1, ...model.sections.map((s) => s.weight || 0));
  for (const { i, j } of slots) {
    const sec = model.sections[i];
    const x0 = j < 0 ? 0 : C.GAUGE + j * C.CELL, x1 = j < 0 ? C.GAUGE : x0 + C.CELL;
    const y0 = i * C.ROW, y1 = y0 + C.ROW;
    const wallX = (x, h, tone = "mid") => S(k.slabOf({ x: x - C.WALL / 2, y: y0 - C.WALL / 2, w: C.WALL, d: C.ROW + C.WALL, r: 0.3 }, 1, h - 1, P, 2), { tone, crease: "none" });
    const wallY = (y, h, tone = "mid") => S(k.slabOf({ x: x0 - C.WALL / 2, y: y - C.WALL / 2, w: x1 - x0 + C.WALL, d: C.WALL, r: 0.3 }, 1, h - 1, P, 2), { tone, crease: "none" });
    const g = [];
    // back edges: the row wall behind (outer rim on the first row), the divider to the left
    g.push(wallY(y0, i === 0 ? C.RIM : C.DIV));
    const filled = j < sec.topics.length;
    g.push(wallX(x0, j === -1 ? C.RIM : j === 0 ? C.DIV + 1 : filled ? C.DIV : 1.6));
    const plan = cellPlan(i, j);
    if (j < 0) {
      // weight gauge: a recessed track with a bar as long as the section's share
      const trackPlan = { x: plan.x + 2, y: plan.y + plan.d / 2 - 2.2, w: plan.w - 4, d: 4.4, r: 1 };
      g.push(Ln(k.planOutline(trackPlan, 1, P, 3), { tone: "lo" }));
      const len = Math.max(1.5, (trackPlan.w - 1.6) * (sec.weight || 0) / maxW);
      g.push(S(k.slabOf({ x: trackPlan.x + 0.8, y: trackPlan.y + 0.8, w: len, d: trackPlan.d - 1.6, r: 0.6 }, 1, 1.6, P, 2), { tone: "mid", crease: "none" }));
      g.push(D([at([plan.x + 1.4, plan.y + 1.6, 1]), at([plan.x + 1.4, plan.y + plan.d - 1.6, 1])], { size: 0.35, tone: "lo" }));
    } else if (filled) {
      const t = sec.topics[j];
      g.push(Ln(k.planOutline(k.insetPlan(plan, 1), 1, P, 3), { tone: "faint" }));
      const h = blockHeight(t);
      g.push(`<g data-block="${i}:${j}">${blockSvg(k, P, i, j, h, { status: t.status })}</g>`);
      cells.push({ i, j, topic: t, section: sec, h });
    } else {
      // an unused slot is filled flush with the dividers by a blank spacer
      const blank = k.insetPlan(plan, -C.WALL / 2 + 0.05);
      g.push(S(k.slabOf(blank, 1, C.DIV - 1, P, 2), { tone: "lo", crease: "none" }));
      g.push(D([at([plan.x + plan.w / 2, plan.y + plan.d / 2, C.DIV])], { size: 0.35, tone: "lo" }));
    }
    // front edges for the nearest row and the right-hand end of every row
    if (i === L.rows - 1) g.push(wallY(y1, C.RIM));
    if (j === L.cols - 1) g.push(wallX(x1, C.RIM));
    out.push(g.join(""));
  }
  // rim screws on the outer walls' top corners
  const rimTop = [[L.tray.x + 2, L.tray.y + 0.8], [L.tray.x + L.tray.w - 2, L.tray.y + 0.8], [L.tray.x + L.tray.w - 0.8, L.tray.y + L.tray.d - 2], [L.tray.x + 0.8, L.tray.y + L.tray.d - 2]];
  out.push(D(rimTop.map(([x, y]) => at([x, y, C.RIM])), { size: 0.4, tone: "mid" }));
  return { svg: out.join(""), cells, layout: L };
}

// Hit areas: the screen hull of each topic's column, nearest last
export function hitSvg(k, P, cells) {
  const C = CASE;
  return [...cells]
    .sort((a, b) => k.depthOf([cellPlan(a.i, a.j).x, cellPlan(a.i, a.j).y, 0], P) - k.depthOf([cellPlan(b.i, b.j).x, cellPlan(b.i, b.j).y, 0], P))
    .map((c) => `<path class="sa-hit" data-cell="${c.i}:${c.j}" d="${k.slabOf(cellPlan(c.i, c.j), 0, Math.max(C.DIV, c.h), P, 2).fill}"/>`)
    .join("");
}
