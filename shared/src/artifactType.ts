/** Shelf classification only: every extension is accepted. */
export function artifactTypeForPath(path: string): 'doc' | 'file' | 'image' {
  const ext = path.toLowerCase().match(/\.([^./\\]+)$/)?.[1] ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'avif', 'bmp', 'tiff', 'tif'].includes(ext)) return 'image';
  if (['md', 'mdx', 'markdown', 'txt'].includes(ext)) return 'doc';
  return 'file';
}

/** Formats supported by the workspace image endpoint. Others remain downloadable. */
export function artifactHasImagePreview(path: string): boolean {
  return /\.(png|jpe?g|gif|webp)$/i.test(path);
}

// ── Artifact names ───────────────────────────────────────────────────────────
// The one rule for an artifact's @name, wherever a name is made, checked or
// compared: letters of any language with their combining marks, digits, _
// and -, in NFC. Every other copy calls these.

/** The longest name in UTF-8 bytes, so `.contexts/<name>.md` fits the 255-byte file-name limit. */
export const ARTIFACT_NAME_MAX_BYTES = 200;

const ARTIFACT_NAME = /^[\p{L}\p{N}\p{M}_-]+$/u;
const NOT_NAME_CHARS = /[^\p{L}\p{N}\p{M}_-]+/gu;

/** The form a name is checked, stored and written in: NFC, without surrounding whitespace. */
export function normalizeArtifactName(name: string): string {
  return name.normalize('NFC').trim();
}

/** Why a normalized `name` cannot name an artifact, or null when it can. */
export function artifactNameProblem(name: string): 'invalid_name' | 'name_too_long' | null {
  if (!ARTIFACT_NAME.test(name)) return 'invalid_name';
  return utf8Length(name) > ARTIFACT_NAME_MAX_BYTES ? 'name_too_long' : null;
}

/**
 * A valid name made from free text (a file name, a title): runs of other
 * characters become one "-", and the end is cut to fit the byte limit.
 * '' when nothing usable is left; the caller picks the fallback.
 */
export function artifactNameFromText(text: string): string {
  const cleaned = text.normalize('NFC').replace(NOT_NAME_CHARS, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  let bytes = 0;
  let end = 0;
  for (const char of cleaned) {
    bytes += utf8Length(char);
    if (bytes > ARTIFACT_NAME_MAX_BYTES) break;
    end += char.length;
  }
  return cleaned.slice(0, end).replace(/-$/, '');
}

/** An artifact's identity in its workspace: names that differ only by case or Unicode normalization are one artifact. */
export function artifactNameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}
