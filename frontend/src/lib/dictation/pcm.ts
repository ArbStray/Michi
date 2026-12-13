/** Average the source samples in each output sample's time interval. Fractional
 * weights preserve the time base at rates such as 44.1 kHz. */
export function encodeFrame(input: Float32Array, outputSamples: number) {
  const pcm = new ArrayBuffer(outputSamples * 2);
  const view = new DataView(pcm);
  const ratio = input.length / outputSamples;
  let squares = 0;
  for (let i = 0; i < outputSamples; i++) {
    const from = i * ratio;
    const to = Math.min(input.length, (i + 1) * ratio);
    let sum = 0;
    for (let j = Math.floor(from); j < to; j++) {
      sum += input[j] * (Math.min(to, j + 1) - Math.max(from, j));
    }
    const sample = Math.max(-1, Math.min(1, sum / ratio));
    squares += sample * sample;
    view.setInt16(i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return { pcm, rms: Math.sqrt(squares / outputSamples) };
}
