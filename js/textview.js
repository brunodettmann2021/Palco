// Exibição de letra/cifra que acompanha a música (usada no player e no Modo Palco).
import { renderChordLine, isTimeable, chordTimeline, keyUsesFlats, transposeChord, transposeKey, firstChord } from './chords.js';
import { isLyricTimeable } from './lyrics.js';

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// letra com acordes "em cima da sílaba": quebra em pedaços que podem mudar de linha
// sem desalinhar (corta nos acordes e nos espaços)
function pieces(r, semis, flats) {
  let lyric = r.lyric.replace(/\s+$/, '');
  // acorde caindo num espaço vai para o começo da palavra seguinte
  const chords = r.chords.map(c => {
    let pos = c.pos;
    while (pos < lyric.length && lyric[pos] === ' ' && pos + 1 < lyric.length) pos++;
    if (pos >= lyric.length || lyric[pos] === ' ') pos = c.pos;
    return { ...c, pos };
  }).sort((a, b) => a.pos - b.pos);
  const lastPos = chords.length ? chords[chords.length - 1].pos : 0;
  if (lyric.length <= lastPos) lyric = lyric.padEnd(lastPos + 1, ' ');
  // remove recuo comum à esquerda (alinha o 1º acorde com o começo)
  const lead = lyric.length - lyric.replace(/^\s+/, '').length;
  const cuts = new Set([0, lyric.length]);
  chords.forEach(c => cuts.add(Math.min(c.pos, lyric.length - 1)));
  for (let i = 1; i < lyric.length; i++) if (lyric[i - 1] === ' ' && lyric[i] !== ' ') cuts.add(i);
  const pts = Array.from(cuts).filter(x => x >= lead || x === 0).sort((a, b) => a - b);
  const at = {};
  chords.forEach(c => { const k = Math.max(lead, Math.min(c.pos, lyric.length - 1)); at[k] = (at[k] ? at[k] + ' ' : '') + (c.raw ? c.c : transposeChord(c.c, semis, flats)); });
  // monta os pedaços (texto + acorde em cima)
  const parts = [];
  for (let k = 0; k < pts.length - 1; k++) {
    const a = Math.max(pts[k], k === 0 ? lead : pts[k]), b = pts[k + 1];
    if (b <= a) continue;
    parts.push({ txt: lyric.slice(a, b), ch: at[a] || '' });
  }
  let out = '';
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    let cls = 'pc-p';
    if (p.ch) {
      // espaço de texto até o próximo acorde: se couber, o acorde "flutua" e não abre buraco na palavra
      let room = 0;
      for (let j = k; j < parts.length; j++) { if (j > k && parts[j].ch) break; room += parts[j].txt.length; }
      const last = !parts.slice(k + 1).some(q => q.ch);
      if (last || room >= Math.ceil(p.ch.length * 1.25) + 1) cls += ' ov';
      else if (!/ $/.test(p.txt) && k + 1 < parts.length && !/^ /.test(parts[k + 1].txt)) cls += ' mid';
    } else cls += ' ov';   // sem acorde: não pode alargar o pedaço (era o que abria "J anaina")
    out += `<span class="${cls}"><span class="pc-c">${p.ch ? esc(p.ch) : '&nbsp;'}</span><span class="pc-l">${esc(p.txt).replace(/ /g, '&nbsp;')}</span></span>`;
    if (/ $/.test(p.txt)) out += '<wbr>';
  }
  return out;
}

export function songSemis(song) { return (song.pitch || 0) + (song.chartShift || 0) - (song.capo || 0); }
export function songFlats(song) {
  if (song.accPref === 'b') return true;
  if (song.accPref === '#') return false;
  const key = song.key || (song.chart ? firstChord(song.chart.rows) : '');
  if (!key) return false;
  const k = transposeKey(key, songSemis(song), 'auto');
  return keyUsesFlats(k);
}

