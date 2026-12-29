// Repertórios (setlists) e Modo Palco.
import { S, engine, h, $, $$, toast, modal, confirmDlg, promptDlg, setWake, busy, icon } from './ui.js';
import { db, uid } from './db.js';
import { loadSong, nextInSetlist, currentSection, refreshLists, saveSongSoon, prepareSongs } from './songs.js';
import { TextView } from './textview.js';
import { transposeKey } from './chords.js';
import { fmtTime } from './lyrics.js';
import { APP_NAME } from './config.js';
import * as reaper from './reaper.js';
import { togglePlay, nextPart, prevPart, showSong, updateNextSong, startSync, markLine, endSync, saveSettingsSoon } from './player.js';

const btn = (label, onclick, cls, title) => h('button' + (cls ? '.' + cls : ''), { onclick, title: title || '' }, label);

// ---------------- repertórios ----------------
async function saveSetlist(sl) { sl.updatedAt = Date.now(); await db.put('setlists', sl); try { (await import('./github.js')).autoPush('__repertorios__'); } catch (e) {} }

export function renderSetlists() {
  const root = $('#v-setlists');
  root.innerHTML = '';
  const sl = S.setlistOpen && S.setlists.find(s => s.id === S.setlistOpen);
  if (!sl) {
    root.append(h('div.view-head', h('h2', 'Repertórios'), h('div.row-wrap',
      btn('🎛 REAPER', () => reaper.dialog(), 'sm'),
      btn('⚡ Preparar todas', () => prepareSongs(S.songs.map(x => x.id), 'Preparando'), 'sm'),
      btn('+ Novo repertório', newSetlist, 'primary'))));
    if (!S.setlists.length) root.append(h('p.muted', 'Crie um repertório (ex.: “Casamento sábado”) e adicione as músicas na ordem do show.'));
    S.setlists.forEach(s => root.append(h('div.card', { onclick: () => { S.setlistOpen = s.id; renderSetlists(); } },
      h('div.card-main', h('b', s.name), h('span.muted', s.songIds.length + ' músicas')),
      btn('⚡', (e) => { e.stopPropagation(); prepareSongs(s.songIds.slice(), 'Preparando “' + s.name + '”'); }, 'icon', 'Preparar as músicas deste repertório'),
      btn('▶ Palco', (e) => { e.stopPropagation(); startSetlist(s, 0, true); }, 'accent'))));
    return;
  }
  const songs = sl.songIds.map(id => S.songs.find(s => s.id === id)).filter(Boolean);
  const toggle = (label, key) => {
    const b = h('button.tg' + (sl[key] ? '.on' : ''), { onclick: async () => { sl[key] = !sl[key]; await saveSetlist(sl); renderSetlists(); } }, label);
    return b;
  };
  const gap = h('input', { type: 'number', min: 0, max: 60, value: sl.gap != null ? sl.gap : 3, onchange: async () => { sl.gap = Math.max(0, +gap.value || 0); await saveSetlist(sl); } });
  root.append(
    h('div.view-head', btn('← Voltar', () => { S.setlistOpen = null; renderSetlists(); }), h('h2', sl.name),
      btn('Renomear', async () => { const n = await promptDlg('Renomear repertório', 'Nome', sl.name); if (n) { sl.name = n; await saveSetlist(sl); renderSetlists(); } }, 'sm')),
    h('div.row-wrap',
      btn('▶ Modo Palco', () => startSetlist(sl, 0, true), 'accent big'),
      btn('Abrir no player', () => startSetlist(sl, 0, false)),
      btn('⚡ Preparar para o show', () => prepareSongs(sl.songIds.slice(), 'Preparando “' + sl.name + '”'))),
    h('div.row-wrap',
      toggle('Seguir sozinho para a próxima', 'autoNext'),
      toggle('Já começar a tocar a próxima', 'autoPlay'),
      h('label.inline', 'Intervalo (s) ', gap)),
    h('div.setlist', songs.length ? songs.map((s, i) => h('div.list-row',
      h('span.num', String(i + 1)),
      h('button.link.grow', { onclick: () => startSetlist(sl, i, false) }, h('b', s.title), h('span.muted', [s.key ? ' · ' + transposeKey(s.key, s.pitch || 0, s.accPref) : '', s.bpm ? ' · ' + Math.round(s.bpm * (s.tempo || 1)) + ' BPM' : ''].join(''))),
      btn('↑', () => move(sl, i, -1), 'sm'), btn('↓', () => move(sl, i, 1), 'sm'),
      btn('✕', async () => { sl.songIds.splice(i, 1); await saveSetlist(sl); renderSetlists(); }, 'sm'))) : h('p.muted', 'Nenhuma música ainda.')),
    h('div.row-wrap', btn('+ Adicionar músicas', () => addSongs(sl), 'primary'),
      btn('Excluir repertório', async () => { if (await confirmDlg('Excluir o repertório “' + sl.name + '”? (as músicas continuam na biblioteca)', 'Excluir', true)) { await db.del('setlists', sl.id); await refreshLists(); S.setlistOpen = null; renderSetlists(); } }, 'danger'))
  );
}
async function move(sl, i, d) {
  const j = i + d; if (j < 0 || j >= sl.songIds.length) return;
  [sl.songIds[i], sl.songIds[j]] = [sl.songIds[j], sl.songIds[i]];
  await saveSetlist(sl); renderSetlists();
}
async function newSetlist() {
  const n = await promptDlg('Novo repertório', 'Nome', 'Show ' + new Date().toLocaleDateString('pt-BR'));
  if (!n) return;
  const sl = { id: uid('set'), name: n, songIds: [], autoNext: true, autoPlay: false, gap: 3, createdAt: Date.now() };
  await saveSetlist(sl); await refreshLists();
  S.setlistOpen = sl.id; renderSetlists();
}
export async function addSongs(sl) {
  if (!S.songs.length) { toast('A biblioteca está vazia.'); return; }
  const chosen = new Set();
  const ok = await modal('Adicionar ao repertório', (close) => [
    h('div.pick-list', S.songs.map(s => {
      const cb = h('input', { type: 'checkbox', onchange: () => cb.checked ? chosen.add(s.id) : chosen.delete(s.id) });
      return h('label.list-row', cb, h('span.grow', s.title, h('span.muted', s.artist ? ' · ' + s.artist : '')), sl.songIds.includes(s.id) ? h('span.badge', 'já está') : null);
    })),
    h('div.row-end', btn('Cancelar', () => close(false)), btn('Adicionar', () => close(true), 'primary'))
  ], { noFocus: true });
  if (!ok || !chosen.size) return;
  S.songs.filter(s => chosen.has(s.id)).forEach(s => sl.songIds.push(s.id));
  await saveSetlist(sl); renderSetlists();
}

