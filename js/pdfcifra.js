// Importa o PDF do Cifra Club: separa cifra (texto colorido) e letra (texto preto)
// lendo a cor e a posição de cada trecho de texto do PDF. Gera texto no formato
// "acordes na linha de cima da letra", que o app já entende.

const PDFJS_URL = new URL('../vendor/pdf.min.mjs', import.meta.url).href;
const WORKER_URL = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

let pdfjsP = null;
function loadPdfjs() {
  if (!pdfjsP) pdfjsP = import(PDFJS_URL).then(m => { m.GlobalWorkerOptions.workerSrc = WORKER_URL; return m; });
  return pdfjsP;
}

export async function cifraFromPdf(file, onProgress) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    onProgress && onProgress(`Lendo página ${i}/${doc.numPages}…`);
    const p = await doc.getPage(i);
    const ol = await p.getOperatorList();
    const vp = p.getViewport({ scale: 1 });
    pages.push({ fnArray: ol.fnArray, argsArray: ol.argsArray, height: vp.viewBox[3] - vp.viewBox[1], width: vp.viewBox[2] - vp.viewBox[0] });
  }
  try { doc.destroy(); } catch (e) {}
  return parsePages(pages, pdfjs.OPS);
}

// ---------------- matemática de matrizes ----------------
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const isColored = (c) => c && (Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])) > 50;
const rgbOf = (a) => [a[0], a[1], a[2]].map(Number);

// Extrai trechos de texto {x, y, size, cw, text, colored} de uma página (coordenadas com y para baixo)
function pageSegments(pg, OPS) {
  const segs = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let fill = [0, 0, 0];
  let fontSize = 12, tm = [1, 0, 0, 1, 0, 0], lm = [1, 0, 0, 1, 0, 0], hscale = 1, cursorX = 0;
  const { fnArray, argsArray } = pg;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], a = argsArray[i];
    switch (fn) {
      case OPS.save: stack.push({ ctm: ctm.slice(), fill: fill.slice() }); break;
      case OPS.restore: { const s = stack.pop(); if (s) { ctm = s.ctm; fill = s.fill; } break; }
      case OPS.transform: ctm = mul(ctm, a); break;
      case OPS.setFillRGBColor: fill = rgbOf(a); break;
      case OPS.setFillGray: fill = [a[0] * 255, a[0] * 255, a[0] * 255]; break;
      case OPS.setFillCMYKColor: { const [c, m, y, k] = a; fill = [255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k)]; break; }
      case OPS.beginText: tm = [1, 0, 0, 1, 0, 0]; lm = tm.slice(); cursorX = 0; break;
      case OPS.setFont: fontSize = a[1]; break;
      case OPS.setHScale: hscale = (a[0] || 100) / 100; break;
      case OPS.setTextMatrix: tm = a.slice(0, 6); lm = tm.slice(); cursorX = 0; break;
      case OPS.moveText: lm = mul(lm, [1, 0, 0, 1, a[0], a[1]]); tm = lm.slice(); cursorX = 0; break;
      case OPS.setLeadingMoveText: lm = mul(lm, [1, 0, 0, 1, a[0], a[1]]); tm = lm.slice(); cursorX = 0; break;
      case OPS.nextLine: break;
      case OPS.showText:
      case OPS.showSpacedText: {
        const glyphs = a[0] || [];
        let text = '', w = 0, startX = cursorX;
        const colored = [];
        for (const g of glyphs) {
          if (typeof g === 'number') { cursorX -= g / 1000 * fontSize * hscale; continue; }
          if (!g) continue;
          const u = g.unicode || '';
          text += u;
          for (let k = 0; k < u.length; k++) colored.push(isColored(fill));
          const adv = (g.width || 0) / 1000 * fontSize * hscale;
          cursorX += adv; w += adv;
        }
        if (!text) break;
        const m = mul(ctm, mul(tm, [1, 0, 0, 1, startX, 0]));
        const scale = Math.hypot(m[0], m[1]) || 1;
        // espaço do usuário PDF (y para cima) -> y para baixo
        const x = m[4], y = pg.height - m[5];
        const n = text.length;
        segs.push({ x, y, size: fontSize * scale, cw: n ? (w * scale / n) : 0, text, colored, color: fill.slice() });
        break;
      }
    }
  }
  return segs;
}

function mode(arr) {
  const c = new Map();
  let best = null, bn = 0;
  for (const v of arr) { const k = Math.round(v * 10) / 10; const n = (c.get(k) || 0) + 1; c.set(k, n); if (n > bn) { bn = n; best = k; } }
  return best;
}

