'use strict';

const audio = new AudioEngine();
const canvas = document.getElementById('view');
const renderer = new Renderer(canvas);
const tlCanvas = document.getElementById('tl');
const tlCtx = tlCanvas.getContext('2d');
const $ = id => document.getElementById(id);
const RULER_H = 22;
const LS_SAVED_PRESET = 'ringescape_saved_preset_v1';
const LS_ACTIVE_STYLE = 'ringescape_active_style_v1';

let drops = [];
let selectedDropIdx = null;
let sim = null;
let exporting = false;
let analyzingDrops = false;
let currentTrackName = 'ring_escape';
let pps = 10, viewStart = 0;
let drag = null;

function sanitizeBaseName(raw) {
  const base = String(raw || '').replace(/\.[^/.]+$/, '');
  const clean = base.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return clean || 'ring_escape';
}

function fmt(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return String(m).padStart(2, '0') + ':' + s.toFixed(1).padStart(4, '0');
}

function syncRingPresetHighlight() {
  const val = parseInt($('rings').value, 10) || 2000;
  for (const btn of document.querySelectorAll('#bar .ring-preset')) {
    btn.classList.toggle('active', parseInt(btn.dataset.rings, 10) === val);
  }
}

function rebake() {
  const N = Math.max(1, Math.min(20000, parseInt($('rings').value, 10) || 2000));
  syncRingPresetHighlight();
  sim = bakeSimulation({ duration: audio.duration, drops, N, speed: parseFloat($('speed').value) });
  renderer.setSim(sim);
}

/* ---------- timeline ---------- */
function resizeTimeline() {
  tlCanvas.width = tlCanvas.clientWidth;
  tlCanvas.height = tlCanvas.clientHeight;
  clampView();
}
function minPps() { return tlCanvas.width / audio.duration; }
function clampView() {
  pps = Math.max(minPps(), Math.min(1000, pps));
  viewStart = Math.max(0, Math.min(viewStart, audio.duration - tlCanvas.width / pps));
}
function fitView() { pps = minPps(); viewStart = 0; clampView(); }
function zoom(f) {
  const c = viewStart + tlCanvas.width / pps / 2;
  pps *= f; clampView();
  viewStart = c - tlCanvas.width / pps / 2; clampView();
}
const tx = t => (t - viewStart) * pps;
const xt = x => viewStart + x / pps;