export class TextView {
  constructor(el, opts) {
    this.el = el;
    this.opts = opts || {};
    this.song = null;
    this.view = 'both';
    this.kind = 'none';
    this.list = [];
    this.timed = [];       // [{t, idx}] ordenado
    this.cur = -1;
    this.cursor = -1;      // cursor do modo Sincronizar
    this.userScrollUntil = 0;
    this.timeline = [];
    const stop = () => { this.userScrollUntil = performance.now() + 3500; };
    el.addEventListener('wheel', stop, { passive: true });
    el.addEventListener('touchstart', stop, { passive: true });
    el.addEventListener('click', (e) => {
      const r = e.target.closest('[data-i]');
      if (r && this.opts.onRowTap) this.opts.onRowTap(+r.dataset.i, this);
    });
  }

  sourceFor(song, view) {
    const hasLyr = song.lyrics && song.lyrics.lines && song.lyrics.lines.length;
    const hasChart = song.chart && song.chart.rows && song.chart.rows.length;
    if (view === 'lyrics') return hasLyr ? 'lyrics' : hasChart ? 'chart' : 'none';
    return hasChart ? 'chart' : hasLyr ? 'lyrics' : 'none';
  }

  setSong(song, view) {
    this.song = song;
    this.view = view || song.view || 'both';
    this.kind = song ? this.sourceFor(song, this.view) : 'none';
    this.list = this.kind === 'lyrics' ? song.lyrics.lines : this.kind === 'chart' ? song.chart.rows : [];
    this.render();
  }

  isTimeableIdx(i) {
    const it = this.list[i];
    return this.kind === 'lyrics' ? isLyricTimeable(it) : isTimeable(it);
  }

  render() {
    const song = this.song;
    this.cur = -1;
    if (!song || this.kind === 'none') {
      this.el.innerHTML = '<div class="tv-empty">Sem letra nem cifra.<br>Toque em <b>Editar</b> para colar a letra (ou .lrc) e a cifra.</div>';
      this.timed = []; this.timeline = [];
      return;
    }
    const semis = songSemis(song), flats = songFlats(song);
    const showCh = this.view !== 'lyrics', showLy = this.view !== 'chords';
    const html = [];
    if (this.kind === 'lyrics') {
      if (this.view !== 'lyrics' && !(song.chart && song.chart.rows.length)) html.push('<div class="tv-note">Sem cifra para esta música (cole em Editar). Mostrando a letra.</div>');
      this.list.forEach((l, i) => {
        if (!l.text) html.push('<div class="tv-gap"></div>');
        else html.push(`<div class="tv-row${l.t == null ? ' nt' : ''}" data-i="${i}"><div class="ly">${esc(l.text)}</div></div>`);
      });
    } else {
      this.list.forEach((r, i) => {
        if (r.type === 'section') html.push(`<div class="tv-sec">${esc(r.name)}</div>`);
        else if (r.type === 'blank') html.push('<div class="tv-gap"></div>');
        else if (r.type === 'tab') { if (showCh) html.push(`<pre class="tv-tab">${esc(r.text)}</pre>`); }
        else {
          const hasCh = r.chords.length > 0, hasLy = !!r.lyric.trim();
          if (!showCh && !hasLy) return;           // modo letra: pula linhas só de acordes
          if (!showLy && !hasCh) return;           // modo cifra: pula linhas só de letra
          let inner = '';
          let cls = '';
          if (showCh && hasCh && showLy && hasLy) { inner = pieces(r, semis, flats); cls = ' pc'; }
          else if (showCh && hasCh) {
            const txt = showLy ? renderChordLine(r.chords, semis, flats) : r.chords.map(c => c.raw ? c.c : transposeChord(c.c, semis, flats)).join('   ');
            inner = `<div class="ch">${esc(txt)}</div>`;
          } else if (showLy && hasLy) inner = `<div class="ly">${esc(r.lyric.trim())}</div>`;
          html.push(`<div class="tv-row${r.t == null ? ' nt' : ''}${cls}" data-i="${i}">${inner}</div>`);
        }
      });
    }
    this.el.innerHTML = html.join('');
    this.rowEls = {};
    this.el.querySelectorAll('[data-i]').forEach(e => { this.rowEls[e.dataset.i] = e; });
    this.recalcTimes();
    this.applyFont();
    this.setCursor(this.cursor);
  }

