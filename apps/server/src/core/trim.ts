/**
 * `s` without the run of `ch` at its end (`trimEndChar('a//', '/')` is `'a'`). A plain loop on purpose: a `/x+$/` pattern backtracks
 * on a long run that is not at the end (quadratic time), and the host names and URLs passed here can come from a request.
 * No dependencies: config.ts uses it.
 */
export function trimEndChar(s: string, ch: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === ch) end--;
  return end === s.length ? s : s.slice(0, end);
}
