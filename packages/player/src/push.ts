/** Appends every item of `src` to `dst`. `dst.push(...src)` passes each item as an argument and throws RangeError once `src` has about 100k items. */
export function pushAll<T>(dst: T[], src: readonly T[]): void {
  for (let i = 0; i < src.length; i++) dst.push(src[i]);
}