export async function startSetlist(sl, idx, stage) {
  if (!sl.songIds.length) { toast('Repertório vazio.'); return; }
  S.setlistCtx = { id: sl.id, idx };
  try { await loadSong(sl.songIds[idx]); } catch (e) { busy(null); toast(e.message); return; }
  const app = await import('./app.js');
  app.go('player');
  showSong();
  if (stage) openStage();
}

// ---------------- Modo Palco ----------------
let tv = null;
const st = {};
let clockT = 0;

function buildStage() {
  const root = $('#stage');
  root.innerHTML = '';
  st.pos = h('span.st-pos'); st.title = h('div.st-title'); st.info = h('span.st-info'); st.clock = h('span.st-clock');
  st.next = h('div.st-next');
  st.now = h('div.st-chord-now'); st.nx = h('div.st-chord-next');
  st.chords = h('div.st-chords', st.now, h('span.st-arrow', '→'), st.nx);
  st.text = h('div.st-text.tv');
  st.part = h('span.st-part'); st.time = h('span.st-time');
  st.bar = h('div.st-bar-fill');
  st.play = h('button.st-play', { onclick: togglePlay }, icon('play')); st.playIco = 'play';
  st.viewBtn = btn('', cycleView, 'st-small');
  st.syncBtn = btn('Sincronizar', () => { if (S.sync) endSync(); else startSync(); updateSyncBtn(); }, 'st-small');
  st.mark = h('button.st-mark', { onclick: () => { markLine(); updateSyncBtn(); } }, 'MARCAR');
  st.mark.hidden = true;
  st.prevSong = btn([icon('start'), h('span', 'Música')], () => goSong(-1), 'st-btn');
  st.nextSong = btn([h('span', 'Música'), icon('end')], () => goSong(1), 'st-btn');
  root.append(
    h('div.st-top',
      btn('✕ Sair', closeStage, 'st-small'),
      st.pos, st.title, st.info, st.clock),
    h('div.st-sub', st.next, h('div.st-tools', btn('A−', () => font(-0.15), 'st-small'), btn('A+', () => font(0.15), 'st-small'), st.viewBtn, st.syncBtn)),
    st.chords,
    st.text,
    st.mark,
    h('div.st-progress', h('div.st-bar', st.bar), h('div.st-pt', st.part, st.time)),
    h('div.st-bottom',
      st.prevSong, btn([icon('rew'), h('span', 'Parte')], prevPart, 'st-btn'), st.play, btn([h('span', 'Parte'), icon('ff')], nextPart, 'st-btn'), st.nextSong));
  tv = new TextView(st.text, {
    baseFont: 22,
    fontScale: () => S.settings.stageFont,
    onRowTap: (i, view) => {
      if (S.sync) { view.setCursor(i); markLine(); return; }
      const it = view.list[i];
      if (it && it.t != null) engine.seek(Math.max(0, it.t + (S.song.lyricOffset || 0)));
    },
    onChord: (now, next, has) => { st.chords.hidden = !has; st.now.textContent = now || '—'; st.nx.textContent = next || ''; }
  });
  window.__stageTV = tv;
}
function updateSyncBtn() {
  st.syncBtn.textContent = S.sync ? 'Concluir sync' : 'Sincronizar';
  st.mark.hidden = !S.sync;
}
function cycleView() {
  const order = ['both', 'lyrics', 'chords'];
  const v = order[(order.indexOf(S.settings.stageView || 'both') + 1) % 3];
  S.settings.stageView = v; saveSettingsSoon();
  stageRefresh();
}
function font(d) { S.settings.stageFont = Math.max(0.6, Math.min(4, Math.round((S.settings.stageFont + d) * 100) / 100)); tv.applyFont(); saveSettingsSoon(); }

