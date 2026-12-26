// Palco do Bruno — núcleo do motor de áudio (roda dentro do AudioWorklet,
// ou na thread principal como reserva via ScriptProcessor).
// Mixa todas as pistas num só fluxo estéreo (volume, mute, solo, pan, mono),
// aplica tom/velocidade com SoundTouch (só quando tom≠0 ou vel≠100%),
// gera metrônomo e contagem (count-in) e informa a posição.
import { SoundTouch } from '../vendor/soundtouch.js';

const FEED = 1024;            // quadros de entrada por alimentação do SoundTouch
const I16 = 1 / 32768;

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

export class EngineCore {
  constructor(sampleRate, emit) {
    this.sr = sampleRate;
    this.emit = emit || (() => {});
    this.tracks = [];
    this.length = 0;            // quadros
    this.playing = false;
    this.readPos = 0;           // próximo quadro de origem a ler
    this.heardPos = 0;          // posição (quadros de origem) do que está saindo agora
    this.tempo = 1;
    this.pitch = 0;
    this.st = null;             // SoundTouch ativo (null = sem processamento)
    this.loopA = -1; this.loopB = -1;
    this.masterGain = 1; this.masterCur = 1; this.masterMono = false;
    this.metro = { enabled: false, bpm: 120, beats: 4, offset: 0, gain: 0.8, pan: 0 };
    this.lastBeat = -1;
    this.click = { t: 1e9, len: 0, freq: 1000, amp: 0 };
    this.countLeft = 0; this.countBeatLen = 0; this.countPos = 0; this.countTotal = 0;
    this.feedBuf = new Float32Array(FEED * 2);
    this.tmp = new Float32Array(8192 * 2);
    this.reportEvery = Math.round(sampleRate * 0.05);
    this.reportCount = 0;
    this.peakL = 0; this.peakR = 0;
    this.ended = false;
    this.trigAt = new Int32Array(16); this.trigAcc = new Uint8Array(16); this.nTrig = 0;
  }

  // ---------- mensagens ----------
  handle(m) {
    switch (m.type) {
      case 'load': this.load(m); break;
      case 'unload': this.tracks = []; this.length = 0; this.stopAll(); break;
      case 'track': this.setTrack(m); break;
      case 'tracks': (m.list || []).forEach(t => this.setTrack(t)); break;
      case 'master':
        if (m.gain != null) this.masterGain = m.gain;
        if (m.mono != null) this.masterMono = !!m.mono;
        break;
      case 'play':
        if (this.length > 0) {
          if (this.heardPos >= this.length - 1) this.seekFrames(0);
          this.playing = true; this.ended = false; this.resetBeat();
        }
        this.report(true); break;
      case 'pause': this.playing = false; this.countLeft = 0; this.report(true); break;
      case 'seek': this.seekFrames(Math.round(clamp(m.t, 0, this.length / this.sr) * this.sr)); this.report(true); break;
      case 'tempo': this.setTempoPitch(clamp(+m.value || 1, 0.25, 4), this.pitch); break;
      case 'pitch': this.setTempoPitch(this.tempo, clamp(+m.value || 0, -24, 24)); break;
      case 'loop':
        if (m.a == null || m.b == null || m.b <= m.a) { this.loopA = this.loopB = -1; }
        else { this.loopA = Math.round(m.a * this.sr); this.loopB = Math.round(m.b * this.sr); }
        break;
      case 'metro': Object.assign(this.metro, m.cfg || {}); this.resetBeat(); break;
      case 'countin': this.startCountIn(m.beats, m.bpm); break;
    }
  }

  load(m) {
    this.stopAll();
    this.tracks = (m.tracks || []).map(t => ({
      id: t.id, ch: t.ch, len: t.len, scale: t.ch[0] instanceof Int16Array ? I16 : 1,
      gain: 1, pan: 0, mute: false, solo: false, mono: false,
      cur: new Float32Array(4), tgt: new Float32Array(4)
    }));
    this.length = this.tracks.reduce((a, t) => Math.max(a, t.len), 0);
    this.recalcGains();
    (m.params || []).forEach(p => this.setTrack(p));
    for (const t of this.tracks) t.cur.set(t.tgt);
    this.report(true);
  }

