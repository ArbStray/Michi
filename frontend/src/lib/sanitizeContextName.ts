import { artifactNameFromText, artifactNameKey } from 'michi-shared';

/** `name`, else the first of `name-2`, `name-3`, … that no `existing` name takes. */
export function uniqueContextName(name: string, existing: readonly string[]): string {
  const taken = new Set(existing.map(artifactNameKey));
  if (!taken.has(artifactNameKey(name))) return name;
  let suffix = 2;
  while (taken.has(artifactNameKey(`${name}-${suffix}`))) suffix++;
  return `${name}-${suffix}`;
}

/**
 * An artifact name made from a file name, link host or pasted text: its
 * extension dropped, then the shared rule's artifactNameFromText (NFC, letters
 * of any language with their marks, digits, _ and -; other runs become one
 * "-"), "context" when nothing is left, deduplicated against `existing` names
 * ignoring case with "-2", "-3" suffixes.
 *
 * Note: this intentionally diverges from the server-side sanitizer in
 * importWorkspaceFile, which replaces disallowed chars with "_" and does
 * not collapse runs. We use "-" for display-friendly reference names; the
 * server's stricter rule still applies to embedded files written under
 * .artifacts/.
 */
export function sanitizeContextName(rawName: string, existing: string[]): string {
  const stem = rawName.replace(/\.[^./\\]+$/, '');
  return uniqueContextName(artifactNameFromText(stem) || 'context', existing);
}