function drawTimeline(t) {
  const c = tlCtx, w = tlCanvas.width, h = tlCanvas.height;
  c.fillStyle = '#101012'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#1a1a1e'; c.fillRect(0, 0, w, RULER_H);
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  let st = steps[steps.length - 1];
  for (const s of steps) if (s * pps >= 70) { st = s; break; }
  c.fillStyle = '#888'; c.strokeStyle = '#444'; c.font = '10px Arial'; c.textBaseline = 'middle';
  for (let tt = Math.ceil(viewStart / st) * st; tt <= viewStart + w / pps; tt += st) {
    const x = Math.round(tx(tt)) + 0.5;
    c.beginPath(); c.moveTo(x, RULER_H - 7); c.lineTo(x, RULER_H); c.stroke();
    c.fillText(fmt(tt), x + 3, RULER_H / 2);
  }
  const mid = RULER_H + (h - RULER_H) / 2, amp = (h - RULER_H) / 2 - 3;
  const pk = audio.peaks;
  if (pk) {
    c.strokeStyle = '#5a6a8a';
    c.beginPath();
    for (let x = 0; x < w; x++) {
      const b0 = Math.max(0, Math.floor(xt(x) * audio.PPS));
      const b1 = Math.min(pk.n, Math.max(b0 + 1, Math.floor(xt(x + 1) * audio.PPS)));
      if (b0 >= pk.n) break;
      let lo = 0, hi = 0;
      for (let b = b0; b < b1; b++) { if (pk.mn[b] < lo) lo = pk.mn[b]; if (pk.mx[b] > hi) hi = pk.mx[b]; }
      c.moveTo(x + 0.5, mid - hi * amp); c.lineTo(x + 0.5, mid - lo * amp + 1);
    }
    c.stroke();
  } else {
    c.strokeStyle = '#2a2a30';
    c.beginPath(); c.moveTo(0, mid); c.lineTo(w, mid); c.stroke();
  }
  const acc = renderer.accentRgb || { r: 255, g: 31, b: 109 };
  const dropFill = 'rgba(' + acc.r + ',' + acc.g + ',' + acc.b + ',0.35)';
  const dropSelFill = 'rgba(' + acc.r + ',' + acc.g + ',' + acc.b + ',0.56)';
  const dropEdge = 'rgba(' + Math.min(255, acc.r + 45) + ',' + Math.min(255, acc.g + 45) + ',' + Math.min(255, acc.b + 45) + ',0.9)';
  for (let i = 0; i < drops.length; i++) {
    const d = drops[i];
    const isSel = (i === selectedDropIdx);
    const x0 = tx(d.start), x1 = tx(d.end);
    c.fillStyle = isSel ? dropSelFill : dropFill;
    c.fillRect(x0, RULER_H, x1 - x0, h - RULER_H);
    c.fillStyle = isSel ? '#ffffff' : dropEdge;
    c.fillRect(x0 - 1, RULER_H, isSel ? 4 : 3, h - RULER_H);
    c.fillRect(x1 - (isSel ? 3 : 2), RULER_H, isSel ? 4 : 3, h - RULER_H);
    if (isSel) {
      c.strokeStyle = 'rgba(255,255,255,0.9)';
      c.lineWidth = 1.5;
      c.strokeRect(x0 + 0.5, RULER_H + 1, Math.max(1, x1 - x0 - 1), h - RULER_H - 2);
      c.lineWidth = 1;
    }
  }
  const px = Math.round(tx(t)) + 0.5;
  c.strokeStyle = '#26e06a'; c.lineWidth = 2;
  c.beginPath(); c.moveTo(px, 0); c.lineTo(px, h); c.stroke();
  c.lineWidth = 1;
}

function syncNudgeButtons() {
  if (selectedDropIdx !== null && (selectedDropIdx < 0 || selectedDropIdx >= drops.length)) {
    selectedDropIdx = null;
  }
  const dis = exporting || selectedDropIdx === null;
  $('nudgeLeft').disabled = dis;
  $('nudgeRight').disabled = dis;
}

function nudgeSelectedDrop(deltaSec, editEnd) {
  if (exporting || selectedDropIdx === null || selectedDropIdx < 0 || selectedDropIdx >= drops.length) {
    syncNudgeButtons();
    return false;
  }
  const i = selectedDropIdx;
  const d = drops[i];
  const minStart = i > 0 ? drops[i - 1].end + 0.02 : 0;
  const maxEnd = i < drops.length - 1 ? drops[i + 1].start - 0.02 : audio.duration;

  if (editEnd) {
    const lo = Math.max(minStart + 0.1, d.start + 0.1);
    const hi = Math.max(lo, maxEnd);
    d.end = Math.round(Math.max(lo, Math.min(hi, d.end + deltaSec)) * 1000) / 1000;
  } else {
    const lo = Math.max(0, minStart);
    const hi = Math.max(lo, d.end - 0.1);
    d.start = Math.round(Math.max(lo, Math.min(hi, d.start + deltaSec)) * 1000) / 1000;
  }
  rebake();
  drawTimeline(audio.time());
  return true;
}

function mergeDrops() {
  drops = sanitizeDrops(drops, audio.duration);
  syncNudgeButtons();
}

function seek(t) {
  audio.seek(t);
  renderer.reset();
}

function applySlice() {
  if (exporting) return;
  const start = Math.max(0, parseFloat($('clipStart').value) || 0);
  const clip = Math.max(0.1, parseFloat($('clipDur').value) || 60);
  const actualStart = audio.sliceBuffer(start, clip);
  if (audio.rawAudioBuffer && actualStart !== start) {
    $('clipStart').value = Number(actualStart.toFixed(2));
  }
  selectedDropIdx = null;
  mergeDrops();
  audio.seek(0);
  renderer.reset();
  fitView();
  rebake();
  $('time').textContent = fmt(0) + ' / ' + fmt(audio.duration);
  drawTimeline(0);
}