  stopAll() {
    this.playing = false; this.countLeft = 0;
    this.readPos = 0; this.heardPos = 0; this.ended = false;
    if (this.st) this.st.clear();
    this.loopA = this.loopB = -1;
  }

  setTrack(p) {
    const t = this.tracks.find(x => x.id === p.id);
    if (!t) return;
    for (const k of ['gain', 'pan', 'mute', 'solo', 'mono']) if (p[k] != null) t[k] = p[k];
    this.recalcGains();
  }

  // coeficientes: [L->L, R->L, L->R, R->R]. Pista mono usa só L->L e L->R.
  recalcGains() {
    const anySolo = this.tracks.some(t => t.solo);
    for (const t of this.tracks) {
      const g = (!t.mute && (!anySolo || t.solo)) ? t.gain : 0;
      const p = clamp(t.pan, -1, 1);
      const stereo = t.ch.length > 1 && !t.mono;
      const c = t.tgt;
      if (!stereo) {
        const gl = g * Math.min(1, 1 - p), gr = g * Math.min(1, 1 + p);
        const half = t.ch.length > 1 ? 0.5 : 1; // estéreo somado para mono
        c[0] = gl * half; c[1] = gl * half; c[2] = gr * half; c[3] = gr * half;
      } else if (p <= 0) {
        const a = -p;
        c[0] = g * (1 - a / 2); c[1] = g * (a / 2); c[2] = 0; c[3] = g * (1 - a);
      } else {
        const b = p;
        c[0] = g * (1 - b); c[1] = 0; c[2] = g * (b / 2); c[3] = g * (1 - b / 2);
      }
    }
  }

  isBypass() { return Math.abs(this.tempo - 1) < 1e-6 && Math.abs(this.pitch) < 1e-6; }

  setTempoPitch(tempo, pitch) {
    const wasBypass = !this.st;
    this.tempo = tempo; this.pitch = pitch;
    if (this.isBypass()) {
      if (!wasBypass) { this.readPos = Math.round(this.heardPos); this.st = null; }
    } else {
      if (wasBypass) {
        this.st = new SoundTouch();
        this.st.stretch.setParameters(this.sr, 0, 0, 8);
        this.readPos = Math.round(this.heardPos);
      }
      this.st.tempo = tempo;
      this.st.pitchSemitones = pitch;
    }
    this.resetBeat();
    this.report(true);
  }

  seekFrames(f) {
    this.readPos = f; this.heardPos = f; this.ended = false;
    if (this.st) this.st.clear();
    this.resetBeat();
  }

  resetBeat() {
    const m = this.metro;
    const beatLen = 60 / Math.max(20, m.bpm);
    const bf = (this.heardPos / this.sr - m.offset) / beatLen;
    this.lastBeat = Math.ceil(bf - 1e-9) - 1;
  }

  startCountIn(beats, bpm) {
    if (!beats || !bpm || this.length === 0) { this.handle({ type: 'play' }); return; }
    if (this.heardPos >= this.length - 1) this.seekFrames(0);
    this.playing = false;
    this.countTotal = beats;
    this.countBeatLen = Math.round(this.sr * 60 / (bpm * this.tempo));
    this.countLeft = beats * this.countBeatLen;
    this.countPos = 0;
    this.report(true);
  }

  // agenda um clique no quadro 'at' do bloco atual
  trigger(accent, at) {
    if (this.nTrig < 16) { this.trigAt[this.nTrig] = at; this.trigAcc[this.nTrig] = accent ? 1 : 0; this.nTrig++; }
  }
  startClick(accent) {
    const c = this.click;
    c.t = 0; c.len = Math.round(0.04 * this.sr);
    c.freq = accent ? 1760 : 1175; c.amp = accent ? 1 : 0.65;
  }