export function openStage() {
  if (!S.song) { toast('Abra uma música ou um repertório primeiro.'); return; }
  if (!tv) buildStage();
  S.stage = true;
  $('#stage').hidden = false;
  document.body.classList.add('in-stage');
  try { if (document.documentElement.requestFullscreen && !document.fullscreenElement) document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {}); } catch (e) {}
  setWake(true);
  stageRefresh();
  clearInterval(clockT);
  clockT = setInterval(() => { st.clock.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }, 5000);
  st.clock.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
export function closeStage() {
  if (reaper.R.on) reaper.stop();
  S.stage = false;
  $('#stage').hidden = true;
  document.body.classList.remove('in-stage');
  clearInterval(clockT);
  if (S.sync) endSync();
  try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) {}
  if (!engine.playing) setWake(false);
  showSong();
}

export function stageRefresh(onlyInfo) {
  if (!S.stage || !S.song) return;
  const s = S.song;
  const c = S.setlistCtx;
  const sl = c && S.setlists.find(x => x.id === c.id);
  st.pos.textContent = sl ? `${c.idx + 1}/${sl.songIds.length}` : '';
  st.title.textContent = s.title;
  const p = s.pitch || 0;
  st.info.textContent = [s.key ? 'Tom ' + transposeKey(s.key, p, s.accPref) : (p ? 'Tom ' + (p > 0 ? '+' : '') + p : ''),
    Math.round((s.tempo || 1) * 100) !== 100 ? Math.round((s.tempo || 1) * 100) + '%' : '',
    s.bpm ? Math.round(s.bpm * (s.tempo || 1)) + ' BPM' : '', s.capo ? 'Capo ' + s.capo : ''].filter(Boolean).join(' · ');
  if (reaper.R.on) {
    const nr = reaper.neighbor(1), pr = reaper.neighbor(-1);
    st.next.textContent = nr ? 'Próxima: ' + nr.name : (reaper.R.region ? 'Última região' : 'Fora das regiões — dê play ou vá até uma música no REAPER');
    st.prevSong.disabled = !pr; st.nextSong.disabled = !nr;
    st.viewBtn.textContent = { both: 'Letra + cifra', lyrics: 'Só letra', chords: 'Só cifra' }[S.settings.stageView || 'both'];
    updateSyncBtn();
    if (!onlyInfo) {
      tv.setSong(s, S.settings.stageView || 'both');
      if (s.missing) st.text.replaceChildren(h('div.empty', h('p', 'Sem letra/cifra para “' + s.title + '”.'), h('p.muted', 'Crie a pasta “' + s.title + '” na pasta de músicas, com o PDF da cifra, e toque ↻ Atualizar em Músicas.')));
    }
    return;
  }
  const n = nextInSetlist(1);
  st.next.textContent = n && n.song ? 'Próxima: ' + n.song.title + (n.song.key ? ' (' + transposeKey(n.song.key, n.song.pitch || 0, n.song.accPref) + ')' : '') : (sl ? 'Última música do repertório' : '');
  st.prevSong.disabled = !nextInSetlist(-1);
  st.nextSong.disabled = !n;
  st.viewBtn.textContent = { both: 'Letra + cifra', lyrics: 'Só letra', chords: 'Só cifra' }[S.settings.stageView || 'both'];
  updateSyncBtn();
  if (!onlyInfo) tv.setSong(s, S.settings.stageView || 'both');
}

