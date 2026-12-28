import compression from 'compression';
import type { RequestHandler, Response } from 'express';

const allowed = new WeakSet<object>();

/**
 * Lets compressPublic() compress this response. Only for bytes that are the same for every visitor (site pages, scripts, styles, sitemap):
 * a compressed answer that mixes a secret with request data can leak the secret through its size (BREACH), so API answers never call this.
 * Usable as the `setHeaders` of express.static.
 */
export function compressible(res: Response): void {
  allowed.add(res);
}

/**
 * Brotli or gzip for the responses marked with compressible(). Everything else goes through untouched: API, MCP, ingestion, event streams,
 * and replay chunks, which are stored gzipped. Images and fonts are left alone (already compressed), and so are partial answers (206):
 * their byte range counts in the plain file.
 */
export function compressPublic(): RequestHandler {
  return compression({ filter: (req, res) => allowed.has(res) && res.statusCode !== 206 && compression.filter(req, res) });
}