  // ---------- leitura/mix da origem ----------
  // mistura n quadros a partir de 'start' (sem cruzar loop) em dst intercalado, a partir de off (quadros)
  mixRange(dst, off, start, n, rampFrom, rampTotal) {
    for (let i = 0; i < n; i++) { dst[(off + i) * 2] = 0; dst[(off + i) * 2 + 1] = 0; }
    for (const t of this.tracks) {
      const c = t.cur, g = t.tgt;
      const L = t.ch[0], R = t.ch.length > 1 ? t.ch[1] : null, s = t.scale;
      const stop = Math.min(n, t.len - start);
      if (stop <= 0) continue;
      // rampa linear dos ganhos ao longo do bloco (evita estalos)
      const k0 = rampTotal > 0 ? rampFrom / rampTotal : 1;
      const k1 = rampTotal > 0 ? (rampFrom + n) / rampTotal : 1;
      const same = c[0] === g[0] && c[1] === g[1] && c[2] === g[2] && c[3] === g[3];
      if (c[0] === 0 && c[1] === 0 && c[2] === 0 && c[3] === 0 && same) continue;
      for (let i = 0; i < stop; i++) {
        let a0 = c[0], a1 = c[1], a2 = c[2], a3 = c[3];
        if (!same) {
          const k = k0 + (k1 - k0) * (i / n);
          a0 += (g[0] - c[0]) * k; a1 += (g[1] - c[1]) * k; a2 += (g[2] - c[2]) * k; a3 += (g[3] - c[3]) * k;
        }
        const l = L[start + i] * s;
        const r = R ? R[start + i] * s : l;
        const j = (off + i) * 2;
        if (R) { dst[j] += l * a0 + r * a1; dst[j + 1] += l * a2 + r * a3; }
        else { dst[j] += l * a0; dst[j + 1] += l * a2; }
      }
    }
  }

  // lê n quadros da origem a partir de readPos, respeitando loop e fim
  readSource(dst, n, rampFrom, rampTotal) {
    let done = 0;
    while (done < n) {
      let pos = this.readPos;
      if (this.loopB > 0 && pos >= this.loopB) { pos = this.readPos = this.loopA; }
      let take = n - done;
      if (this.loopB > 0 && pos < this.loopB) take = Math.min(take, this.loopB - pos);
      if (pos >= this.length) {
        for (let i = done; i < n; i++) { dst[i * 2] = 0; dst[i * 2 + 1] = 0; }
        this.readPos += n - done; return;
      }
      take = Math.min(take, this.length - pos);
      this.mixRange(dst, done, pos, take, rampFrom + done, rampTotal);
      this.readPos += take; done += take;
    }
  }

  finishRamp() { for (const t of this.tracks) t.cur.set(t.tgt); }

