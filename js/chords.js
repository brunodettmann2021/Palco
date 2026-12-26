// Cifras: leitura do formato "acordes em cima da letra" (Cifra Club etc.) e ChordPro,
// transposição com sustenido/bemol e capotraste, e linha do tempo de acordes.

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const BASE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const SUFFIX = '(?:maj|min|dim|aug|sus|add|m|M|º|°|ø|\\+|-|\\d+|[#b](?=\\d)|\\(|\\)|\\/(?=[#b]?\\d)|,|\\.)*';
const CHORD_RE = new RegExp('^([A-G])([#b]?)(' + SUFFIX + ')(?:\\/([A-G])([#b]?))?$');
const SYMBOL_RE = /^(\||\|\||\/|%|-+|\.{2,}|\*|x\d+|\(?\d+x\)?|\(x\d+\)|N\.?C\.?|\(|\)|:\|\||\|\|:)$/i;
const SECTION_WORDS = 'intro|introdu[cç][aã]o|verso|estrofe|primeira parte|segunda parte|terceira parte|parte \\d+|pr[eé][- ]?refr[aã]o|refr[aã]o|ponte|solo|final|outro|interl[uú]dio|bridge|chorus|verse|pre-chorus|riff|base|coda|fim|vamp|tag';
const SECTION_COLON_RE = new RegExp('^\\s*(' + SECTION_WORDS + ')(\\s*\\d+)?\\s*:\\s*(.*)$', 'i');
const TAB_RE = /^\s*[eEBGDAb]\s?\|[-0-9hpbrx\/\\|~()\s.]*$|^\s*Parte \d+ de \d+\s*$/;

export function parseChord(s) {
  let t = String(s).trim();
  if (t.length > 2 && t[0] === '(' && t[t.length - 1] === ')') t = t.slice(1, -1);
  const m = CHORD_RE.exec(t);
  if (!m) return null;
  return { root: m[1] + m[2], suffix: m[3] || '', bass: m[4] ? m[4] + (m[5] || '') : '' };
}
export function isChord(s) { return !!parseChord(s); }

export function noteIndex(n) {
  if (!n) return -1;
  let i = BASE[n[0].toUpperCase()];
  if (i == null) return -1;
  if (n[1] === '#') i++; else if (n[1] === 'b') i--;
  return (i + 12) % 12;
}
export function noteName(i, flats) { return (flats ? FLAT : SHARP)[((i % 12) + 12) % 12]; }

export function transposeChord(chord, semis, flats) {
  const p = parseChord(chord);
  if (!p) return chord;
  const wrap = chord.startsWith('(') && chord.endsWith(')');
  let out = noteName(noteIndex(p.root) + semis, flats) + p.suffix;
  if (p.bass) out += '/' + noteName(noteIndex(p.bass) + semis, flats);
  return wrap ? '(' + out + ')' : out;
}

// tonalidade -> usa bemóis?
const FLAT_KEYS = ['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm'];
export function keyUsesFlats(key) {
  if (!key) return false;
  const p = parseChord(key.trim());
  if (!p) return false;
  const minor = /^m(?!aj)/.test(p.suffix);
  const name = noteName(noteIndex(p.root), true) + (minor ? 'm' : '');
  return FLAT_KEYS.includes(name);
}
export function transposeKey(key, semis, pref) {
  if (!key) return '';
  const p = parseChord(key.trim());
  if (!p) return key;
  const minor = /^m(?!aj)/.test(p.suffix);
  let flats;
  if (pref === 'b') flats = true; else if (pref === '#') flats = false;
  else {
    const i = noteIndex(p.root) + semis;
    flats = keyUsesFlats(noteName(i, true) + (minor ? 'm' : ''));
  }
  return noteName(noteIndex(p.root) + semis, flats) + (minor ? 'm' : '');
}

function tokenize(line) {
  const out = []; const re = /\S+/g; let m;
  while ((m = re.exec(line))) out.push({ pos: m.index, text: m[0] });
  return out;
}

function chordLineTokens(line) {
  const toks = tokenize(line);
  if (!toks.length) return null;
  let chords = 0, words = 0;
  const out = [];
  for (const t of toks) {
    if (SYMBOL_RE.test(t.text)) { out.push({ pos: t.pos, c: t.text, raw: true }); continue; }
    // "C|G" ou "C/G/Am" em sequência: tenta separar por |
    if (isChord(t.text)) { chords++; out.push({ pos: t.pos, c: t.text }); continue; }
    const parts = t.text.split('|').filter(Boolean);
    if (parts.length > 1 && parts.every(isChord)) {
      let off = 0;
      for (const p of t.text.split('|')) { if (p) { chords++; out.push({ pos: t.pos + off, c: p }); } off += p.length + 1; }
      continue;
    }
    words++;
  }
  if (chords === 0 || words > 0) return null;
  return out;
}

function sectionRow(name) { return { type: 'section', name: name.trim() }; }

// Converte linha ChordPro "Eu [C]vou [G]lá" em {chords, lyric}
function chordProLine(line) {
  const chords = []; let lyric = ''; let i = 0;
  const re = /\[([^\]]+)\]/g; let m;
  while ((m = re.exec(line))) {
    lyric += line.slice(i, m.index);
    chords.push({ pos: lyric.length, c: m[1].trim() });
    i = m.index + m[0].length;
  }
  lyric += line.slice(i);
  // evita acordes colados: empurra posições
  let last = -2;
  for (const c of chords) { if (c.pos <= last) c.pos = last + 1; last = c.pos + c.c.length; }
  return { chords, lyric: lyric.replace(/\s+$/, '') };
}