export async function goSong(delta) {
  if (reaper.R.on) return reaper.goRegion(delta);
  const n = nextInSetlist(delta);
  if (!n) { toast(delta > 0 ? 'Fim do repertório.' : 'Início do repertório.'); return false; }
  hideOverlay();
  if (S.sync) endSync();
  S.setlistCtx.idx = n.idx;
  try { await loadSong(n.id); } catch (e) { busy(null); toast(e.message); return false; }
  showSong();
  updateNextSong();
  stageRefresh();
  return true;
}

export function stageTick() {
  if (!S.stage || !S.song) return;
  const t = engine.time, d = engine.duration;
  tv.update(t);
  const pi = engine.playing ? 'pause' : 'play';
  if (st.playIco !== pi) { st.playIco = pi; st.play.replaceChildren(icon(pi)); }
  st.play.classList.toggle('on', engine.playing);
  st.bar.style.width = (d ? t / d * 100 : 0) + '%';
  st.time.textContent = fmtTime(t) + ' / ' + fmtTime(d);
  const { secs, cur } = currentSection(S.song, t);
  const pn = cur >= 0 ? secs[cur].name + (S.loop ? ' (loop)' : '') : '';
  if (st.part.textContent !== pn) st.part.textContent = pn;
}

// ---------- fim da música / próxima automática ----------
let autoT = 0;
function hideOverlay() { clearInterval(autoT); const o = $('#countin'); o.hidden = true; o.innerHTML = ''; }
export function onEnded() {
  if (S.sync) { endSync(); }
  const c = S.setlistCtx;
  const sl = c && S.setlists.find(x => x.id === c.id);
  if (!sl || !sl.autoNext) { if (!S.stage) setWake(false); return; }
  const n = nextInSetlist(1);
  if (!n) { toast('Fim do repertório 🎉', 4000); return; }
  let left = sl.gap != null ? sl.gap : 3;
  const o = $('#countin');
  const draw = () => {
    o.innerHTML = '';
    o.append(h('div.ci-box', h('div.ci-label', 'Próxima'), h('div.ci-song', n.song ? n.song.title : ''), h('div.ci-num', String(left)),
      h('div.row-center', btn('Cancelar', hideOverlay, 'st-small'), btn('Ir agora', () => { left = 0; tick(); }, 'st-small'))));
  };
  const tick = async () => {
    if (left <= 0) {
      hideOverlay();
      const ok = await goSong(1);
      if (ok && sl.autoPlay) togglePlay();
      return;
    }
    draw(); left--;
  };
  o.hidden = false;
  tick();
  autoT = setInterval(tick, 1000);
}

// contagem visual
let ciHide = 0;
export function onCountBeat(m) {
  const o = $('#countin');
  clearTimeout(ciHide);
  o.hidden = false;
  o.innerHTML = '';
  o.append(h('div.ci-box.ci-count', h('div.ci-num', String(m.total - m.n + 1)), h('div.ci-label', 'contagem')));
  const beat = S.song && S.song.bpm ? 60 / (S.song.bpm * (S.song.tempo || 1)) : 0.5;
  ciHide = setTimeout(() => { if (m.n >= m.total) { o.hidden = true; o.innerHTML = ''; } }, beat * 1000 * 0.95);
}

export function stageScroll(dy) { if (S.stage && tv) tv.scrollBy(dy); }
