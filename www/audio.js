'use strict';

class AudioEngine {
  constructor() {
    this.ctx = null;
    this.rawAudioBuffer = null;
    this.buffer = null;
    this.audioBuffer = null;
    this.duration = 60;
    this.src = null;
    this.playing = false;
    this.offset = 0;
    this.startCtx = 0;
    this.bass = 0;
    this.freq = new Uint8Array(256);
    this.lpFreq = 420;
    this.peaks = null;
    this.PPS = 200;
    this.offlineRendered = null;
    this.offSmooth = new Float32Array(256);
    this.fftWin = new Float32Array(512);
    for (let i = 0; i < 512; i++) {
      const a = 2 * Math.PI * i / 511;
      this.fftWin[i] = 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
    }
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    this.lp = this.ctx.createBiquadFilter();
    this.lp.type = 'lowpass';
    this.lp.frequency.value = 420;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.6;
    this.gain = this.ctx.createGain();
    this.gain.gain.value = 1;
    this.dest = this.ctx.createMediaStreamDestination();
    this.lp.connect(this.analyser);
    this.analyser.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    this.gain.connect(this.dest);
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
  }

  async load(file, startSec = 0, clipSec = 60) {
    this.init();
    this.pause();
    const ab = await file.arrayBuffer();
    this.rawAudioBuffer = await this.ctx.decodeAudioData(ab);
    this.sliceBuffer(startSec, clipSec);
  }

  sliceBuffer(startSec = 0, clipSec = 60) {
    this.pause();
    const clip = Math.max(0.1, Number(clipSec) || 60);
    if (!this.rawAudioBuffer) {
      this.duration = clip;
      this.offset = 0;
      this.peaks = null;
      return 0;
    }
    this.init();
    const raw = this.rawAudioBuffer;
    const rawDur = raw.duration;
    const start = Math.max(0, Math.min(Number(startSec) || 0, Math.max(0, rawDur - 0.05)));
    const end = Math.min(start + clip, rawDur);
    const sr = raw.sampleRate;
    const s0 = Math.floor(start * sr);
    const s1 = Math.max(s0 + 1, Math.min(raw.length, Math.floor(end * sr)));
    const len = s1 - s0;
    const chs = raw.numberOfChannels;
    const sliced = this.ctx.createBuffer(chs, len, sr);
    for (let c = 0; c < chs; c++) {
      sliced.getChannelData(c).set(raw.getChannelData(c).subarray(s0, s1));
    }
    this.buffer = sliced;
    this.audioBuffer = sliced;
    this.duration = sliced.duration;
    this.offset = 0;
    this.buildPeaks();
    return start;
  }

  buildPeaks() {
    if (!this.buffer) { this.peaks = null; return; }
    const d = this.buffer.getChannelData(0);
    const n = Math.max(1, Math.ceil(this.duration * this.PPS));
    const spb = d.length / n;
    const mn = new Float32Array(n), mx = new Float32Array(n);
    for (let b = 0; b < n; b++) {
      const s0 = Math.floor(b * spb), s1 = Math.min(d.length, Math.floor((b + 1) * spb));
      const stride = Math.max(1, Math.floor((s1 - s0) / 32));
      let lo = 0, hi = 0;
      for (let i = s0; i < s1; i += stride) {
        const v = d[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      mn[b] = lo; mx[b] = hi;
    }
    this.peaks = { mn, mx, n };
  }

  time() {
    if (!this.playing) return this.offset;
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.startCtx));
  }

  stopSource() {
    if (this.src) {
      this.src.onended = null;
      try { this.src.stop(); } catch (e) { /* already stopped */ }
      try { this.src.disconnect(); } catch (e) { /* ignore */ }
      this.src = null;
    }
  }

