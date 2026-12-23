import { Injectable } from '@angular/core';

const KEY = 'st.share-grants';

/**
 * Unlock grants of password-protected share links, for this tab only (sessionStorage): a reload keeps the replay open, closing the tab
 * forgets it. Never the password itself, and never in the URL. Expired grants are dropped on read.
 */
@Injectable({ providedIn: 'root' })
export class ShareGrants {
  private read(): Record<string, { grant: string; expiresAt: string }> {
    try { const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? (v as Record<string, { grant: string; expiresAt: string }>) : {}; } catch { return {}; }
  }
  private write(all: Record<string, { grant: string; expiresAt: string }>): void {
    try { sessionStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage full or disabled: the grant lives as long as the page */ }
  }
  private memory = new Map<string, { grant: string; expiresAt: string }>();

  get(token: string, now = Date.now()): string | null {
    const g = this.memory.get(token) ?? this.read()[token];
    return g && typeof g.grant === 'string' && Date.parse(g.expiresAt) > now ? g.grant : null;
  }

  set(token: string, g: { grant: string; expiresAt: string }, now = Date.now()): void {
    this.memory.set(token, g);
    const all = Object.fromEntries(Object.entries(this.read()).filter(([, v]) => Date.parse(v?.expiresAt) > now));
    all[token] = g;
    this.write(all);
  }

  clear(token: string): void {
    this.memory.delete(token);
    const all = this.read();
    delete all[token];
    this.write(all);
  }
}
