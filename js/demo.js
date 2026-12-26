// Música de demonstração 100% sintetizada pelo app (sem direitos autorais):
// Click, Guia (melodia), Bateria, Baixo e Teclado + letra/cifra já sincronizadas.
import { parseChart } from './chords.js';

const SR = 44100, BPM = 100, BEAT = 60 / BPM, BAR = BEAT * 4;
// acordes por meio-compasso (2 tempos) — 12 compassos
const BARS = [
  ['C', 'C'], ['G', 'G'],                                     // Intro (0–1)
  ['C', 'C'], ['G', 'G'], ['Am', 'Am'], ['F', 'F'],           // Verso (2–5)
  ['F', 'F'], ['G', 'G'], ['Em', 'Em'], ['Am', 'Am'],         // Refrão (6–9)
  ['F', 'G'], ['C', 'C']                                      // Final (10–11)
];
const NOTES = { C: [60, 64, 67], G: [55, 59, 62], Am: [57, 60, 64], F: [53, 57, 60], Em: [52, 55, 59] };
const ROOT = { C: 36, G: 31, Am: 33, F: 29, Em: 28 };
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const TOTAL = BARS.length * BAR + 2.0;

function buf() { return new Float32Array(Math.round(TOTAL * SR)); }
function add(dst, start, fn, dur) {
  const s0 = Math.round(start * SR), n = Math.round(dur * SR);
  for (let i = 0; i < n && s0 + i < dst.length; i++) dst[s0 + i] += fn(i / SR);
}
function chordAt(bar, half) { return BARS[bar][half]; }

function makeClick() {
  const b = buf();
  for (let k = 0; k < BARS.length * 4; k++) {
    const acc = k % 4 === 0, f = acc ? 1760 : 1175;
    add(b, k * BEAT, t => Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.01) * (acc ? 0.8 : 0.55), 0.06);
  }
  return b;
}
let seed = 1; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 2 - 1; };
function makeDrums() {
  const b = buf();
  for (let bar = 0; bar < BARS.length; bar++) {
    const t0 = bar * BAR;
    const intro = bar < 2, last = bar === BARS.length - 1;
    // bumbo nos tempos 1 e 3
    [0, 2].forEach(bt => { if (last && bt > 0) return; add(b, t0 + bt * BEAT, t => Math.sin(2 * Math.PI * (50 + 70 * Math.exp(-t / 0.03)) * t) * Math.exp(-t / 0.18) * 0.9, 0.45); });
    // caixa nos tempos 2 e 4
    if (!intro && !last) [1, 3].forEach(bt => add(b, t0 + bt * BEAT, t => (rnd() * 0.6 + Math.sin(2 * Math.PI * 190 * t) * 0.4) * Math.exp(-t / 0.07) * 0.6, 0.25));
    // chimbal em colcheias
    if (!last) for (let e = 0; e < 8; e++) {
      let prev = 0;
      add(b, t0 + e * BEAT / 2, t => { const x = rnd(); const hp = x - prev; prev = x; return hp * Math.exp(-t / 0.015) * 0.18; }, 0.06);
    }
  }
  return b;
}
function makeBass() {
  const b = buf();
  for (let bar = 0; bar < BARS.length; bar++) for (let e = 0; e < 8; e++) {
    if (bar === BARS.length - 1 && e > 0) break;
    const ch = chordAt(bar, e < 4 ? 0 : 1);
    const f = mtof(ROOT[ch] + (e % 4 === 3 ? 12 : 0));
    const dur = bar === BARS.length - 1 ? 2.2 : BEAT / 2 * 0.95;
    add(b, bar * BAR + e * BEAT / 2, t => {
      let s = 0; for (let h = 1; h <= 5; h++) s += Math.sin(2 * Math.PI * f * h * t) / (h * h);
      return s * 0.45 * Math.exp(-t / 0.35) * Math.min(1, t / 0.005) * Math.min(1, (dur - t) / 0.01);
    }, dur);
  }
  return b;
}
function makeKeys() {
  const b = buf();
  for (let bar = 0; bar < BARS.length; bar++) for (let h = 0; h < 2; h++) {
    const ch = chordAt(bar, h);
    const dur = bar === BARS.length - 1 ? 2.6 : BAR / 2;
    const fs = NOTES[ch].map(mtof);
    add(b, bar * BAR + h * BAR / 2, t => {
      let s = 0; for (const f of fs) s += Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t);
      const env = Math.min(1, t / 0.03) * Math.min(1, Math.max(0, (dur - t) / 0.08)) * (0.75 + 0.25 * Math.exp(-t / 0.4));
      return s * 0.09 * env;
    }, dur);
  }
  return b;
}
// melodia guia (uma nota por tempo, dentro do acorde)
const MEL = [
  null, null,
  [64, 67, 64, 60], [62, 67, 62, 59], [64, 69, 64, 60], [65, 69, 65, 60],
  [69, 72, 69, 65], [71, 74, 71, 67], [71, 67, 64, 67], [69, 72, 69, 64],
  [69, 65, 67, 71], [72, null, null, null]
];
function makeGuide() {
  const b = buf();
  MEL.forEach((bar, bi) => {
    if (!bar) return;
    bar.forEach((m, k) => {
      if (m == null) return;
      const f = mtof(m), dur = bi === MEL.length - 1 ? 2.0 : BEAT * 0.9;
      add(b, bi * BAR + k * BEAT, t => (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t) + 0.1 * Math.sin(6 * Math.PI * f * t)) * 0.28 *
        Math.min(1, t / 0.02) * Math.min(1, Math.max(0, (dur - t) / 0.05)) * (1 + 0.03 * Math.sin(2 * Math.PI * 5.5 * t)), dur);
    });
  });
  return b;
}

