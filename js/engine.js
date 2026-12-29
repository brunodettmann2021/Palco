// Lado "thread principal" do motor: cria o AudioContext, o AudioWorklet
// (ou ScriptProcessor de reserva), decodifica arquivos e conversa com o núcleo.

export class Engine {
  constructor() {
    this.ctx = null;
    this.mode = '';
    this.state = { t: 0, dur: 0, playing: false, counting: false, peakL: 0, peakR: 0, tempo: 1, pitch: 0 };
    this.stampCtx = 0;
    this.handlers = {};
    this.userLatency = 0;   // segundos extras (ajuste do usuário)
    this.loadedSongId = null;
  }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
  fire(ev, d) { (this.handlers[ev] || []).forEach(f => { try { f(d); } catch (e) { console.error(e); } }); }

  async init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    try { this.ctx = new AC({ latencyHint: 'playback' }); } catch (e) { this.ctx = new AC(); }
    let ok = false;
    if (this.ctx.audioWorklet && window.AudioWorkletNode) {
      try {
        await this.ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
        this.node = new AudioWorkletNode(this.ctx, 'palco-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        this.node.port.onmessage = (e) => this.onMsg(e.data);
        this._post = (m, tr) => this.node.port.postMessage(m, tr || []);
        this.mode = 'AudioWorklet';
        ok = true;
      } catch (err) { console.warn('AudioWorklet indisponível, usando reserva', err); }
    }
    if (!ok) {
      const { EngineCore } = await import('./engine-core.js');
      const core = new EngineCore(this.ctx.sampleRate, (m) => this.onMsg(m));
      const sp = this.ctx.createScriptProcessor(2048, 1, 2);
      sp.onaudioprocess = (e) => core.render(e.outputBuffer.getChannelData(0), e.outputBuffer.getChannelData(1), e.outputBuffer.length);
      this.node = sp;
      this._post = (m) => core.handle(m);
      this.mode = 'ScriptProcessor';
    }
    this.node.connect(this.ctx.destination);
  }

  async resume() { await this.init(); if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e) {} } }
  post(m, tr) { if (this._post) this._post(m, tr); }

  onMsg(m) {
    if (m.type === 'pos') {
      const wasPlaying = this.state.playing;
      Object.assign(this.state, m);
      this.stampCtx = this.ctx ? this.ctx.currentTime : 0;
      if (wasPlaying !== m.playing) this.fire('state', this.state);
    } else if (m.type === 'ended') this.fire('ended');
    else if (m.type === 'countbeat') this.fire('countbeat', m);
  }

  latency() {
    if (!this.ctx) return 0;
    return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) + this.userLatency;
  }
  // tempo da música que está sendo OUVIDO agora (segundos)
  get time() {
    if (this.ext) return this.ext.time();
    const s = this.state;
    if (!this.ctx) return s.t;
    let t = s.t;
    if (s.playing) {
      const dt = Math.min(0.25, this.ctx.currentTime - this.stampCtx);
      t += dt * s.tempo - this.latency() * s.tempo;
    }
    return Math.max(0, Math.min(t, s.dur || t));
  }
  get duration() { return this.ext ? this.ext.duration() : (this.state.dur || 0); }
  get playing() { return this.ext ? this.ext.playing() : (this.state.playing || this.state.counting); }

  // ext: relógio externo (ex.: REAPER). Quando ligado, tocar/pausar/posição vão para ele.
  async play() { if (this.ext) return this.ext.play(); await this.resume(); this.post({ type: 'play' }); this.state.playing = true; }
  pause() { if (this.ext) return this.ext.pause(); this.post({ type: 'pause' }); this.state.playing = false; this.state.counting = false; }
  async countIn(beats, bpm) { if (this.ext) return this.ext.play(); await this.resume(); this.post({ type: 'countin', beats, bpm }); this.state.counting = true; }
  seek(t) { if (this.ext) return this.ext.seek(t); this.post({ type: 'seek', t }); this.state.t = t; this.stampCtx = this.ctx ? this.ctx.currentTime : 0; }
  setTempo(v) { this.post({ type: 'tempo', value: v }); this.state.tempo = v; }
  setPitch(v) { this.post({ type: 'pitch', value: v }); }
  setTrack(p) { this.post(Object.assign({ type: 'track' }, p)); }
  setMaster(p) { this.post(Object.assign({ type: 'master' }, p)); }
  setLoop(a, b) { this.post({ type: 'loop', a, b }); }
  setMetro(cfg) { this.post({ type: 'metro', cfg }); }

  // decodifica um Blob e devolve { ch:[Int16Array..], len, mono }
  async decodeBlob(blob, forceMono) {
    await this.init();
    const ab = await blob.arrayBuffer();
    const buf = await new Promise((res, rej) => {
      const p = this.ctx.decodeAudioData(ab, res, rej);
      if (p && p.then) p.then(res, rej);
    });
    const len = buf.length;
    const n = buf.numberOfChannels;
    let chans = [];
    for (let c = 0; c < Math.min(2, n); c++) chans.push(buf.getChannelData(c));
    let mono = chans.length === 1;
    if (!mono) {
      // canais praticamente iguais? guarda só um (metade da memória)
      const a = chans[0], b = chans[1];
      let diff = 0;
      for (let i = 0; i < len; i += 13) { const d = Math.abs(a[i] - b[i]); if (d > diff) diff = d; if (diff > 0.002) break; }
      if (diff <= 0.002) mono = true;
    }
    const toI16 = (src, src2) => {
      const out = new Int16Array(len);
      for (let i = 0; i < len; i++) {
        let v = src2 ? (src[i] + src2[i]) * 0.5 : src[i];
        v = v < -1 ? -1 : v > 1 ? 1 : v;
        out[i] = Math.round(v * 32767);
      }
      return out;
    };
    let ch;
    if (mono) ch = [toI16(chans[0])];
    else if (forceMono) { ch = [toI16(chans[0], chans[1])]; mono = true; }
    else ch = [toI16(chans[0]), toI16(chans[1])];
    return { ch, len, mono, sr: buf.sampleRate };
  }

  // envia as pistas já decodificadas para o motor (transfere a memória)
  load(songId, decoded, params) {
    const tracks = decoded.map(d => ({ id: d.id, ch: d.ch, len: d.len }));
    const transfer = [];
    tracks.forEach(t => t.ch.forEach(a => transfer.push(a.buffer)));
    this.loadedSongId = songId;
    this.state.t = 0; this.state.playing = false; this.state.dur = Math.max(0, ...tracks.map(t => t.len)) / (this.ctx ? this.ctx.sampleRate : 44100);
    this.post({ type: 'load', tracks, params }, this.mode === 'AudioWorklet' ? transfer : []);
  }
  unload() { this.post({ type: 'unload' }); this.loadedSongId = null; this.state.dur = 0; this.state.t = 0; }
}