  // ---------- render ----------
  render(outL, outR, n) {
    const tmp = this.tmp;
    for (let i = 0; i < n * 2; i++) tmp[i] = 0;
    let startHeard = this.heardPos;
    this.nTrig = 0;
    let musicFrom = 0; // quadro do bloco onde começa a música

    // contagem regressiva
    if (this.countLeft > 0) {
      for (let i = 0; i < n && this.countLeft > 0; i++) {
        if (this.countPos % this.countBeatLen === 0) {
          const beat = this.countPos / this.countBeatLen;
          this.trigger(beat === 0 || beat % Math.max(1, this.metro.beats) === 0, i);
          this.emit({ type: 'countbeat', n: beat + 1, total: this.countTotal });
        }
        this.countPos++; this.countLeft--; musicFrom = i + 1;
      }
      if (this.countLeft === 0) { this.playing = true; this.ended = false; this.resetBeat(); }
      else musicFrom = n;
    }

    const m = n - musicFrom;
    if (this.playing && m > 0 && this.length > 0) {
      const seg = musicFrom ? tmp.subarray(musicFrom * 2) : tmp;
      if (!this.st) {
        // sem processamento: leitura direta
        this.readSource(seg, m, 0, m);
        this.heardPos = this.readPos;
      } else {
        const ob = this.st.outputBuffer;
        let guard = 0;
        while (ob.frameCount < m && guard++ < 64) {
          this.readSource(this.feedBuf, FEED, 0, FEED);
          this.finishRamp();
          this.st.inputBuffer.putSamples(this.feedBuf, 0, FEED);
          this.st.process();
        }
        const got = Math.min(m, ob.frameCount);
        ob.extract(seg, 0, got);
        ob.receive(got);
        this.heardPos += m * this.tempo;
        if (this.loopB > 0 && this.heardPos >= this.loopB) this.heardPos -= (this.loopB - this.loopA);
      }
      this.finishRamp();
      if (this.heardPos >= this.length) {
        this.heardPos = this.length; this.playing = false;
        if (!this.ended) { this.ended = true; this.emit({ type: 'ended' }); }
      }
    } else {
      this.finishRamp();
    }

    // master mono + ganho
    const mg0 = this.masterCur, mg1 = this.masterGain;
    for (let i = 0; i < n; i++) {
      let l = tmp[i * 2], r = tmp[i * 2 + 1];
      if (this.masterMono) { const s = (l + r) * 0.5; l = s; r = s; }
      const g = mg0 + (mg1 - mg0) * (i / n);
      tmp[i * 2] = l * g; tmp[i * 2 + 1] = r * g;
    }
    this.masterCur = mg1;

    // metrônomo durante a música (segue a posição da música, então acompanha a velocidade)
    const me = this.metro, c = this.click;
    const tempoNow = this.st ? this.tempo : 1;
    if (me.enabled && this.playing && this.countLeft === 0) {
      const beatLen = 60 / Math.max(20, me.bpm);
      for (let i = musicFrom; i < n; i++) {
        const p = (startHeard + (i - musicFrom) * tempoNow) / this.sr;
        const bf = (p - me.offset) / beatLen;
        const b = Math.floor(bf);
        if (b > this.lastBeat && b >= 0) { this.lastBeat = b; this.trigger(b % Math.max(1, me.beats) === 0, i); }
        else if (b < this.lastBeat) this.lastBeat = Math.ceil(bf - 1e-9) - 1;
      }
    }
    // sintetiza o clique (contagem sempre soa; metrônomo só se ligado)
    if (c.t < c.len || this.nTrig > 0) {
      const pan = clamp(me.pan, -1, 1);
      const gl = Math.min(1, 1 - pan) * me.gain * this.masterGain, gr = Math.min(1, 1 + pan) * me.gain * this.masterGain;
      const dec = 1 / (0.009 * this.sr);
      let k = 0;
      for (let i = 0; i < n; i++) {
        while (k < this.nTrig && this.trigAt[k] <= i) { this.startClick(this.trigAcc[k] === 1); k++; }
        if (c.t < c.len) {
          const s = Math.sin(2 * Math.PI * c.freq * c.t / this.sr) * Math.exp(-c.t * dec) * c.amp * 0.8;
          tmp[i * 2] += s * gl; tmp[i * 2 + 1] += s * gr; c.t++;
        }
      }
    }

    let pl = this.peakL, pr = this.peakR;
    for (let i = 0; i < n; i++) {
      const l = tmp[i * 2], r = tmp[i * 2 + 1];
      outL[i] = l; outR[i] = r;
      const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
      if (al > pl) pl = al; if (ar > pr) pr = ar;
    }
    this.peakL = pl; this.peakR = pr;

    this.reportCount += n;
    if (this.reportCount >= this.reportEvery) this.report(false);
  }

  report(force) {
    this.reportCount = 0;
    this.emit({
      type: 'pos', t: this.heardPos / this.sr, dur: this.length / this.sr,
      playing: this.playing, counting: this.countLeft > 0,
      peakL: this.peakL, peakR: this.peakR, tempo: this.tempo, pitch: this.pitch, force: !!force
    });
    this.peakL = 0; this.peakR = 0;
  }
}