  applyFont() {
    const base = this.opts.baseFont || 20;
    const sc = (this.opts.fontScale ? this.opts.fontScale() : 1) || 1;
    this.el.style.fontSize = (base * sc) + 'px';
  }

  recalcTimes() {
    this.timed = [];
    this.list.forEach((it, i) => { if (it && it.t != null && this.isTimeableIdx(i)) this.timed.push({ t: it.t, idx: i }); });
    this.timed.sort((a, b) => a.t - b.t);
    const dflt = this.song && this.song.bpm ? (60 / this.song.bpm) * (this.song.beats || 4) * 2 : 4;
    this.timeline = this.kind === 'chart' ? chordTimeline(this.list, dflt) : [];
    if (this.rowEls) for (const k in this.rowEls) this.rowEls[k].classList.toggle('nt', this.list[k].t == null);
  }

  // marca a linha i com o tempo t
  markRow(i, t) {
    if (!this.list[i]) return;
    this.list[i].t = Math.max(0, Math.round(t * 100) / 100);
    this.recalcTimes();
  }

  nextTimeable(i) { for (let j = i + 1; j < this.list.length; j++) if (this.isTimeableIdx(j)) return j; return -1; }
  prevTimeable(i) { for (let j = i - 1; j >= 0; j--) if (this.isTimeableIdx(j)) return j; return -1; }

  setCursor(i) {
    if (this.rowEls && this.rowEls[this.cursor]) this.rowEls[this.cursor].classList.remove('cursor');
    this.cursor = i;
    if (i >= 0 && this.rowEls && this.rowEls[i]) {
      this.rowEls[i].classList.add('cursor');
      this.scrollTo(this.rowEls[i], true);
    }
  }

  scrollTo(el, force) {
    if (!force && performance.now() < this.userScrollUntil) return;
    const top = el.offsetTop - this.el.clientHeight * 0.33;
    this.el.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  // índice da linha ativa no tempo 'time'
  indexAt(time) {
    const off = (this.song && this.song.lyricOffset) || 0;
    let lo = 0, hi = this.timed.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (this.timed[m].t + off <= time + 1e-6) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans >= 0 ? this.timed[ans].idx : -1;
  }

  update(time) {
    const idx = this.indexAt(time);
    if (idx !== this.cur) {
      if (this.rowEls) {
        const old = this.rowEls[this.cur];
        if (old) old.classList.remove('cur');
        const nw = this.rowEls[idx];
        if (nw) { nw.classList.add('cur'); if (this.cursor < 0) this.scrollTo(nw, false); }
        // linhas anteriores ficam esmaecidas
        for (const k in this.rowEls) this.rowEls[k].classList.toggle('past', idx >= 0 && +k < idx);
      }
      this.cur = idx;
    }
    if (this.opts.onChord) {
      const off = (this.song && this.song.lyricOffset) || 0;
      const tl = this.timeline;
      let lo = 0, hi = tl.length - 1, a = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (tl[m].t + off <= time) { a = m; lo = m + 1; } else hi = m - 1; }
      const semis = songSemis(this.song), flats = songFlats(this.song);
      const now = a >= 0 ? transposeChord(tl[a].c, semis, flats) : '';
      const nx = a + 1 < tl.length ? transposeChord(tl[a + 1].c, semis, flats) : '';
      const key = now + '|' + nx;
      if (key !== this._lastChord) { this._lastChord = key; this.opts.onChord(now, nx, tl.length > 0); }
    }
  }
  scrollBy(dy) { this.userScrollUntil = performance.now() + 3500; this.el.scrollBy({ top: dy, behavior: 'smooth' }); }
}
