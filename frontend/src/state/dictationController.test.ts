// @vitest-environment jsdom
import { DICTATION_SILENCE_STOP_MS, type DictationEvent } from 'michi-shared';
import { prepareMicrophone } from '../lib/dictation/capture';
import * as relay from '../services/api/dictation';
import { DictationSession } from './dictationController';

vi.mock('../lib/dictation/capture', () => ({ prepareMicrophone: vi.fn() }));
vi.mock('../services/api/dictation', () => ({
  dictationRelay: vi.fn(), startDictation: vi.fn(), readDictation: vi.fn(),
  uploadAudio: vi.fn(), endDictation: vi.fn(), cancelDictation: vi.fn(), forgetDictationStatus: vi.fn(),
}));

async function listen() {
  const target = { phase: vi.fn(), error: vi.fn(), transcript: vi.fn(), clear: vi.fn(), send: vi.fn() };
  let receive!: (event: DictationEvent) => void;
  let audio!: (pcm: ArrayBuffer, rms: number) => void;
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  const stopAudio = vi.fn(async () => {});
  vi.mocked(prepareMicrophone).mockReturnValue(async cb => { audio = cb; return stopAudio; });
  vi.mocked(relay.dictationRelay).mockResolvedValue({ base: '/api', status: { available: true } });
  vi.mocked(relay.startDictation).mockResolvedValue('/dictation/voice');
  vi.mocked(relay.readDictation).mockImplementation(async (_url, signal, cb) => {
    receive = cb; opened();
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  vi.mocked(relay.cancelDictation).mockResolvedValue(new Response());
  const session = new DictationSession('/api', target);
  void session.start();
  await ready;
  return { session, audio, receive, target, stopAudio };
}
afterEach(() => { DictationSession.current?.cancel(); vi.clearAllMocks(); vi.useRealTimers(); });

it('drains ordered audio writes before ending after silence', async () => {
  vi.useFakeTimers();
  const { audio, stopAudio } = await listen();
  let release!: () => void;
  vi.mocked(relay.uploadAudio).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  audio(new ArrayBuffer(6400), 0.1); audio(new ArrayBuffer(6400), 0);
  await vi.advanceTimersByTimeAsync(DICTATION_SILENCE_STOP_MS);
  expect(stopAudio).toHaveBeenCalledOnce();
  expect(relay.uploadAudio).toHaveBeenCalledTimes(1);
  expect(relay.endDictation).not.toHaveBeenCalled();
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(relay.uploadAudio).mock.calls.map(call => call[1])).toEqual([0, 1]);
  expect(relay.endDictation).toHaveBeenCalledOnce();
});

it('a slow upload does not fall behind: frames captured meanwhile go out together, at most 64 KiB a request', async () => {
  const { audio } = await listen();
  const releases: Array<() => void> = [];
  vi.mocked(relay.uploadAudio).mockImplementation(() => new Promise(resolve => { releases.push(() => resolve()); }));
  audio(new ArrayBuffer(6400), 0.1);
  for (let i = 0; i < 12; i++) audio(new ArrayBuffer(6400), 0.1);
  const sizes = () => vi.mocked(relay.uploadAudio).mock.calls.map(call => [call[1], (call[2] as ArrayBuffer).byteLength]);
  expect(sizes()).toEqual([[0, 6400]]);
  releases.shift()!(); await vi.waitFor(() => expect(sizes()).toHaveLength(2));
  releases.shift()!(); await vi.waitFor(() => expect(sizes()).toHaveLength(3));
  expect(sizes()).toEqual([[0, 6400], [1, 64000], [2, 12800]]);
  releases.shift()!();
});

it.each([2900, 3100])('keeps the final and applies the Enter deadline at %i ms', async delay => {
  vi.useFakeTimers();
  const { session, receive, target } = await listen();
  await session.finish(true);
  await vi.advanceTimersByTimeAsync(delay);
  receive({ type: 'final', resultId: 'a', text: 'Hello' });
  receive({ type: 'done' });
  expect(target.transcript).toHaveBeenCalledWith('a', 'Hello', true);
  expect(target.send).toHaveBeenCalledTimes(delay < 3000 ? 1 : 0);
  expect(document.documentElement.dataset.dictating).toBeUndefined();
});

it('starts the session on the backend dictationRelay picks, not the workspace one', async () => {
  vi.mocked(relay.dictationRelay).mockResolvedValueOnce({ base: '/api', status: { available: true } });
  const target = { phase: vi.fn(), error: vi.fn(), transcript: vi.fn(), clear: vi.fn(), send: vi.fn() };
  vi.mocked(prepareMicrophone).mockReturnValue(async () => async () => {});
  vi.mocked(relay.startDictation).mockResolvedValue('/api/dictation/voice');
  vi.mocked(relay.readDictation).mockImplementation(async (_url, signal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  const session = new DictationSession('/api/backend-connections/cdd/proxy', target);
  void session.start();
  await vi.waitFor(() => expect(relay.startDictation).toHaveBeenCalledWith('/api', 'auto'));
  expect(relay.dictationRelay).toHaveBeenCalledWith('/api/backend-connections/cdd/proxy');
  session.cancel();
});

it('asks the relay for the chosen language', async () => {
  const target = { phase: vi.fn(), error: vi.fn(), transcript: vi.fn(), clear: vi.fn(), send: vi.fn() };
  vi.mocked(relay.dictationRelay).mockResolvedValueOnce({ base: '/api', status: { available: true } });
  vi.mocked(prepareMicrophone).mockReturnValue(async () => async () => {});
  vi.mocked(relay.startDictation).mockResolvedValue('/api/dictation/voice');
  vi.mocked(relay.readDictation).mockImplementation(async (_url, signal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  const session = new DictationSession('/api', target, 'ja-JP');
  void session.start();
  await vi.waitFor(() => expect(relay.startDictation).toHaveBeenCalledWith('/api', 'ja-JP'));
  session.cancel();
});
