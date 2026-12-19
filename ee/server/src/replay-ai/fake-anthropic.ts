// A local stand-in for the Anthropic Messages API, for the tests: no real key, no network. It records every raw request (headers and
// body as received) and answers what the test asks for.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SummaryOutput } from './summary.js';

export interface Recorded { method: string; url: string; headers: IncomingHttpHeaders; raw: string; body: Record<string, any> }
export type Reply = { status: number; body: unknown; delayMs?: number } | ((req: Recorded) => { status: number; body: unknown; delayMs?: number });

/** A successful structured-output answer, as the API sends it: the JSON is the text of the last block. */
export const okMessage = (out: SummaryOutput | Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
  content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: JSON.stringify(out) }],
  stop_reason: 'end_turn', stop_sequence: null, stop_details: null,
  usage: { input_tokens: 1800, output_tokens: 420, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  ...over,
});
export const apiError = (status: number, type: string, message = type) => ({ status, body: { type: 'error', error: { type, message } } });

export class FakeAnthropic {
  readonly requests: Recorded[] = [];
  reply: Reply = { status: 500, body: {} };
  private server!: Server;
  url = '';

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body: Record<string, any> = {};
        try { body = JSON.parse(raw); } catch { /* recorded as is */ }
        const rec: Recorded = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, raw, body };
        this.requests.push(rec);
        const r = typeof this.reply === 'function' ? this.reply(rec) : this.reply;
        const send = () => {
          if (res.destroyed) return;
          res.writeHead(r.status, { 'content-type': 'application/json', 'request-id': 'req_test' });
          res.end(JSON.stringify(r.body));
        };
        if (r.delayMs) setTimeout(send, r.delayMs); else send();
      });
    });
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', ok));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((ok) => this.server.close(() => ok()));
  }
}
