// Separação por IA (lado da tela): decodifica o áudio, manda para o worker e mostra o progresso.
import { h, $, busy, toast, setWake, S } from './ui.js';

const TRACK_NAMES = { 'Violão-Guitarra': 'Violão/Guitarra' };

async function decode44k(blob) {
  const buf = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let ab;
  try { ab = await ctx.decodeAudioData(buf); } finally { try { ctx.close(); } catch (e) {} }
  if (ab.sampleRate === 44100 && ab.numberOfChannels >= 1) {
    const L = new Float32Array(ab.getChannelData(0));
    const R = ab.numberOfChannels > 1 ? new Float32Array(ab.getChannelData(1)) : new Float32Array(L);
    return { L, R, duration: ab.duration };
  }
  const len = Math.ceil(ab.duration * 44100);
  const off = new OfflineAudioContext(2, len, 44100);
  const src = off.createBufferSource(); src.buffer = ab; src.connect(off.destination); src.start();
  const r = await off.startRendering();
  return { L: new Float32Array(r.getChannelData(0)), R: new Float32Array(r.getChannelData(1)), duration: ab.duration };
}

// Devolve { files:[{name, track, blob}], bpm, offset } ou null se cancelado
export async function separateBlob(blob, opts = {}) {
  busy('Lendo o áudio…');
  let dec;
  try { dec = await decode44k(blob); } catch (e) { busy(null); throw new Error('Não consegui ler esse áudio: ' + e.message); }
  if (dec.duration > 12 * 60) { busy(null); throw new Error('Áudio muito longo (máx. 12 min).'); }
  const worker = new Worker(new URL('./sepworker.js', import.meta.url), { type: 'module' });
  let wake = false;
  try { await setWake(true); wake = true; } catch (e) {}
  return new Promise((resolve, reject) => {
    let done = false;
    const cancelBtn = h('button.danger.sm', { onclick: () => { worker.postMessage({ type: 'cancel' }); finish(null); toast('Separação cancelada.'); } }, 'Cancelar');
    const show = (msg) => {
      busy(msg);
      const box = $('#busy .busy-box');
      if (box) box.append(h('p.hint', 'Deixe esta tela aberta até terminar.'), cancelBtn);
    };
    const finish = (val, err) => {
      if (done) return; done = true;
      try { worker.terminate(); } catch (e) {}
      busy(null);
      if (wake && !(S.stage || (window.__palco && window.__palco.engine.playing))) setWake(false).catch(() => {});
      if (err) reject(err); else resolve(val);
    };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'status') show(m.msg);
      else if (m.type === 'done') finish({ files: m.files.map(f => ({ name: f.name, track: TRACK_NAMES[f.track] || f.track, blob: f.blob })), bpm: m.bpm, offset: m.offset, provider: m.provider });
      else if (m.type === 'error') finish(null, new Error(m.msg));
    };
    worker.onerror = (e) => finish(null, new Error(e.message || 'Erro no processamento.'));
    show('Preparando…');
    worker.postMessage({ type: 'run', L: dec.L, R: dec.R, beats: opts.beats || 4, bpm: opts.bpm || 0, offset: opts.offset || 0 }, [dec.L.buffer, dec.R.buffer]);
  });
}