export function wavBlob(data, sr) {
  const n = data.length, ab = new ArrayBuffer(44 + n * 2), v = new DataView(ab);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, data[i])); v.setInt16(44 + i * 2, Math.round(x * 32767), true); }
  return new Blob([ab], { type: 'audio/wav' });
}

// cifra com o 2º acorde no meio da linha (fica bem sincronizado)
function cline(c1, c2, lyric) {
  const half = Math.floor(lyric.length / 2);
  return c1.padEnd(half, ' ') + c2 + '\n' + lyric;
}
export const DEMO_CHART = [
  '[Intro] C       G',
  '',
  '[Verso]',
  cline('C', 'G', '  Liga o som que o palco é seu'),
  cline('Am', 'F', '  Cada nota acende o breu'),
  '',
  '[Refrão]',
  cline('F', 'G', '  Canta alto, deixa soar'),
  cline('Em', 'Am', '  Essa noite vai te levar'),
  '',
  '[Final]',
  'F    G    C'
].join('\n');

export function buildDemo() {
  const tracks = [
    { name: 'Click', data: makeClick() },
    { name: 'Guia (melodia)', data: makeGuide() },
    { name: 'Bateria', data: makeDrums() },
    { name: 'Baixo', data: makeBass() },
    { name: 'Teclado', data: makeKeys() }
  ].map(t => ({ name: t.name, blob: wavBlob(t.data, SR) }));
  const chart = parseChart(DEMO_CHART);
  // tempos das linhas (em segundos), na ordem das linhas cronometráveis
  const times = [0, 2 * BAR, 4 * BAR, 6 * BAR, 8 * BAR, 10 * BAR];
  let k = 0;
  chart.rows.forEach(r => { if (r.type === 'line') r.t = times[k++] ?? null; });
  const sections = [
    { name: 'Intro', t: 0 }, { name: 'Verso', t: 2 * BAR }, { name: 'Refrão', t: 6 * BAR }, { name: 'Final', t: 10 * BAR }
  ];
  return {
    title: 'Demo do Palco (sintetizada)', artist: 'Palco do Bruno', key: 'C', bpm: BPM, beats: 4,
    tracks, chart: { raw: DEMO_CHART, rows: chart.rows }, sections, duration: TOTAL
  };
}
