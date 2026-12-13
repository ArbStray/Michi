/**
 * An item's version names its semantic state (R2.7): a new one makes the
 * item news again. Two marks a source adds say only that time has passed,
 * not that the subject changed: a review that waited long enough to be
 * Stalled (`stale:<version>`) and a calendar conflict that is now soon
 * (`<version>:soon`). Sources write them only through these helpers.
 *
 * Michi's work on an item reads as older when the subject changed since that
 * work (a new revision, an answer), not when a mark was added, so the work
 * store compares subjectVersion, not the whole version.
 */

/** A review or CR that waited long enough to be Stalled. */
export const stalledVersion = (version: string): string => `stale:${version}`;

/** A conflict that starts soon. */
export const soonVersion = (version: string): string => `${version}:soon`;

/** The version without the marks that only record time passing. */
export const subjectVersion = (version: string): string => version.replace(/^stale:/, '').replace(/:soon$/, '');
