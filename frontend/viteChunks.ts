import type { Plugin } from 'vite';

export type FrontendChunkName = 'react-vendor';

/**
 * Keep React and its scheduler together; let Rollup follow actual dynamic
 * imports for editors, highlighting, diagrams and math. Broad manual vendor
 * groups can promote a lazy engine to the boot path when they absorb a shared
 * helper or bundle it with a synchronous consumer (for example marked).
 */
export function frontendManualChunk(id: string): FrontendChunkName | undefined {
  if (/\/node_modules\/(?:react|react-dom|scheduler|use-sync-external-store)\//.test(id)) return 'react-vendor';
  return undefined;
}

/**
 * V8 keeps a chunk's source text for the life of the window, as UTF-16 (twice the
 * memory) once one character is outside Latin-1. \uXXXX means the same in strings,
 * names and regular expressions. In a String.raw template it does not, so one with
 * such a character fails the build.
 */
export function asciiChunks(): Plugin {
  return {
    name: 'michi-ascii-chunks',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        if (/String\.raw`[^`]*[^\x00-\x7f]/.test(chunk.code)) this.error(`${chunk.fileName}: write non-ASCII characters in String.raw as escapes`);
        // An odd backslash before the character already escapes it (/\–/): \uXXXX takes its place.
        chunk.code = chunk.code.replace(/(\\*)([^\x00-\x7f])/g, (_match, slashes: string, unit: string) =>
          `${slashes.slice(slashes.length % 2)}\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
      }
    },
  };
}