// Separa em colunas: pega os x de início mais frequentes
function columnLefts(segs, pageW) {
  const starts = new Map();
  segs.forEach(s => { if (!s.text.trim()) return; const k = Math.round(s.x); starts.set(k, (starts.get(k) || 0) + 1); });
  const sorted = [...starts.entries()].sort((a, b) => b[1] - a[1]);
  if (!sorted.length) return [0];
  const c0 = sorted[0][0];
  const second = sorted.find(([x, n]) => Math.abs(x - c0) > pageW * 0.25 && n >= Math.max(3, sorted[0][1] * 0.15));
  if (!second) return [Math.min(...segs.map(s => s.x))];
  return [Math.min(c0, second[0]), Math.max(c0, second[0])];
}

export function parsePages(pages, OPS) {
  const allSegs = pages.map(pg => pageSegments(pg, OPS));
  const bodySize = mode(allSegs.flat().filter(s => s.text.trim()).map(s => s.size)) || 12;
  const cw = mode(allSegs.flat().filter(s => s.text.trim() && Math.abs(s.size - bodySize) < 0.5 && s.cw > 0).map(s => s.cw)) || bodySize * 0.6;
  const meta = { title: '', artist: '', key: '', capo: 0 };
  const out = [];   // {text, kind: 'chord'|'lyric'|'blank'|'mixed'}

  allSegs.forEach((segs, pi) => {
    const pg = pages[pi];
    const isBody = (s) => Math.abs(s.size - bodySize) <= bodySize * 0.1 && Math.abs(s.cw - cw) <= cw * 0.15;
    let body = segs.filter(s => s.text.length && isBody(s));
    if (pi === 0) {
      // cabeçalho: título, artista, composição, tom, afinação (fontes proporcionais/grandes)
      const all = groupLines(segs.filter(s => s.text.trim()), bodySize);
      const big = all.filter(l => l.some(s => s.size > bodySize * 1.25));
      if (big[0]) meta.title = joinProp(big[0].filter(s => s.size > bodySize * 1.25));
      if (big[1]) meta.artist = joinProp(big[1].filter(s => s.size > bodySize * 1.25));
      let cut = big.length ? Math.max(...big.map(l => l.y)) : -1;
      for (const l of all) {
        if (l.y > pg.height * 0.4) break;
        const t = joinProp(l).replace(/\s+/g, ' ').trim();
        let m;
        if (/^composi[cç][aã]o/i.test(t) || /^afina[cç][aã]o/i.test(t)) cut = Math.max(cut, l.y);
        else if ((m = /^tom\s*:?\s*([A-G][^\s(]*)/i.exec(t))) { meta.key = m[1]; cut = Math.max(cut, l.y); }
        else if ((m = /^capotraste\D*(\d+)/i.exec(t))) { meta.capo = +m[1]; cut = Math.max(cut, l.y); }
      }
      body = body.filter(s => s.y > cut + bodySize * 0.4);
    }
    const lefts = columnLefts(body, pg.width);
    const thr = lefts.length > 1 ? lefts[1] - cw * 0.5 : Infinity;
    const cols = lefts.map((_, ci) => body.filter(s => (ci === 0 ? s.x < thr : s.x >= thr)));
    cols.forEach((cs, ci) => {
      const left = lefts[ci];
      const lines = groupLines(cs, bodySize);
      const gaps = [];
      for (let i = 1; i < lines.length; i++) gaps.push(lines[i].y - lines[i - 1].y);
      const lineGap = Math.min(...gaps.filter(g => g > bodySize * 0.8), bodySize * 1.6) || bodySize * 1.5;
      let prevY = null;
      for (const ln of lines) {
        const { text, colored, nonSpace } = buildLine(ln, left, cw);
        if (!text.trim()) continue;
        const t = text.replace(/\s+$/, '');
        const tt = t.trim();
        if (/cifraclub\.com/i.test(tt) || /^p[aá]gina\s+\d+/i.test(tt)) continue;
        if (prevY != null && ln.y - prevY > lineGap * 1.45 && out.length && out[out.length - 1].kind !== 'blank') out.push({ kind: 'blank', text: '' });
        prevY = ln.y;
        const kind = nonSpace && colored / nonSpace >= 0.8 ? 'chord' : colored === 0 ? 'lyric' : 'mixed';
        out.push({ kind, text: t });
      }
    });
  });

  // linha mista "[Seção] G D" -> seção + linha de acordes; "Tom: Em" etc. já foi tirado
  const rows = [];
  for (const r of out) {
    if (r.kind === 'mixed') {
      const m = /^(\s*\[[^\]]+\])\s*(.*)$/.exec(r.text);
      if (m && m[2].trim()) { rows.push({ kind: 'lyric', text: m[1].trim() }); rows.push({ kind: 'chord', text: ' '.repeat(m[1].length + 1) + m[2] }); continue; }
      rows.push({ kind: 'lyric', text: r.text });
    } else rows.push({ kind: r.kind, text: r.text });
  }

  // desfaz quebras de linha do PDF (linha de letra longa que continuou embaixo)
  const lyricLens = rows.filter(r => r.kind === 'lyric').map(r => r.text.length);
  const W = lyricLens.length ? Math.max(...lyricLens) : 999;
  const merged = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    merged.push(r);
    if (r.kind !== 'lyric' || /^\s*\[/.test(r.text)) continue;
    let j = i + 1, chordCont = null;
    if (rows[j] && rows[j].kind === 'chord') { chordCont = rows[j]; j++; }
    const cont = rows[j];
    if (!cont || cont.kind !== 'lyric') continue;
    const first = cont.text.trim().charAt(0);
    const startsLow = /^[a-zà-ú'"‘“(,.;!?…-]/.test(first);
    if (!startsLow || /^\s*\[/.test(cont.text)) continue;
    if (r.text.trimEnd().length + 1 + cont.text.trim().length <= W * 0.8) continue;
    // junta
    const base = r.text.replace(/\s+$/, '') + ' ';
    const offset = base.length;
    const prevChord = merged.length >= 2 && merged[merged.length - 2].kind === 'chord' ? merged[merged.length - 2] : null;
    if (chordCont) {
      let line = prevChord ? prevChord.text.replace(/\s+$/, '') : '';
      const re = /\S+/g; let mm;
      while ((mm = re.exec(chordCont.text))) {
        let pos = offset + mm.index;
        if (line.length && pos <= line.length) pos = line.length + 1;
        line = line.padEnd(pos, ' ') + mm[0];
      }
      if (prevChord) prevChord.text = line;
      else merged.splice(merged.length - 1, 0, { kind: 'chord', text: line });
    }
    r.text = base + cont.text.trim();
    i = j; // pula as linhas consumidas
  }

  // texto final
  const head = [];
  if (meta.title) head.push(`{title: ${meta.title}}`);
  if (meta.artist) head.push(`{artist: ${meta.artist}}`);
  if (meta.key) head.push(`{key: ${meta.key}}`);
  const bodyTxt = merged.map(r => r.kind === 'blank' ? '' : r.text).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const lyricsTxt = merged.filter(r => r.kind !== 'chord').map(r => r.kind === 'blank' ? '' : r.text.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const chordLines = merged.filter(r => r.kind === 'chord').length;
  return { text: (head.length ? head.join('\n') + '\n\n' : '') + bodyTxt, lyrics: lyricsTxt, meta, chordLines, lyricLines: merged.filter(r => r.kind === 'lyric').length };
}

// junta texto de fonte proporcional, pondo espaço onde há um vão maior
function joinProp(segs) {
  const s = segs.slice().sort((a, b) => a.x - b.x);
  let out = '';
  s.forEach((g, i) => {
    if (i) {
      const p = s[i - 1];
      const gap = g.x - (p.x + p.cw * p.text.length);
      if (gap > g.size * 0.15 && /\S$/.test(out) && /^\S/.test(g.text)) out += ' ';
    }
    out += g.text;
  });
  return out.trim();
}

function groupLines(segs, bodySize) {
  const s = segs.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  const tol = bodySize * 0.35;
  for (const g of s) {
    const L = lines.length ? lines[lines.length - 1] : null;
    if (L && Math.abs(g.y - L.y) <= tol) L.push(g);
    else { const nl = [g]; nl.y = g.y; lines.push(nl); }
  }
  lines.forEach(l => l.sort((a, b) => a.x - b.x));
  return lines;
}

function buildLine(segs, left, cw) {
  const chars = [];
  const mask = [];
  for (const s of segs) {
    let col = Math.max(0, Math.round((s.x - left) / cw));
    for (let k = 0; k < s.text.length; k++, col++) {
      const ch = s.text[k];
      if (ch === ' ' && chars[col] && chars[col] !== ' ') continue;
      while (chars.length < col) { chars.push(' '); mask.push(false); }
      chars[col] = ch; mask[col] = !!s.colored[k];
    }
  }
  let colored = 0, nonSpace = 0;
  chars.forEach((c, i) => { if (c && c.trim()) { nonSpace++; if (mask[i]) colored++; } });
  return { text: chars.map(c => c || ' ').join(''), mask, colored, nonSpace };
}