export function parseChart(text) {
  const rows = [];
  const meta = {};
  const lines = String(text || '').replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
  const hasChordPro = lines.some(l => (l.match(/\[[^\]\s]{1,12}\]/g) || []).some(x => isChord(x.slice(1, -1))) && l.replace(/\[[^\]]*\]/g, '').trim().length > 0 && !/^\s*\[[^\]]+\]\s*$/.test(l));
  let pendingChords = null;
  const flush = () => { if (pendingChords) { rows.push({ type: 'line', chords: pendingChords, lyric: '' }); pendingChords = null; } };

  for (let raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const trimmed = line.trim();
    // diretivas ChordPro
    const dir = /^\{\s*([a-z_]+)\s*(?::\s*(.*?))?\s*\}$/i.exec(trimmed);
    if (dir) {
      flush();
      const k = dir[1].toLowerCase(), v = dir[2] || '';
      if (k === 't' || k === 'title') meta.title = v;
      else if (k === 'st' || k === 'subtitle' || k === 'artist') meta.artist = v;
      else if (k === 'key') meta.key = v;
      else if (k === 'soc' || k === 'start_of_chorus') rows.push(sectionRow(v || 'Refrão'));
      else if (k === 'sov' || k === 'start_of_verse') rows.push(sectionRow(v || 'Verso'));
      else if (k === 'sob' || k === 'start_of_bridge') rows.push(sectionRow(v || 'Ponte'));
      else if (k === 'c' || k === 'comment' || k === 'ci' || k === 'comment_italic') rows.push(sectionRow(v));
      continue;
    }
    if (!trimmed) { flush(); if (rows.length && rows[rows.length - 1].type !== 'blank') rows.push({ type: 'blank' }); continue; }
    // [Seção] possivelmente seguida de acordes
    const sec = /^\s*\[([^\]]+)\]\s*(.*)$/.exec(line);
    if (sec && !isChord(sec[1].trim())) {
      flush();
      rows.push(sectionRow(sec[1]));
      if (sec[2].trim()) {
        const ct = chordLineTokens(sec[2]);
        if (ct) rows.push({ type: 'line', chords: ct, lyric: '' });
        else rows.push({ type: 'line', chords: [], lyric: sec[2].trim() });
      }
      continue;
    }
    const col = SECTION_COLON_RE.exec(line);
    if (col) {
      flush();
      rows.push(sectionRow(col[1].charAt(0).toUpperCase() + col[1].slice(1) + (col[2] || '')));
      if (col[3].trim()) {
        const ct = chordLineTokens(col[3]);
        rows.push(ct ? { type: 'line', chords: ct, lyric: '' } : { type: 'line', chords: [], lyric: col[3].trim() });
      }
      continue;
    }
    if (TAB_RE.test(line) && /-{3,}/.test(line)) { flush(); rows.push({ type: 'tab', text: line }); continue; }
    if (hasChordPro && /\[[^\]]+\]/.test(line)) {
      flush();
      const cp = chordProLine(line);
      rows.push({ type: 'line', chords: cp.chords, lyric: cp.lyric });
      continue;
    }
    const ct = chordLineTokens(line);
    if (ct) { flush(); pendingChords = ct; continue; }
    // linha de letra
    rows.push({ type: 'line', chords: pendingChords || [], lyric: line });
    pendingChords = null;
  }
  flush();
  while (rows.length && rows[rows.length - 1].type === 'blank') rows.pop();
  while (rows.length && rows[0].type === 'blank') rows.shift();
  rows.forEach(r => { if (r.type === 'line') r.t = null; });
  return { rows, meta };
}

// monta a linha de acordes (texto monoespaçado) já transpostos
export function renderChordLine(chords, semis, flats) {
  let s = '';
  for (const ch of chords) {
    const txt = ch.raw ? ch.c : transposeChord(ch.c, semis, flats);
    let pos = ch.pos;
    if (s.length > 0 && pos <= s.length) pos = s.length + 1;
    s = s.padEnd(pos, ' ') + txt;
  }
  return s;
}

export function isTimeable(row) { return row && row.type === 'line' && (row.lyric.trim() || row.chords.some(c => !c.raw)); }

// Linha do tempo aproximada de acordes: distribui cada acorde dentro do intervalo da linha,
// proporcional à posição (coluna) dele.
export function chordTimeline(rows, defaultDur) {
  const out = [];
  const timed = [];
  rows.forEach((r, i) => { if (isTimeable(r) && r.t != null) timed.push(i); });
  for (let k = 0; k < timed.length; k++) {
    const r = rows[timed[k]];
    const t0 = r.t;
    const t1 = k + 1 < timed.length ? rows[timed[k + 1]].t : t0 + (defaultDur || 4);
    const span = Math.max(0.1, t1 - t0);
    const cs = r.chords.filter(c => !c.raw);
    if (!cs.length) continue;
    const L = Math.max(r.lyric.length, cs[cs.length - 1].pos + 1, 1);
    cs.forEach((c, j) => {
      const frac = r.lyric.trim() ? c.pos / L : j / cs.length;
      out.push({ t: t0 + frac * span, c: c.c, row: timed[k] });
    });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

// texto de volta (formato cifra comum) a partir das linhas — usado em exportação
export function rowsToText(rows, semis, flats) {
  const out = [];
  for (const r of rows) {
    if (r.type === 'section') out.push('[' + r.name + ']');
    else if (r.type === 'blank') out.push('');
    else if (r.type === 'tab') out.push(r.text);
    else {
      if (r.chords.length) out.push(renderChordLine(r.chords, semis || 0, flats));
      if (r.lyric) out.push(r.lyric);
    }
  }
  return out.join('\n');
}

export function firstChord(rows) {
  for (const r of rows) if (r.type === 'line') for (const c of r.chords) if (!c.raw) return c.c;
  return '';
}
