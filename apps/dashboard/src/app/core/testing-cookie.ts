/**
 * A cookie jar owned by the test: `document.cookie` is replaced by a plain string for the duration of a spec, so the result never depends on
 * what another spec of the same worker left in the shared jar (or on the clock). Call `restore()` in afterEach.
 */
export function fakeCookie() {
  let jar = '';
  Object.defineProperty(document, 'cookie', { configurable: true, get: () => jar, set: (v: string) => { jar = v.split(';')[0]; } });
  return {
    set: (name: string, raw: string) => { jar = `${name}=${raw}`; },
    clear: () => { jar = ''; },
    restore: () => { delete (document as unknown as Record<string, unknown>)['cookie']; },
  };
}