tlCanvas.addEventListener('pointerdown', e => {
  if (exporting || e.button !== 0) return;
  tlCanvas.setPointerCapture(e.pointerId);
  const x = e.offsetX, y = e.offsetY, t = Math.max(0, Math.min(audio.duration, xt(x)));
  if (y < RULER_H) { drag = { mode: 'scrub' }; seek(t); return; }
  for (let i = 0; i < drops.length; i++) {
    const d = drops[i];
    if (Math.abs(x - tx(d.start)) < 7) {
      selectedDropIdx = i;
      syncNudgeButtons();
      drawTimeline(audio.time());
      drag = { mode: 'edit', d, anchor: d.end };
      return;
    }
    if (Math.abs(x - tx(d.end)) < 7) {
      selectedDropIdx = i;
      syncNudgeButtons();
      drawTimeline(audio.time());
      drag = { mode: 'edit', d, anchor: d.start };
      return;
    }
  }
  for (let i = 0; i < drops.length; i++) {
    const d = drops[i];
    if (t >= d.start && t <= d.end) {
      selectedDropIdx = i;
      syncNudgeButtons();
      drawTimeline(audio.time());
      drag = { mode: 'select' };
      return;
    }
  }
  const d = { start: t, end: t };
  drops.push(d);
  selectedDropIdx = drops.length - 1;
  syncNudgeButtons();
  drag = { mode: 'edit', d, anchor: t, created: true };
});

tlCanvas.addEventListener('pointermove', e => {
  const x = e.offsetX, t = Math.max(0, Math.min(audio.duration, xt(x)));
  if (!drag) {
    let edge = false;
    if (e.offsetY >= RULER_H) for (const d of drops) if (Math.abs(x - tx(d.start)) < 7 || Math.abs(x - tx(d.end)) < 7) edge = true;
    tlCanvas.style.cursor = e.offsetY < RULER_H ? 'pointer' : edge ? 'ew-resize' : 'crosshair';
    return;
  }
  if (drag.mode === 'scrub') seek(t);
  else if (drag.mode === 'edit') {
    drag.d.start = Math.min(drag.anchor, t);
    drag.d.end = Math.max(drag.anchor, t);
    rebake();
  }
});

function endDrag() {
  if (!drag) return;
  const was = drag.mode;
  const edited = drag.d;
  const wasCreated = !!drag.created;
  drag = null;
  if (was === 'edit') {
    const validEdit = edited && (edited.end - edited.start >= 0.05);
    const mid = validEdit ? 0.5 * (edited.start + edited.end) : -1;
    drops = drops.filter(d => d.end - d.start >= 0.05);
    mergeDrops();
    if (validEdit) {
      const idx = drops.findIndex(d => mid >= d.start - 1e-6 && mid <= d.end + 1e-6);
      selectedDropIdx = idx >= 0 ? idx : null;
    } else if (wasCreated) {
      selectedDropIdx = null;
    }
    syncNudgeButtons();
    rebake();
    drawTimeline(audio.time());
  }
}
tlCanvas.addEventListener('pointerup', endDrag);
tlCanvas.addEventListener('pointercancel', endDrag);

tlCanvas.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (exporting || e.offsetY < RULER_H) return;
  const t = xt(e.offsetX);
  const prevSel = (selectedDropIdx !== null && drops[selectedDropIdx]) ? drops[selectedDropIdx] : null;
  const n = drops.length;
  drops = drops.filter(d => !(t >= d.start && t <= d.end));
  if (drops.length !== n) {
    const newIdx = prevSel ? drops.indexOf(prevSel) : -1;
    selectedDropIdx = newIdx >= 0 ? newIdx : null;
    syncNudgeButtons();
    rebake();
    drawTimeline(audio.time());
  }
});

tlCanvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.ctrlKey) { zoom(e.deltaY < 0 ? 1.25 : 0.8); return; }
  viewStart += (e.deltaY + e.deltaX) / pps; clampView();
}, { passive: false });

function togglePlay() {
  if (exporting) return;
  if (audio.playing) audio.pause();
  else {
    if (audio.offset >= audio.duration - 0.01) renderer.reset();
    audio.play(audio.offset >= audio.duration - 0.01 ? 0 : audio.offset);
    if (sim) audio.setMuffle(sim.filterOpen(audio.time()), true);
  }
  $('play').blur();
}

$('play').addEventListener('click', togglePlay);
$('nudgeLeft').addEventListener('click', () => { nudgeSelectedDrop(-0.02, false);$('nudgeLeft').blur(); });
$('nudgeRight').addEventListener('click', () => { nudgeSelectedDrop(0.02, false);$('nudgeRight').blur(); });

document.addEventListener('keydown', e => {
  const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
  const inFormField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    if (inFormField) return;
    if (selectedDropIdx !== null && !exporting) {
      const delta = e.code === 'ArrowLeft' ? -0.02 : 0.02;
      if (nudgeSelectedDrop(delta, e.shiftKey)) e.preventDefault();
    }
    return;
  }
  if ((e.code === 'Space' && !inFormField) || (e.code === 'Space' && tag === 'INPUT' && (e.target.type === 'range' || e.target.type === 'checkbox'))) {
    e.preventDefault();
    togglePlay();
  }
});
$('zin').addEventListener('click', () => zoom(1.5));
$('zout').addEventListener('click', () => zoom(1 / 1.5));$('rings').addEventListener('change', () => { rebake(); });
for (const btn of document.querySelectorAll('#bar .ring-preset')) {
  btn.addEventListener('click', () => {
    if (exporting) return;
    $('rings').value = btn.dataset.rings;
    rebake();
    btn.blur();
  });
}
$('speed').addEventListener('input', () => { rebake(); });
$('speed').addEventListener('change', () =>$('speed').blur());
$('clipStart').addEventListener('change', applySlice);$('clipDur').addEventListener('change', applySlice);

/* ---------- client-side auto drops ---------- */
$('autoDrops').addEventListener('click', async () => {
  if (exporting || analyzingDrops) return;
  const btn = $('autoDrops');
  btn.blur();
  if (!audio.audioBuffer) {
    $('note').textContent = 'Upload an audio file first';
    return;
  }
  const origLabel = btn.textContent;
  selectedDropIdx = null;
  syncNudgeButtons();
  analyzingDrops = true;
  btn.disabled = true;
  btn.textContent = 'Analyzing...';
  $('note').textContent = '';

  try {
    await new Promise(r => setTimeout(r, 10));
    const analyzed = autoDetectDrops(audio.audioBuffer);
    drops = sanitizeDrops(analyzed, audio.duration);
  } catch (err) {
    $('note').textContent = 'Drop analysis failed';
  } finally {
    analyzingDrops = false;
    if (!exporting) btn.disabled = false;
    btn.textContent = origLabel;
  }
  rebake();
  syncNudgeButtons();
  drawTimeline(audio.time());
});

/* ---------- visual customization & presets ---------- */
const swatches = Array.from(document.querySelectorAll('#bar .swatch'));
const blastPresets = Array.from(document.querySelectorAll('#bar .preset'));
const styleBtns = Array.from(document.querySelectorAll('#bar .style-btn'));

function applyColorMode(mode) {
  const m = (mode === 'dual' || mode === 'rainbow') ? mode : 'single';
  CONFIG.colorMode = m;
  $('colorMode').value = m;
  $('secondaryColor').style.display = m === 'dual' ? 'inline-block' : 'none';
  renderer.setColorMode(m);
  const acc = renderer.accentRgb;
  $('note').style.color = 'rgb(' + Math.min(255, acc.r + 40) + ',' + Math.min(255, acc.g + 40) + ',' + Math.min(255, acc.b + 40) + ')';
  drawTimeline(audio.time());
}