  resetGain() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setValueAtTime(1.0, now);
  }

  scheduleFade(from) {
    const now = this.ctx.currentTime;
    const g = this.gain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(1.0, now);
    const fs = this.duration - 1.2;
    if (from < fs) {
      g.setValueAtTime(1.0, now + (fs - from));
    } else {
      g.setValueAtTime(Math.pow(0.0001, Math.min(1, (from - fs) / 1.2)), now);
    }
    g.exponentialRampToValueAtTime(0.0001, now + Math.max(0.01, this.duration - from));
  }

  play(from) {
    this.init();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.stopSource();
    this.offset = Math.max(0, Math.min(this.duration, from === undefined ? this.offset : from));
    if (this.offset >= this.duration - 0.001) this.offset = 0;
    this.startCtx = this.ctx.currentTime;
    this.playing = true;
    if (this.buffer) {
      this.src = this.ctx.createBufferSource();
      this.src.buffer = this.buffer;
      this.src.connect(this.lp);
      this.src.start(0, this.offset);
    }
    this.scheduleFade(this.offset);
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.time();
    this.stopSource();
    this.playing = false;
    this.resetGain();
  }

  seek(t) {
    t = Math.max(0, Math.min(this.duration, t));
    if (this.playing) this.play(t);
    else { this.offset = t; this.resetGain(); }
  }

  setMuffle(open, immediate) {
    if (!this.ctx) return;
    const target = open ? 22000 : 420;
    if (target === this.lpFreq && !immediate) return;
    this.lpFreq = target;
    const f = this.lp.frequency, now = this.ctx.currentTime;
    f.cancelScheduledValues(now);
    if (immediate) { f.setValueAtTime(target, now); return; }
    f.setValueAtTime(Math.max(10, f.value), now);
    f.exponentialRampToValueAtTime(target, now + 0.035);
  }

  analyse() {
    if (!this.ctx) { this.bass = 0; return; }
    this.analyser.getByteFrequencyData(this.freq);
    let s = 0;
    for (let i = 0; i < 6; i++) s += this.freq[i];
    const raw = Math.min(1, Math.pow(s / 6 / 255, 1.4) * 1.35);
    this.bass += (raw - this.bass) * (raw > this.bass ? 0.7 : 0.25);
  }

  async renderOfflineWav(bakedStates) {
    const sr = this.buffer ? this.buffer.sampleRate : 44100;
    const totalSamples = Math.max(1, Math.ceil(this.duration * sr));
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const offCtx = new OAC(2, totalSamples, sr);

    if (this.buffer) {
      const src = offCtx.createBufferSource();
      src.buffer = this.buffer;
      const lp = offCtx.createBiquadFilter();
      lp.type = 'lowpass';

      const open0 = bakedStates ? bakedStates.filterOpen(0) : false;
      let curF = open0 ? 22000 : 420;
      let curT = 0;
      lp.frequency.setValueAtTime(curF, 0);

      if (bakedStates) {
        const evs = [];
        for (const e of bakedStates.escapes) {
          evs.push({ t: Math.max(0, e.tExit), open: true });
          if (!e.final && e.tReturn < bakedStates.finish && e.tReturn < this.duration) {
            evs.push({ t: Math.max(0, e.tReturn), open: false });
          }
        }
        if (bakedStates.finish < this.duration) {
          evs.push({ t: Math.max(0, bakedStates.finish), open: true });
        }
        evs.sort((a, b) => a.t - b.t);
        for (const ev of evs) {
          const target = ev.open ? 22000 : 420;
          if (target === curF) continue;
          const t0 = Math.max(curT, ev.t);
          const t1 = Math.min(this.duration, t0 + 0.035);
          lp.frequency.setValueAtTime(curF, t0);
          if (t1 > t0) lp.frequency.exponentialRampToValueAtTime(target, t1);
          else lp.frequency.setValueAtTime(target, t0);
          curF = target;
          curT = t1;
        }
      }

      const gain = offCtx.createGain();
      const fs = Math.max(0, this.duration - 1.2);
      gain.gain.setValueAtTime(1.0, 0);
      if (fs > 0) gain.gain.setValueAtTime(1.0, fs);
      gain.gain.exponentialRampToValueAtTime(0.0001, Math.max(fs + 0.01, this.duration));

      src.connect(lp);
      lp.connect(gain);
      gain.connect(offCtx.destination);
      src.start(0);
    }

    const rendered = await offCtx.startRendering();
    this.offlineRendered = rendered;
    this.offSmooth.fill(0);
    this.bass = 0;
    this.freq.fill(0);
    return this.encodeWav16Stereo(rendered);
  }

  encodeWav16Stereo(audioBuf) {
    const len = audioBuf.length;
    const sr = audioBuf.sampleRate;
    const ch0 = audioBuf.getChannelData(0);
    const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
    const dataBytes = len * 4;
    const ab = new ArrayBuffer(44 + dataBytes);
    const dv = new DataView(ab);
    const wstr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };

    wstr(0, 'RIFF');
    dv.setUint32(4, 36 + dataBytes, true);
    wstr(8, 'WAVE');
    wstr(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 2, true);
    dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * 4, true);
    dv.setUint16(32, 4, true);
    dv.setUint16(34, 16, true);
    wstr(36, 'data');
    dv.setUint32(40, dataBytes, true);

    let p = 44;
    for (let i = 0; i < len; i++) {
      const l = Math.max(-1, Math.min(1, ch0[i]));
      const r = Math.max(-1, Math.min(1, ch1[i]));
      dv.setInt16(p, l < 0 ? l * 0x8000 : l * 0x7FFF, true);
      dv.setInt16(p + 2, r < 0 ? r * 0x8000 : r * 0x7FFF, true);
      p += 4;
    }
    return ab;
  }

  sampleOfflineFrame(t) {
    const buf = this.offlineRendered;
    if (!buf || !this.buffer) {
      this.bass = 0;
      this.freq.fill(0);
      return;
    }
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
    const N = 512;
    const endIdx = Math.min(buf.length, Math.floor(t * buf.sampleRate));
    const startIdx = endIdx - N;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const idx = startIdx + i;
      const sample = (idx >= 0 && idx < buf.length) ? 0.5 * (ch0[idx] + ch1[idx]) : 0;
      re[i] = sample * this.fftWin[i];
    }
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const ang = -2 * Math.PI / len;
      const wlenR = Math.cos(ang), wlenI = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < N; i += len) {
        let wR = 1, wI = 0;
        for (let j = 0; j < half; j++) {
          const uR = re[i + j], uI = im[i + j];
          const vR = re[i + j + half] * wR - im[i + j + half] * wI;
          const vI = re[i + j + half] * wI + im[i + j + half] * wR;
          re[i + j] = uR + vR; im[i + j] = uI + vI;
          re[i + j + half] = uR - vR; im[i + j + half] = uI - vI;
          const nwR = wR * wlenR - wI * wlenI;
          w
          
