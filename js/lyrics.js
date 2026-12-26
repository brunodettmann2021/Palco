// Letras: .lrc (com tempos) ou texto puro.
export function fmtTime(t, dec) {
  if (t == null || !isFinite(t)) return '--:--';
  const neg = t < 0; t = Math.abs(t);
  const m = Math.floor(t / 60), s = t - m * 60;
  const ss = dec ? s.toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0');
  return (neg ? '-' : '') + m + ':' + ss;
}

export function parseLRC(text) {
  const lines = [];
  let offset = 0;
  const meta = {};
  let anyTime = false;
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const tags = [];
    let rest = raw;
    let m;
    const re = /^\s*\[(\d{1,3}):(\d{1,2}(?:[.,:]\d{1,3})?)\]/;
    while ((m = re.exec(rest))) {
      tags.push(parseInt(m[1], 10) * 60 + parseFloat(m[2].replace(/[,:]/, '.')));
      rest = rest.slice(m[0].length);
    }
    const mt = /^\s*\[(ti|ar|al|by|offset|length|re|ve):(.*)\]\s*$/i.exec(raw);
    if (!tags.length && mt) {
      const k = mt[1].toLowerCase();
      if (k === 'offset') offset = (parseInt(mt[2], 10) || 0) / 1000;
      else meta[k] = mt[2].trim();
      continue;
    }
    const text = rest.replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
    if (tags.length) { anyTime = true; tags.forEach(t => lines.push({ t, text })); }
    else lines.push({ t: null, text: raw.trim() });
  }
  if (anyTime) {
    // LRC: ordena pelos tempos; linhas sem tempo saem
    const timed = lines.filter(l => l.t != null).sort((a, b) => a.t - b.t);
    // offset LRC positivo = letra adiantada
    timed.forEach(l => { l.t = Math.max(0, l.t - offset); });
    return { lines: timed, meta, timed: true };
  }
  // texto puro: remove brancos repetidos nas pontas
  while (lines.length && !lines[0].text) lines.shift();
  while (lines.length && !lines[lines.length - 1].text) lines.pop();
  const out = [];
  for (const l of lines) { if (!l.text && out.length && !out[out.length - 1].text) continue; out.push(l); }
  return { lines: out, meta, timed: false };
}

export function toLRC(lines, meta) {
  const out = [];
  if (meta && meta.title) out.push('[ti:' + meta.title + ']');
  if (meta && meta.artist) out.push('[ar:' + meta.artist + ']');
  for (const l of lines) {
    if (l.t == null) { out.push(l.text); continue; }
    const m = Math.floor(l.t / 60), s = l.t - m * 60;
    out.push('[' + String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0') + ']' + l.text);
  }
  return out.join('\n');
}

export function isLyricTimeable(l) { return l && l.text && l.text.trim().length > 0; }
