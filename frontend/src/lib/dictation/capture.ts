import { DICTATION_FRAME_BYTES, DICTATION_SAMPLE_RATE } from 'michi-shared';
import processorUrl from './processor?worker&url';

/** Resume in the mic tap's own gesture, before status and relay requests.
 * Safari can otherwise leave the audio graph suspended after granting access. */
export function prepareMicrophone(signal: AbortSignal) {
  const context = new AudioContext();
  const resumed = context.resume();
  void resumed.catch(() => {}); // The capture below observes the failure if the relay opens.
  let stream: MediaStream | undefined;
  let worklet: AudioWorkletNode | undefined;
  let drained: (() => void) | undefined;
  function release() {
    signal.removeEventListener('abort', release);
    stream?.getTracks().forEach(track => track.stop());
    worklet?.port.close();
    worklet?.disconnect();
    void context.close().catch(() => {});
    drained?.();
  }
  signal.addEventListener('abort', release, { once: true });
  return async (onFrame: (pcm: ArrayBuffer, rms: number) => void) => {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { code: 'mic_blocked' });
    stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: true, noiseSuppression: true,
    } }).catch(() => { throw Object.assign(new Error(), { code: 'mic_blocked' }); });
    if (signal.aborted) {
      stream.getTracks().forEach(track => track.stop());
      signal.throwIfAborted();
    }
    await Promise.all([context.audioWorklet.addModule(processorUrl), resumed]);
    signal.throwIfAborted();
    worklet = new AudioWorkletNode(context, 'dictation', { processorOptions: {
      sampleRate: DICTATION_SAMPLE_RATE, frameSamples: DICTATION_FRAME_BYTES / 2,
    } });
    worklet.port.onmessage = ({ data }) => {
      if (data === 'ended') drained?.();
      else onFrame(data.pcm, data.rms);
    };
    context.createMediaStreamSource(stream).connect(worklet);
    worklet.connect(context.destination); // The processor leaves its output silent.
    const port = worklet.port;
    return async () => {
      if (signal.aborted) return;
      await new Promise<void>(resolve => {
        // A suspended audio thread (phone locked) can no longer acknowledge.
        const timeout = setTimeout(resolve, 250);
        drained = () => { clearTimeout(timeout); resolve(); };
        port.postMessage('end');
      });
      if (!signal.aborted) release();
    };
  };
}
