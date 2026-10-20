// localStorage can throw (private mode, blocked): every access is guarded.
export const store = {
  get(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
  },
  session(key: string): string | null {
    try { return sessionStorage.getItem(key); } catch { return null; }
  },
  setSession(key: string, value: string): void {
    try { sessionStorage.setItem(key, value); } catch { /* ignore */ }
  },
};
