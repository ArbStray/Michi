// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build, type Rollup } from 'vite';
import { afterEach, expect, it } from 'vitest';
import viteConfig from './vite.config.mts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function bundle(source: string): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'michi-ascii-'));
  dirs.push(root);
  writeFileSync(path.join(root, 'entry.ts'), source);
  const output = await build({
    ...viteConfig, configFile: false, root, logLevel: 'silent',
    build: { ...viteConfig.build, write: false, manifest: false, rollupOptions: { input: path.join(root, 'entry.ts'), preserveEntrySignatures: 'strict' } },
  });
  return (output as Rollup.RollupOutput).output[0].code;
}

it('builds chunks as ASCII that mean the same', async () => {
  const code = await bundle(`
export const split = '一、二，三'.split(/[、，]/);
export const emoji = ['🐰 x', '✔ y', 'z'].map((line) => line.replace(/^(?:✔|🐰)\\s/u, ''));
export const range = [/^[㐀-鿿]+$/u.test('漢字'), /^[㐀-鿿]+$/.test('kana')];
export const dash = 'a–b'.replace(/\\–/, '\\\\–');
`);
  expect(code).not.toMatch(/[^\x00-\x7f]/);
  const loaded = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(code)}`);
  expect(loaded.split).toEqual(['一', '二', '三']);
  expect(loaded.emoji).toEqual(['x', 'y', 'z']);
  expect(loaded.range).toEqual([true, false]);
  expect(loaded.dash).toBe('a\\–b');
});

it('refuses a String.raw template whose text an escape would change', async () => {
  await expect(bundle('export const raw = String.raw`中${Date.now()}`;')).rejects.toThrow(/String\.raw/);
});