function applyTheme(hex) {
  const norm = String(hex || '#ff1f6d').toLowerCase();
  $('themeColor').value = norm;
  for (const sw of swatches) sw.classList.toggle('active', sw.dataset.color.toLowerCase() === norm);
  renderer.setTheme(norm);
  const acc = renderer.accentRgb;
  $('note').style.color = 'rgb(' + Math.min(255, acc.r + 40) + ',' + Math.min(255, acc.g + 40) + ',' + Math.min(255, acc.b + 40) + ')';
  drawTimeline(audio.time());
}

function applySecondary(hex) {
  const norm = String(hex || '#00e5ff').toLowerCase();
  CONFIG.secondaryColor = norm;
  $('secondaryColor').value = norm;
  renderer.setSecondaryColor(norm);
  const acc = renderer.accentRgb;
  $('note').style.color = 'rgb(' + Math.min(255, acc.r + 40) + ',' + Math.min(255, acc.g + 40) + ',' + Math.min(255, acc.b + 40) + ')';
  drawTimeline(audio.time());
}

function applyBallColor(hex) {
  const norm = String(hex || '#ffffff').toLowerCase();
  CONFIG.ballColor = norm;
  $('ballColor').value = norm;
  renderer.setBallColor(norm);
}

function syncBlastPresetHighlight() {
  const d = Number(CONFIG.blastDensity);
  const s = Number(CONFIG.blastSpread);
  for (const btn of blastPresets) {
    const match = Number(btn.dataset.density) === d && Math.abs(Number(btn.dataset.spread) - s) < 0.05;
    btn.classList.toggle('active', match);
  }
}

function getVisualStyleSnapshot() {
  return {
    colorMode: CONFIG.colorMode,
    primaryColor: $('themeColor').value,
    secondaryColor: CONFIG.secondaryColor,
    blastType: CONFIG.blastType,
    blastDensity: CONFIG.blastDensity,
    blastSpread: CONFIG.blastSpread,
    ballColor: CONFIG.ballColor,
    ballScale: CONFIG.ballScale,
    trailScale: CONFIG.trailScale,
    watermark: $('watermark').value,
    hookText: $('hookText').value,
    beatPunch: !!CONFIG.beatPunch,
    punchStrength: CONFIG.punchStrength,
    dropImpactFx: !!CONFIG.dropImpactFx,
    progressBarMode: CONFIG.progressBarMode,
    dynamicVignette: !!CONFIG.dynamicVignette
  };
}

function persistActiveStyle() {
  try { localStorage.setItem(LS_ACTIVE_STYLE, JSON.stringify(getVisualStyleSnapshot())); } catch (e) {}
}

function applyVisualStyle(cfg, activeBtn) {
  if (!cfg) return;
  if (cfg.colorMode) applyColorMode(cfg.colorMode);
  if (cfg.primaryColor) applyTheme(cfg.primaryColor);
  if (cfg.secondaryColor) applySecondary(cfg.secondaryColor);
  if (cfg.blastType) { CONFIG.blastType = cfg.blastType; $('blastType').value = cfg.blastType; }
  if (cfg.blastDensity !== undefined) { CONFIG.blastDensity = Number(cfg.blastDensity); $('blastDensity').value = String(CONFIG.blastDensity); }
  if (cfg.blastSpread !== undefined) { CONFIG.blastSpread = Number(cfg.blastSpread); $('blastSpread').value = String(CONFIG.blastSpread); }
  syncBlastPresetHighlight();
  if (cfg.ballColor) applyBallColor(cfg.ballColor);
  if (cfg.ballScale !== undefined) { CONFIG.ballScale = Number(cfg.ballScale); $('ballScale').value = String(CONFIG.ballScale); }
  if (cfg.trailScale !== undefined) { CONFIG.trailScale = Number(cfg.trailScale); $('trailScale').value = String(CONFIG.trailScale); }
  if (cfg.beatPunch !== undefined) { CONFIG.beatPunch = !!cfg.beatPunch; $('beatPunch').checked = CONFIG.beatPunch; }
  if (cfg.punchStrength !== undefined) { CONFIG.punchStrength = Number(cfg.punchStrength); $('punchStrength').value = String(CONFIG.punchStrength); }
  if (cfg.dropImpactFx !== undefined) { CONFIG.dropImpactFx = !!cfg.dropImpactFx; $('dropImpactFx').checked = CONFIG.dropImpactFx; }
  if (cfg.progressBarMode !== undefined) {
    const pm = (cfg.progressBarMode === 'off' || cfg.progressBarMode === 'circular') ? cfg.progressBarMode : 'pill';
    CONFIG.progressBarMode = pm;
    $('progressBarMode').value = pm;
  }
  if (cfg.dynamicVignette !== undefined) { CONFIG.dynamicVignette = !!cfg.dynamicVignette; $('dynamicVignette').checked = CONFIG.dynamicVignette; }
  if (cfg.watermark !== undefined) { $('watermark').value = cfg.watermark; renderer.setWatermark(cfg.watermark); }
  if (cfg.hookText !== undefined) { $('hookText').value = cfg.hookText; CONFIG.hookText = cfg.hookText; renderer.setHookText(cfg.hookText); }
  for (const b of styleBtns) b.classList.toggle('active', b === activeBtn);
  persistActiveStyle();
}

