// Núcleo da separação por IA (HTDemucs 6 fontes): corta o áudio em janelas de 7,8 s
// com sobreposição, roda o modelo em cada uma e junta com fade cruzado.
// Saída do modelo: drums, bass, other, vocals, guitar, piano.
// Funciona em Web Worker (navegador) e no Node (teste).

export const SEG = 343980;          // amostras por janela (7,8 s a 44,1 kHz) — fixo no modelo
export const SOURCES = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];

function makeWeight(n, overlap) {
  // janela trapezoidal: sobe em "overlap", plana no meio, desce em "overlap"
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.min(1, (i + 1) / overlap), b = Math.min(1, (n - i) / overlap);
    w[i] = Math.max(1e-3, Math.min(a, b));
  }
  return w;
}

// L, R: Float32Array (44,1 kHz). Retorna { drums:[L,R], ... }
export async function separate(ort, session, L, R, onProgress, opts = {}) {
  const N = L.length;
  const overlapFrac = opts.overlap != null ? opts.overlap : 0.25;
  const step = Math.floor(SEG * (1 - overlapFrac));
  const ov = SEG - step;
  const w = makeWeight(SEG, Math.max(1, ov));
  // grupos: junta fontes numa mesma pista (ex.: bateria+baixo). Padrão: uma pista por fonte.
  const groups = opts.groups || SOURCES.map((_, i) => [i]);
  const out = groups.map(() => [new Float32Array(N), new Float32Array(N)]);
  const wsum = new Float32Array(N);
  const starts = [];
  for (let s = 0; s < N; s += step) { starts.push(s); if (s + SEG >= N) break; }
  // normalização como no demucs (média/desvio do mono)
  let mean = 0; for (let i = 0; i < N; i++) mean += (L[i] + R[i]) * 0.5; mean /= N || 1;
  let v = 0; for (let i = 0; i < N; i++) { const m = (L[i] + R[i]) * 0.5 - mean; v += m * m; }
  const std = Math.sqrt(v / (N || 1)) || 1;
  const inName = session.inputNames[0], outName = session.outputNames[0];
  const buf = new Float32Array(2 * SEG);
  for (let k = 0; k < starts.length; k++) {
    if (opts.cancelled && opts.cancelled()) throw new Error('Cancelado');
    const s = starts[k];
    const len = Math.min(SEG, N - s);
    buf.fill(0);
    for (let i = 0; i < len; i++) { buf[i] = (L[s + i] - mean) / std; buf[SEG + i] = (R[s + i] - mean) / std; }
    const t0 = Date.now();
    const res = await session.run({ [inName]: new ort.Tensor('float32', buf, [1, 2, SEG]) });
    const y = res[outName].data; // [1, 6, 2, SEG]
    for (let g = 0; g < groups.length; g++) {
      const oL = out[g][0], oR = out[g][1];
      for (const src of groups[g]) {
        const baseL = (src * 2) * SEG, baseR = (src * 2 + 1) * SEG;
        for (let i = 0; i < len; i++) {
          const ww = w[i];
          oL[s + i] += (y[baseL + i] * std) * ww;
          oR[s + i] += (y[baseR + i] * std) * ww;
        }
      }
    }
    for (let i = 0; i < len; i++) wsum[s + i] += w[i];
    try { res[outName].dispose && res[outName].dispose(); } catch (e) {}
    onProgress && onProgress((k + 1) / starts.length, Date.now() - t0, k + 1, starts.length);
  }
  for (let g = 0; g < groups.length; g++) {
    const [oL, oR] = out[g];
    for (let i = 0; i < N; i++) { const d = wsum[i] || 1; oL[i] /= d; oR[i] /= d; }
  }
  if (opts.groups) return out;
  const r = {};
  SOURCES.forEach((n, i) => { r[n] = out[i]; });
  return r;
}

// ---------- detecção de andamento (BPM) e do 1º tempo, a partir da bateria ----------
export function detectBeat(L, R, sr) {
  const hop = 441;                      // 10 ms
  const frames = Math.floor(L.length / hop);
  const env = new Float32Array(frames);
  let prev = 0;
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = f * hop, end = i + hop; i < end; i++) { const m = (L[i] + R[i]) * 0.5; e += m * m; }
    e = Math.log(1e-9 + e);
    env[f] = Math.max(0, e - prev); prev = e;
  }
  // tira a média móvel
  const W = 20, on = new Float32Array(frames);
  let acc = 0;
  for (let f = 0; f < frames; f++) { acc += env[f]; if (f >= W) acc -= env[f - W]; on[f] = Math.max(0, env[f] - acc / Math.min(W, f + 1)); }
  // autocorrelação entre 60 e 190 BPM, com leve preferência por 90-130
  const fps = sr / hop;
  let best = 0, bestLag = 0;
  const minLag = Math.round(fps * 60 / 190), maxLag = Math.round(fps * 60 / 60);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let f = lag; f < frames; f++) s += on[f] * on[f - lag];
    const bpm = 60 * fps / lag;
    const pref = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.6, 2));
    s *= 0.6 + 0.4 * pref;
    if (s > best) { best = s; bestLag = lag; }
  }
  if (!bestLag) return null;
  // refina o BPM com interpolação parabólica
  const ac = (lag) => { let s = 0; for (let f = lag; f < frames; f++) s += on[f] * on[f - lag]; return s; };
  const a = ac(bestLag - 1), b = ac(bestLag), c = ac(bestLag + 1);
  const d = (a - c) / (2 * (a - 2 * b + c) || 1);
  const lagF = bestLag + (Math.abs(d) < 1 ? d : 0);
  let bpm = 60 * fps / lagF;
  bpm = Math.round(bpm * 10) / 10;
  if (Math.abs(bpm - Math.round(bpm)) < 0.35) bpm = Math.round(bpm);
  // fase: melhor deslocamento para a grade de tempos
  const period = 60 * fps / bpm;
  let bestPh = 0, bestS = -1;
  for (let ph = 0; ph < period; ph++) {
    let s = 0;
    for (let t = ph; t < frames; t += period) s += on[Math.round(t)] || 0;
    if (s > bestS) { bestS = s; bestPh = ph; }
  }
  const firstBeat = bestPh / fps;   // segundos
  return { bpm, offset: firstBeat };
}

// gera a pista de click (mono) com acento no 1º tempo do compasso
export function makeClickTrack(n, sr, bpm, offset, beats) {
  const out = new Float32Array(n);
  const per = 60 / bpm;
  let k = 0;
  for (let t = offset; t * sr < n; t += per, k++) {
    const accent = (k % (beats || 4)) === 0;
    const f = accent ? 1600 : 1000, dur = 0.035, amp = accent ? 0.9 : 0.6;
    const s0 = Math.round(t * sr);
    for (let i = 0; i < dur * sr && s0 + i < n; i++) {
      const env = Math.exp(-i / (sr * 0.008));
      out[s0 + i] += Math.sin(2 * Math.PI * f * i / sr) * env * amp;
    }
  }
  return out;
}
