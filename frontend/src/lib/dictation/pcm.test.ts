import { DICTATION_FRAME_BYTES } from 'michi-shared';
import { encodeFrame } from './pcm';

it.each([44100, 48000])('encodes 200 ms at %i Hz as one 16 kHz little-endian frame', rate => {
  const input = new Float32Array(rate / 5).fill(-2);
  input.fill(2, input.length / 2);
  const { pcm, rms } = encodeFrame(input, DICTATION_FRAME_BYTES / 2);
  expect(pcm.byteLength).toBe(6400);
  expect([...new Uint8Array(pcm, 0, 2)]).toEqual([0, 128]);
  expect([...new Uint8Array(pcm, 3200, 2)]).toEqual([255, 127]);
  expect(rms).toBeCloseTo(1);
});

it('averages fractional sample intervals before quantizing', () => {
  const { pcm, rms } = encodeFrame(Float32Array.of(0, 1, 0), 2);
  expect(new DataView(pcm).getInt16(0, true)).toBe(10922);
  expect(rms).toBeCloseTo(1 / 3);
});
