// AudioWorkletProcessor do Palco do Bruno: delega tudo ao EngineCore.
import { EngineCore } from './engine-core.js';

class PalcoEngineProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.core = new EngineCore(sampleRate, (m) => this.port.postMessage(m));
    this.port.onmessage = (e) => {
      const d = e.data;
      if (Array.isArray(d)) d.forEach(m => this.core.handle(m)); else this.core.handle(d);
    };
    const init = options && options.processorOptions && options.processorOptions.init;
    if (Array.isArray(init)) init.forEach(m => this.core.handle(m));
  }
  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0], R = out[1] || out[0];
    this.core.render(L, R, L.length);
    return true;
  }
}
registerProcessor('palco-engine', PalcoEngineProcessor);
