'use strict';

const W = 1080, H = 1920, CX = 540, CY = 960;
const R_INNER = 235, BALL_R = 17;
const GAP_WIDTH = 78 * Math.PI / 180;
const RING_SPACING = 15, LINE_WIDTH = 5.5, VIS_R = 1150;
const FPS = 60, SUBSTEPS = 4, GRAV = 900;
const TAU = Math.PI * 2;
const LANE = 30 * Math.PI / 180;
const MIN_SEP = 52 * Math.PI / 180;
const DRIFT = 0.15, NAT_OMEGA = 1.1;
const DEG = Math.PI / 180;
const FADE_OUT = 1.2;

function wrapPi(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

function sanitizeDrops(list, duration) {
  const a = [];
  for (const d of list) {
    let s = Math.max(0, Math.min(d.start, d.end));
    let e = Math.min(duration, Math.max(d.start, d.end));
    if (e - s > 0.01) a.push({ start: s, end: e });
  }
  a.sort((p, q) => p.start - q.start);
  const out = [];
  for (const d of a) {
    const l = out[out.length - 1];
    if (l && d.start <= l.end) l.end = Math.max(l.end, d.end);
    else out.push({ start: d.start, end: d.end });
  }
  return out;
}

/* ---------- Step 2 helpers: per-group corridor planner ---------- */
const TRAP_SEP = 60 * DEG, DROP_SEP = 105 * DEG, SEP_MARGIN = 5 * DEG;
const DP_PASSES = [
  [1.3 * Math.PI, 0.1, 4.5],
  [2.5 * Math.PI, -0.3, 8],
  [4 * Math.PI, -3, 14],
  [8 * Math.PI, -1e9, 1e9]
];

function dpSolve(nodes, natAt, natW, pass) {
  const win = pass[0], vmin = pass[1], vmax = pass[2];
  const n = nodes.length;
  const cand = [[nodes[0].p]], cost = [[0]], back = [[-1]];
  for (let i = 1; i < n; i++) {
    const nd = nodes[i], nat = natAt(nd.t);
    let cs = [];
    if (nd.fixed) cs.push(nd.p);
    else if (nd.s === 0) { for (const o of [-0.6, -0.3, 0, 0.3, 0.6]) cs.push(nat + o); }
    else {
      const lo0 = nd.s + SEP_MARGIN, w = TAU - 2 * lo0;
      const m0 = Math.floor((nat - win - nd.th - TAU) / TAU), m1 = Math.ceil((nat + win - nd.th) / TAU);
      for (let m = m0; m <= m1; m++) {
        const lo = nd.th + lo0 + TAU * m, hi = lo + w;
        if (hi < nat - win || lo > nat + win) continue;
        for (let j = 0; j <= 8; j++) cs.push(lo + w * j / 8);
        cs.push(Math.min(hi, Math.max(lo, nat)));
      }
    }
    const dt = Math.max(nd.t - nodes[i - 1].t, 1e-4);
    const pc = cand[i - 1], pk = cost[i - 1];
    const cc = [], ck = [], cb = [];
    for (const c of cs) {
      let best = Infinity, bk = -1;
      for (let k = 0; k < pc.length; k++) {
        if (pk[k] === Infinity) continue;
        const v = (c - pc[k]) / dt;
        if (v < vmin || v > vmax) continue;
        const e = pk[k] + (v - natW) * (v - natW) * dt + 0.05 * (c - nat) * (c - nat) * dt;
        if (e < best) { best = e; bk = k; }
      }
      cc.push(c); ck.push(best); cb.push(bk);
    }
    cand.push(cc); cost.push(ck); back.push(cb);
  }
  let bi = -1, bc = Infinity;
  for (let k = 0; k < cost[n - 1].length; k++) if (cost[n - 1][k] < bc) { bc = cost[n - 1][k]; bi = k; }
  if (bi < 0) return null;
  const out = new Array(n);
  for (let i = n - 1; i >= 0; i--) { out[i] = cand[i][bi]; bi = back[i][bi]; }
  return out;
}

function planGroup(T0, P0, V0, cons, endT, endTh) {
  const hasEnd = endT !== null;
  const nodes = [{ t: T0, fixed: true, p: P0 }];
  let lastT = T0;
  const stop = hasEnd ? endT - 0.003 : Infinity;
  for (const c of cons) {
    if (c.t <= lastT + 0.003 || c.t >= stop) continue;
    while (c.t - lastT > 0.9) { lastT += 0.7; nodes.push({ t: lastT, s: 0 }); }
    nodes.push(c); lastT = c.t;
  }
  if (hasEnd) {
    while (endT - lastT > 0.9) { lastT += 0.7; nodes.push({ t: lastT, s: 0 }); }
    nodes.push({ t: endT, fixed: true, p: 0 });
  } else nodes.push({ t: lastT + 0.7, s: 0 });
  const n = nodes.length - 1;
  let P = null, natAt = null;
  for (const pass of DP_PASSES) {
    let natW = NAT_OMEGA;
    if (hasEnd) {
      const dur = Math.max(endT - T0, 1e-3);
      const lowT = P0 + pass[1] * dur, highT = P0 + pass[2] * dur;
      const want = P0 + NAT_OMEGA * dur;
      const c2 = endTh + TAU * Math.ceil((lowT - endTh) / TAU);
      let tgt = null;
      for (let c = c2, k = 0; c <= highT + 1e-9 && k < 60; c += TAU, k++) {
        if (tgt === null || Math.abs(c - want) < Math.abs(tgt - want)) tgt = c;
      }
      if (tgt === null) {
        const c1 = c2 - TAU;
        tgt = (c1 >= P0 && lowT - c1 < c2 - highT) ? c1 : c2;
      }
      nodes[n].p = tgt;
      natW = (tgt - P0) / dur;
    }
    const nw = natW, p0 = P0, t0 = T0;
    natAt = tt => p0 + nw * (tt - t0);
    P = dpSolve(nodes, natAt, natW, pass);
    if (P) break;
  }
  if (!P) P = nodes.map(q => (q.fixed ? q.p : natAt(q.t)));
  const T = nodes.map(q => q.t);
  const M = new Array(n + 1);
  M[0] = V0;
  for (let i = 1; i < n; i++) {
    const h0 = T[i] - T[i - 1], h1 = T[i + 1] - T[i];
    const s0 = (P[i] - P[i - 1]) / h0, s1 = (P[i + 1] - P[i]) / h1;
    if (s0 * s1 > 0) {
      const w1 = 2 * h1 + h0, w2 = h1 + 2 * h0;
      M[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
    } else M[i] = Math.max(s0, s1, 0);
  }
  M[n] = hasEnd ? DRIFT : (P[n] - P[n - 1]) / (T[n] - T[n - 1]);
  return { T, P, M, V0 };
}

function groupAng(g, t) {
  const n = g.T.length - 1;
  if (t <= g.T[0]) return g.P[0] + g.V0 * (t - g.T[0]);
  if (t >= g.T[n]) return g.P[n] + g.M[n] * (t - g.T[n]);
  let lo = 0, hi = n;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (g.T[m] <= t) lo = m; else hi = m; }
  const h = g.T[hi] - g.T[lo], u = (t - g.T[lo]) / h, u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * g.P[lo] + (u3 - 2 * u2 + u) * h * g.M[lo] +
    (-2 * u3 + 3 * u2) * g.P[hi] + (u3 - u2) * h * g.M[hi];
}

/* ---------- Bake ---------- */
function bakeSimulation(opts) {
  const duration = Math.max(1, opts.duration);
  const N = Math.max(1, Math.floor(opts.N || 2000));
  const speed = opts.speed || 1;
  const drops = sanitizeDrops(opts.drops || [], duration);
  const frames = Math.ceil(duration * FPS) + 1;
  const h = 1 / (FPS * SUBSTEPS);
  const rMax = R_INNER - BALL_R;
  const minS = 300 * speed, maxS = 1000 * speed;

  const bx = new Float32Array(frames), by = new Float32Array(frames);
  const hits = [], escapes = [];

  const wantOpen = t => {
    for (let i = 0; i < drops.length; i++) if (t >= drops[i].start && t < drops[i].end) return true;
    return false;
  };
  const headAt = (e, tt) => {
    if (tt <= e.tExit) return e.startIdx;
    return Math.min(e.endIdx, e.startIdx + e.rings * (tt - e.tExit) / (e.tEndM - e.tExit));
  };

  let x = 0, y = -90, vx = 380 * speed, vy = -120 * speed;
  let t = 0, esc = false, cur = null, finalDone = false, meltedIdx = 0, lastBlk = -1, calIdx = 0, calNext = 0;
  const LEAD = 3.0, EARLY = 0.03;

  const calibrate = j => {
    const ds = drops[j].start;
    const trial = sc => {
      let X = x, Y = y, VX = vx * sc, VY = vy * sc, T = t;
      while (T < ds + 0.25) {
        VY += GRAV * h; X += VX * h; Y += VY * h; T += h;
        const R = Math.hypot(X, Y) || 1e-6;
        if (R >= rMax && (X * VX + Y * VY) / R > 0) {
          if (T >= ds - EARLY) return T - ds;
          const nx = X / R, ny = Y / R, vn = VX * nx + VY * ny;
          VX -= 2 * vn * nx; VY -= 2 * vn * ny;
          const rr = Math.max(0, 2 * rMax - R);
          X = nx * rr; Y = ny * rr;
        }
        const sp = Math.hypot(VX, VY);
        if (sp < minS && sp > 1e-6) { const k = minS / sp; VX *= k; VY *= k; }
        else if (sp > maxS) { const k = maxS / sp; VX *= k; VY *= k; }
      }
      return Infinity;
    };
    let bestSc = 1, bestOff = Infinity;
    for (let k = 0; k <= 30; k++) {
      for (const sg of (k === 0 ? [0] : [1, -1])) {
        const sc = 1 + 0.004 * k * sg;
        const off = Math.abs(trial(sc));
        if (off < bestOff) { bestOff = off; bestSc = sc; }
      }
      if (bestOff <= 0.012) break;
    }
    return { sc: bestSc, off: bestOff };
  };

  const circBounce = (radius, record) => {
    const r = Math.hypot(x, y) || 1e-6;
    const nx = x / r, ny = y / r;
    const vn = vx * nx + vy * ny;
    if (vn <= 0) return;
    vx -= 2 * vn * nx; vy -= 2 * vn * ny;
    const rr = Math.max(0, 2 * radius - r);
    x = nx * rr; y = ny * rr;
    if (record) hits.push({ t, th: Math.atan2(ny, nx), x: CX + nx * R_INNER, y: CY + ny * R_INNER, blk: false });
  };

  for (let f = 0; f < frames; f++) {
    bx[f] = CX + x; by[f] = CY + y;
    for (let s = 0; s < SUBSTEPS; s++) {
      while (calIdx < drops.length && drops[calIdx].end <= t) calIdx++;
      if (!esc && !finalDone && calIdx < drops.length) {
        const dd = drops[calIdx];
        if (t >= dd.start - LEAD && t < dd.start - EARLY && t >= calNext) {
          const c = calibrate(calIdx);
          if (c.off <= 0.03) { vx *= c.sc; vy *= c.sc; calIdx++; }
          else if (t < dd.start - 1.0) calNext = t + 0.5;
          else { vx *= c.sc; vy *= c.sc; calIdx++; }
        }
      }
      if (!finalDone && (!esc || cur.inTrap)) {
        vy += GRAV * h;
        x += vx * h; y += vy * h;
        t += h;
        const r = Math.hypot(x, y) || 1e-6;
        if (!esc) {
          if (r >= rMax && (x * vx + y * vy) / r > 0) {
            const di = drops.findIndex(d => t >= d.start - EARLY && t < d.end);
            if (di >= 0 && N - meltedIdx > 0) {
              const remaining = N - meltedIdx;
              let sumLen = 0;
              for (let j = di; j < drops.length; j++) sumLen += drops[j].end - drops[j].start;
              const len = drops[di].end - drops[di].start;
              const rings = di === drops.length - 1 ? remaining
                : Math.max(1, Math.min(remaining, Math.round(remaining * len / sumLen)));
              const tEndM = Math.max(drops[di].end, t + 0.25);
              const th0 = Math.atan2(y, x);
              const vr0 = Math.max(200 * speed, (x * vx + y * vy) / r);
              const w0 = Math.max(DRIFT - 1.2, Math.min(DRIFT + 1.2, (x * vy - y * vx) / (r * r)));
              cur = {
                tExit: t, thExit: th0, tReturn: null, thReturn: 0,
                startIdx: meltedIdx, rings, endIdx: meltedIdx + rings, tEndM,
                rate: rings * RING_SPACING / (tEndM - t), final: meltedIdx + rings >= N,
                r, vr: vr0, th: th0, w: w0, rebounded: false, inTrap: false
              };
              esc = true;
              escapes.push(cur);
            } else circBounce(rMax, true);
          }
        } else {
          if (r >= rMax && (x * vx + y * vy) / r > 0) circBounce(rMax, true);
          if (t >= cur.tEndM) {
            esc = false;
            cur.tReturn = t;
            cur.thReturn = Math.atan2(y, x);
            meltedIdx = cur.endIdx;
            cur = null;
          }
        }
        if (!esc || cur.inTrap) {
          const sp = Math.hypot(vx, vy);
          if (sp < minS && sp > 1e-6) { const k = minS / sp; vx *= k; vy *= k; }
          else if (sp > maxS) { const k = maxS / sp; vx *= k; vy *= k; }
        }
      } else if (esc) {
        t += h;
        const cc = cur.thExit + DRIFT * (t - cur.tExit);
        const err = wrapPi(cur.th - cc), wRel = cur.w - DRIFT;
        cur.w += (-20 * wRel - 100 * err) * h;
        cur.th += cur.w * h;
        if (!cur.rebounded) {
          const wantVr = Math.max(0, (380 - cur.r) * 2.6);
          cur.vr += (wantVr - cur.vr) * (1 - Math.exp(-8 * h));
          cur.r += cur.vr * h;
          if (!cur.final) {
            const rb = R_INNER + (cur.endIdx - headAt(cur, t)) * RING_SPACING;
            const lim = rb - LINE_WIDTH / 2 - BALL_R;
            if (cur.r >= lim) {
              cur.r = lim;
              cur.rebounded = true;
              cur.vr = -Math.max(400 * speed, cur.rate * 1.08);
              const cs = Math.cos(cur.th), sn = Math.sin(cur.th);
              hits.push({ t, th: cur.th, x: CX + cs * rb, y: CY + sn * rb, blk: true });
            }
          } else if (t >= cur.tEndM) {
            esc = false;
            cur.tReturn = t;
            cur.thReturn = cur.th;
            meltedIdx = cur.endIdx;
            finalDone = true;
            cur = null;
          }
        } else {
          cur.r += cur.vr * h;
          const rb = R_INNER + (cur.endIdx - headAt(cur, t)) * RING_SPACING;
          const lim = rb - LINE_WIDTH / 2 - BALL_R;
          if (cur.r > lim) cur.r = lim;
          if (cur.r < rMax - 2) {
            cur.inTrap = true;
            const cs = Math.cos(cur.th), sn = Math.sin(cur.th);
            x = cur.r * cs; y = cur.r * sn;
            const vIn = -Math.min(maxS * 0.85, Math.max(minS * 1.1, Math.abs(cur.vr)));
            const vTan = cur.r * cur.w;
            vx = vIn * cs - vTan * sn;
            vy = vIn * sn + vTan * cs;
            if (t >= cur.tEndM) {
              esc = false;
              cur.tReturn = t;
              cur.thReturn = cur.th;
              meltedIdx = cur.endIdx;
              cur = null;
            }
          }
        }
        if (esc && !cur.inTrap) {
          const cs = Math.cos(cur.th), sn = Math.sin(cur.th);
          x = cur.r * cs; y = cur.r * sn;
          vx = cur.vr * cs - cur.r * cur.w * sn;
          vy = cur.vr * sn + cur.r * cur.w * cs;
        }
      } else {
        x += vx * h; y += vy * h;
        t += h;
      }
    }
  }
  if (cur) cur.tReturn = duration + 1;

  const G = escapes.length + 1;
  const groups = [];
  for (let g = 0; g < G; g++) {
    const pe = g > 0 ? escapes[g - 1] : null, ne = g < escapes.length ? escapes[g] : null;
    const T0 = pe ? pe.tExit : 0, P0 = pe ? pe.thExit + Math.PI : 0, V0 = pe ? DRIFT : NAT_OMEGA;
    const cons = [];
    if (pe) {
      for (let tt = T0 + 0.15; tt < pe.tReturn - 0.001 && tt < duration + 1; tt += 0.15)
        cons.push({ t: tt, th: pe.thExit + DRIFT * (tt - pe.tExit), s: DROP_SEP });
    }
    const tA = pe ? pe.tReturn : 0, tB = ne ? ne.tExit : Infinity;
    for (const q of hits) if (!q.blk && q.t >= tA && q.t < tB) cons.push({ t: q.t, th: q.th, s: TRAP_SEP });
    cons.sort((a, b) => a.t - b.t);
    let endP = null;
    if (ne) {
      const k = Math.round((P0 + NAT_OMEGA * (ne.tExit - T0) - ne.thExit) / TAU);
      endP = ne.thExit + TAU * k;
      while (endP < P0) endP += TAU;
    }
    groups.push(planGroup(T0, P0, V0, cons, ne ? ne.tExit : null, endP));
  }

  const last = escapes.length ? escapes[escapes.length - 1] : null;
  const finish = last && last.final ? last.tReturn : Infinity;

  const psiArr = new Float64Array(frames * 3);
  const headArr = new Float64Array(frames);
  const countArr = new Int32Array(frames);
  const escArr = new Uint8Array(frames);
  const actArr = new Int32Array(frames);
  for (let f = 0; f < frames; f++) {
    const tf = f / FPS;
    let hd = 0, active = 0, returned = 0;
    for (const e of escapes) {
      if (tf >= e.tReturn) { hd = e.endIdx; returned++; }
      else if (tf > e.tExit) { hd = headAt(e, tf); active = 1; break; }
      else { hd = e.startIdx; break; }
    }
    escArr[f] = active;
    actArr[f] = returned;
    headArr[f] = hd;
    for (let j = 0; j < 3; j++) psiArr[f * 3 + j] = groupAng(groups[Math.min(returned + j, G - 1)], tf);
    countArr[f] = Math.max(0, Math.min(N, N - Math.floor(hd + 1e-9)));
    if (tf >= finish) countArr[f] = 0;
  }

  const bounds = [0];
  for (const e of escapes) bounds.push(e.endIdx);

  return {
    frames, duration, N, speed, bx, by, psi: psiArr, head: headArr, count: countArr, esc: escArr,
    active: actArr, bounds, hits, escapes, drops, finish,
    escapeActive(tt) {
      for (const e of escapes) if (tt >= e.tExit && tt < e.tReturn) return true;
      return false;
    },
    filterOpen(tt) { return this.escapeActive(tt) || tt >= finish; }
  };
}

/* ---------- Renderer ---------- */
function hash1(i, s) {
  const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
  return x - Math.floor(x);
}
function tooth(i, s) {
  const bars = hash1(Math.floor(i / 3), s + 5);
  const wide = hash1(Math.floor(i / 8), s + 9) > 0.55 ? 1 : 0;
  return Math.min(1, 0.45 * hash1(i, s) + 0.35 * bars + 0.2 * wide);
}

function hexToRgb(hex) {
  let s = String(hex || '#ff1f6d').trim().replace(/^#/, '');
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  const num = parseInt(s, 16);
  if (Number.isNaN(num)) return { r: 255, g: 31, b: 109 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function mixRgb(a, b, t) {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t)
  };
}

function rgbStr(c) {
  return 'rgb(' + (c.r | 0) + ',' + (c.g | 0) + ',' + (c.b | 0) + ')';
}

function hexToHsl(hex) {
  let s = String(hex || '#ff1f6d').trim().replace(/^#/, '');
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  const num = parseInt(s, 16);
  if (Number.isNaN(num)) return { h: 339, s: 100, l: 56 };
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, sat = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h: (h % 360 + 360) % 360, s: sat * 100, l: l * 100 };
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s)) / 100;
  l = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) *
