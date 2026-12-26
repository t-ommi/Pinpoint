/** Replaces every run of whitespace with a single space. Does not trim. */
export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ");
}

/** Length of the string after trimming leading and trailing whitespace. */
export function trimmedLength(s: string): number {
  return s.trim().length;
}