const BUILTIN_STYLES = {
  visne: { colorMode: 'single', primaryColor: '#ff1f6d', secondaryColor: '#ff85b3', blastType: 'sparkle', blastDensity: 65, blastSpread: 1.8, ballColor: '#ffffff', ballScale: 1.0, trailScale: 1.0, beatPunch: true, punchStrength: 1.2, dropImpactFx: true, progressBarMode: 'pill', dynamicVignette: true },
  siber: { colorMode: 'dual', primaryColor: '#00e5ff', secondaryColor: '#b429ff', blastType: 'digital', blastDensity: 115, blastSpread: 2.3, ballColor: '#00e5ff', ballScale: 1.05, trailScale: 1.3, beatPunch: true, punchStrength: 1.4, dropImpactFx: true, progressBarMode: 'circular', dynamicVignette: true },
  minimal: { colorMode: 'single', primaryColor: '#f2f5f8', secondaryColor: '#94a3b8', blastType: 'star', blastDensity: 35, blastSpread: 1.4, ballColor: '#ffffff', ballScale: 0.95, trailScale: 0.85, beatPunch: false, punchStrength: 0.6, dropImpactFx: false, progressBarMode: 'pill', dynamicVignette: false }
};

$('colorMode').addEventListener('change', e => { applyColorMode(e.target.value); persistActiveStyle(); e.target.blur(); });
$('themeColor').addEventListener('input', e => { applyTheme(e.target.value); persistActiveStyle(); });$('secondaryColor').addEventListener('input', e => { applySecondary(e.target.value); persistActiveStyle(); });
for (const sw of swatches) sw.addEventListener('click', () => { applyTheme(sw.dataset.color); persistActiveStyle(); sw.blur(); });
$('ballColor').addEventListener('input', e => { applyBallColor(e.target.value); persistActiveStyle(); });$('ballScale').addEventListener('input', e => { CONFIG.ballScale = parseFloat(e.target.value) || 1.0; persistActiveStyle(); });
$('ballScale').addEventListener('change', e => e.target.blur());$('trailScale').addEventListener('input', e => { CONFIG.trailScale = parseFloat(e.target.value) || 1.0; persistActiveStyle(); });
$('trailScale').addEventListener('change', e => e.target.blur());$('blastType').addEventListener('change', e => { CONFIG.blastType = e.target.value; persistActiveStyle(); e.target.blur(); });
$('blastDensity').addEventListener('input', e => { CONFIG.blastDensity = parseInt(e.target.value, 10) \vert{}\vert{} 0; syncBlastPresetHighlight(); persistActiveStyle(); });$('blastDensity').addEventListener('change', e => e.target.blur());
$('blastSpread').addEventLis
