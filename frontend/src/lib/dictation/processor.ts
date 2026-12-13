import { encodeFrame } from './pcm';

declare const sampleRate: number;
declare class AudioWorkletProcessor { port: MessagePort }
declare function registerProcessor(name: string, processor: typeof DictationProcessor): void;

class DictationProcessor extends AudioWorkletProcessor {
  private frame: Float32Array;
  private used = 0;
  private outputSamples: number;
  private ended = false;

  constructor(options: { processorOptions: { sampleRate: number; frameSamples: number } }) {
    super();
    this.outputSamples = options.processorOptions.frameSamples;
    this.frame = new Float32Array(Math.round(sampleRate * this.outputSamples / options.processorOptions.sampleRate));
    this.port.onmessage = () => {
      this.ended = true;
      if (this.used) {
        this.frame.fill(0, this.used);
        this.emit();
      }
      this.port.postMessage('ended');
    };
  }

  private emit() {
    const data = encodeFrame(this.frame, this.outputSamples);
    this.port.postMessage(data, [data.pcm]);
    this.used = 0;
  }

  process(inputs: Float32Array[][]) {
    if (this.ended) return false;
    const channel = inputs[0]?.[0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.frame[this.used++] = channel[i];
        if (this.used === this.frame.length) this.emit();
      }
    }
    return true;
  }
}
registerProcessor('dictation', DictationProcessor);
