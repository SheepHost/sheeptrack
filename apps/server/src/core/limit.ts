/** Returns a wrapper that runs at most `n` calls at once; the others wait, first come first served. */
export function limiter(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active < n) active++;
    else await new Promise<void>((resolve) => queue.push(resolve)); // the releasing call hands its slot over
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) next(); else active--;
    }
  };
}
