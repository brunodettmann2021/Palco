// Importação: arquivos soltos, ZIP ou pasta -> pistas; nomes; preset padrão de mix.
import { unzipSync } from '../vendor/fflate.js';

export const AUDIO_RE = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|webm|mp4|weba)$/i;
const LRC_RE = /\.lrc$/i;
const CHART_RE = /\.(cho|chordpro|chopro|crd|pro|cifra)$/i;
const TXT_RE = /\.txt$/i;
const PDF_RE = /\.pdf$/i;

const MIME = { wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', webm: 'audio/webm', mp4: 'audio/mp4', weba: 'audio/webm' };
export function mimeFor(name) { const e = (name.split('.').pop() || '').toLowerCase(); return MIME[e] || 'application/octet-stream'; }
const base = (p) => p.split(/[\\/]/).pop();

// Expande uma lista de File (pode conter ZIPs) em áudios e textos
export async function expandFiles(files, onProgress) {
  const out = { audio: [], lrc: [], charts: [], texts: [], pdfs: [], zipName: '', folderName: '' };
  for (const f of files) {
    const name = f.name || 'arquivo';
    if (f.webkitRelativePath && !out.folderName) out.folderName = f.webkitRelativePath.split('/')[0];
    if (/\.zip$/i.test(name)) {
      out.zipName = out.zipName || name.replace(/\.zip$/i, '');
      onProgress && onProgress('Abrindo ' + name + '…');
      const data = new Uint8Array(await f.arrayBuffer());
      const entries = unzipSync(data, { filter: (e) => !/(^|\/)(__MACOSX|\.)/.test(e.name) && !e.name.endsWith('/') });
      for (const p in entries) {
        const n = base(p);
        if (AUDIO_RE.test(n)) out.audio.push({ name: n, blob: new Blob([entries[p]], { type: mimeFor(n) }) });
        else if (LRC_RE.test(n)) out.lrc.push({ name: n, text: new TextDecoder().decode(entries[p]) });
        else if (CHART_RE.test(n)) out.charts.push({ name: n, text: new TextDecoder().decode(entries[p]) });
        else if (TXT_RE.test(n)) out.texts.push({ name: n, text: new TextDecoder().decode(entries[p]) });
        else if (PDF_RE.test(n)) out.pdfs.push(new File([entries[p]], n, { type: 'application/pdf' }));
      }
    } else if (AUDIO_RE.test(name) || (f.type || '').startsWith('audio/')) {
      out.audio.push({ name, blob: f });
    } else if (LRC_RE.test(name)) out.lrc.push({ name, text: await f.text() });
    else if (CHART_RE.test(name)) out.charts.push({ name, text: await f.text() });
    else if (TXT_RE.test(name)) out.texts.push({ name, text: await f.text() });
    else if (PDF_RE.test(name) || f.type === 'application/pdf') out.pdfs.push(f);
  }
  out.audio.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  return out;
}

function stripExt(n) { return n.replace(/\.[a-z0-9]{2,8}$/i, ''); }

// Nomes de pista a partir dos arquivos: remove prefixo/sufixo comum, números, "_" etc.
export function trackNames(fileNames) {
  let names = fileNames.map(n => stripExt(base(n)));
  if (names.length > 1) {
    let pre = names[0];
    for (const n of names) { let i = 0; while (i < pre.length && i < n.length && pre[i].toLowerCase() === n[i].toLowerCase()) i++; pre = pre.slice(0, i); }
    // só corta em separador
    const cut = Math.max(pre.lastIndexOf(' '), pre.lastIndexOf('-'), pre.lastIndexOf('_'), pre.lastIndexOf('.'), pre.lastIndexOf('('));
    if (cut > 0 && names.every(n => n.length > cut + 1)) names = names.map(n => n.slice(cut + 1));
    let suf = names[0];
    for (const n of names) { let i = 0; while (i < suf.length && i < n.length && suf[suf.length - 1 - i].toLowerCase() === n[n.length - 1 - i].toLowerCase()) i++; suf = suf.slice(suf.length - i); }
    const scut = suf.search(/[\s\-_.(]/);
    if (suf.length && scut >= 0 && names.every(n => n.length > suf.length - scut + 1)) names = names.map(n => n.slice(0, n.length - (suf.length - scut)));
  }
  return names.map(n => {
    let s = n.replace(/[_]+/g, ' ').replace(/^\s*\d{1,3}\s*[-._)]?\s*/, '').replace(/\s+/g, ' ').trim();
    s = s.replace(/^[-–\s]+|[-–\s]+$/g, '');
    if (!s) s = n;
    return s.charAt(0).toUpperCase() + s.slice(1);
  });
}

export function guessTitle(fileNames, zipName, folderName) {
  if (zipName) return zipName.replace(/[_]+/g, ' ').trim();
  if (folderName) return folderName.replace(/[_]+/g, ' ').trim();
  if (fileNames.length === 1) return stripExt(base(fileNames[0])).replace(/[_]+/g, ' ').trim();
  const names = fileNames.map(n => stripExt(base(n)));
  let pre = names[0];
  for (const n of names) { let i = 0; while (i < pre.length && i < n.length && pre[i] === n[i]) i++; pre = pre.slice(0, i); }
  pre = pre.replace(/[\s\-_.(]+$/, '').replace(/[_]+/g, ' ').trim();
  return pre.length >= 3 ? pre : 'Nova música';
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export const DEFAULT_PRESET = {
  apply: true,
  rules: [
    { words: 'click, clique, metronomo, metro, cue, count, contagem', pan: -1, gain: 1, mute: false },
    { words: 'guia, guide, voz guia, vg', pan: -1, gain: 1, mute: false }
  ],
  rest: 'R',              // 'keep' | 'L' | 'C' | 'R'
  restOnlyIfMatched: true
};

export function ruleMatches(rule, trackName) {
  const n = norm(trackName);
  return norm(rule.words).split(',').map(w => w.trim()).filter(Boolean).some(w => n.includes(w));
}

// aplica o preset padrão às pistas (modifica no lugar)
export function applyPreset(tracks, preset) {
  const p = preset || DEFAULT_PRESET;
  let matched = 0;
  const done = new Set();
  for (const t of tracks) {
    const r = (p.rules || []).find(r => ruleMatches(r, t.name));
    if (r) { t.pan = r.pan; t.gain = r.gain != null ? r.gain : 1; t.mute = !!r.mute; matched++; done.add(t); }
  }
  if (p.rest && p.rest !== 'keep' && (!p.restOnlyIfMatched || matched > 0)) {
    const pan = { L: -1, C: 0, R: 1 }[p.rest];
    for (const t of tracks) if (!done.has(t)) t.pan = pan;
  }
  return matched;
}

export function trackColor(name) {
  const n = norm(name);
  if (/click|clique|metro|cue|count|contagem/.test(n)) return '#ff9f1c';
  if (/guia|guide/.test(n)) return '#ffd166';
  if (/bater|drum|kick|bumbo|caixa|snare|perc|loop|hat|prato/.test(n)) return '#ef476f';
  if (/baix|bass|sub/.test(n)) return '#9b5de5';
  if (/tecl|key|piano|synth|pad|org|string|cord/.test(n)) return '#4cc9f0';
  if (/viol|guit|gtr|acust|nylon|ukul/.test(n)) return '#06d6a0';
  if (/voz|vocal|vox|coro|back|bv/.test(n)) return '#f78fb3';
  if (/sopr|metais|horn|sax|trump|brass/.test(n)) return '#f4a261';
  return '#8ecae6';
}
