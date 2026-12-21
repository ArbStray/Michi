// The server bundle as pure-ASCII source. V8 keeps an ASCII script as one byte
// per character, and serverEntry.cjs reads it as Latin-1 instead of decoding
// UTF-8: about 45 ms of each start on the ~18 MB bundle. esbuild escapes the
// strings, identifiers and untagged templates it prints; it leaves comments,
// regular expression literals and the raw text of tagged templates as written.
// A \uXXXX escape names the same character in a regular expression (with or
// without the u flag) and changes nothing in a comment, but it would change a
// tagged template's raw strings. So the escaped bundle is kept only when esbuild
// prints both versions the same once comments and templates are out of the way;
// otherwise the bundle stays as it is (and starts by decoding UTF-8).
import { transform } from "esbuild";

const NON_ASCII = /[^\x00-\x7f]/;

function escapeNonAscii(text) {
  return text.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// No comments, no templates (a tagged one becomes a call with its raw strings
// as escaped string literals): only regular expression literals stay raw.
async function canonical(code) {
  const result = await transform(code, {
    loader: "js",
    charset: "ascii",
    minifyWhitespace: true,
    legalComments: "none",
    supported: { "template-literal": false },
    logLevel: "silent",
  });
  return result.code;
}

/** `source` with every non-ASCII character escaped, when that provably changes nothing it does. */
export async function asciiSource(source) {
  if (!NON_ASCII.test(source)) return { source, changed: false };
  if (/\\[^\x00-\x7f]/.test(source)) return { source, changed: false, reason: "a non-ASCII character follows a backslash" };
  const escaped = escapeNonAscii(source);
  const [before, after] = await Promise.all([canonical(source), canonical(escaped)]);
  if (escapeNonAscii(before) !== after) return { source, changed: false, reason: "escaping would change a tagged template or code after a comment" };
  return { source: escaped, changed: true };
}
