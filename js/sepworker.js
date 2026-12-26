// Web Worker da separação por IA. Recebe o áudio (44,1 kHz, L/R), roda o HTDemucs 6 fontes
// e devolve as pistas já em MP3: Click, Bateria e Baixo, Voz, Violão/Guitarra, Outros.
import { separate, detectBeat, makeClickTrack, SOURCES } from './sepcore.js';

const ORT_VER = '1.20.1';
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VER}/dist/`;
const MODEL_URL = 'https://huggingface.co/sterlbuck/ez-ear-models/resolve/main/htdemucs_6s_web.onnx';
const MODEL_CACHE = 'palco-modelos-v1';
const MODEL_SIZE = 124201464;

let ort = null, session = null, provider = '', lame = null, cancelled = false;
const post = (o, t) => self.postMessage(o, t || []);
const status = (msg, extra) => post(Object.assign({ type: 'status', msg }, extra || {}));

async function loadOrt() {
  if (ort) return ort;
  ort = await import(ORT_BASE + 'ort.webgpu.min.mjs');
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  return ort;
}

async function loadModelBytes() {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch (e) {}
  if (cache) {
    const hit = await cache.match(MODEL_URL);
    if (hit) { status('Abrindo o modelo de IA…'); return new Uint8Array(await hit.arrayBuffer()); }
  }
  status('Baixando o modelo de IA (124 MB, só na primeira vez)…', { pct: 0 });
  const r = await fetch(MODEL_URL);
  if (!r.ok) throw new Error('Não consegui baixar o modelo (' + r.status + ').');
  const total = +r.headers.get('content-length') || MODEL_SIZE;
  const reader = r.body.getReader();
  const chunks = []; let got = 0, lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    const pct = Math.floor(got / total * 100);
    if (pct !== lastPct) { lastPct = pct; status(`Baixando o modelo de IA… ${pct}% (só na primeira vez)`, { pct }); }
    if (cancelled) throw new Error('Cancelado');
  }
  const bytes = new Uint8Array(got);
  let o = 0; for (const c of chunks) { bytes.set(c, o); o += c.length; }
  if (cache) { try { await cache.put(MODEL_URL, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })); } catch (e) {} }
  return bytes;
}

async function makeSession(bytes, wantGpu) {
  const eps = wantGpu ? ['webgpu'] : ['wasm'];
  const s = await ort.InferenceSession.create(bytes, { executionProviders: eps, graphOptimizationLevel: 'all' });
  provider = wantGpu ? 'webgpu' : 'wasm';
  return s;
}

function lameLoad() {
  if (lame) return lame;
  return fetch(new URL('../vendor/lame.min.js', import.meta.url)).then(r => r.text()).then(code => { (0, eval)(code); lame = self.lamejs; return lame; });
}

function toMp3(chs, sr, kbps) {
  const enc = new lame.Mp3Encoder(chs.length, sr, kbps);
  const n = chs[0].length, B = 1152 * 32;
  const parts = [];
  const i16 = chs.map(() => new Int16Array(B));
  for (let i = 0; i < n; i += B) {
    const m = Math.min(B, n - i);
    for (let c = 0; c < chs.length; c++) {
      const src = chs[c], dst = i16[c];
      for (let j = 0; j < m; j++) { let v = src[i + j]; v = v > 1 ? 1 : v < -1 ? -1 : v; dst[j] = v * 32767; }
    }
    const buf = chs.length === 2 ? enc.encodeBuffer(i16[0].subarray(0, m), i16[1].subarray(0, m)) : enc.encodeBuffer(i16[0].subarray(0, m));
    if (buf.length) parts.push(new Uint8Array(buf));
  }
  const f = enc.flush(); if (f.length) parts.push(new Uint8Array(f));
  return new Blob(parts, { type: 'audio/mpeg' });
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'cancel') { cancelled = true; return; }
  if (m.type !== 'run') return;
  cancelled = false;
  try {
    const L = m.L, R = m.R, sr = 44100;
    status('Preparando o motor de IA…');
    await loadOrt();
    const bytes = await loadModelBytes();
    status('Carregando o modelo…');
    const hasGpu = !!(self.navigator && navigator.gpu);
    session = null;
    if (hasGpu && m.gpu !== false) { try { session = await makeSession(bytes, true); } catch (err) { session = null; } }
    if (!session) session = await makeSession(bytes, false);
    // grupos pedidos: bateria+baixo, voz, violão/guitarra, outros(+teclado)
    const idx = (n) => SOURCES.indexOf(n);
    const groups = [[idx('drums'), idx('bass')], [idx('vocals')], [idx('guitar')], [idx('other'), idx('piano')]];
    const names = ['Bateria e Baixo', 'Voz', 'Violão-Guitarra', 'Outros (teclado, cordas, efeitos)'];
    const t0 = Date.now();
    const onProg = (p, ms, k, n) => {
      const el = (Date.now() - t0) / k, rest = Math.max(0, Math.round(el * (n - k) / 1000));
      const mm = Math.floor(rest / 60), ss = rest % 60;
      status(`Separando com IA (${provider === 'webgpu' ? 'placa de vídeo' : 'processador'})… ${Math.round(p * 100)}% · faltam ~${mm ? mm + ' min ' : ''}${ss}s`, { pct: Math.round(p * 100) });
    };
    let outs;
    try {
      outs = await separate(ort, session, L, R, onProg, { groups, cancelled: () => cancelled });
    } catch (err) {
      if (provider === 'webgpu' && !cancelled) {
        status('A placa de vídeo não deu conta; usando o processador…');
        session = await makeSession(bytes, false);
        outs = await separate(ort, session, L, R, onProg, { groups, cancelled: () => cancelled });
      } else throw err;
    }
    try { await session.release(); } catch (err) {}
    session = null;
    status('Calculando o andamento (BPM)…');
    const beat = m.bpm ? { bpm: m.bpm, offset: m.offset || 0 } : detectBeat(outs[0][0], outs[0][1], sr);
    await lameLoad();
    const files = [];
    if (beat && beat.bpm) {
      status('Gerando o click…');
      const click = makeClickTrack(L.length, sr, beat.bpm, beat.offset, m.beats || 4);
      files.push({ name: 'Click.mp3', track: 'Click', blob: toMp3([click], sr, 96) });
    }
    for (let g = 0; g < outs.length; g++) {
      status(`Gravando “${names[g]}” em MP3 (${g + 1}/${outs.length})…`);
      files.push({ name: names[g] + '.mp3', track: names[g], blob: toMp3(outs[g], sr, 192) });
      outs[g] = null;
    }
    post({ type: 'done', files, bpm: beat ? beat.bpm : 0, offset: beat ? beat.offset : 0, provider });
  } catch (err) {
    post({ type: 'error', msg: err && err.message ? err.message : String(err) });
  }
};
