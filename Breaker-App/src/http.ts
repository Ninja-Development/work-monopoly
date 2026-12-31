import { Agent, request } from 'node:http';

const agent = new Agent({ keepAlive: true, maxSockets: 32 });

export interface Reply { status: number; body: string; json: unknown; headers: Record<string, string | string[] | undefined>; ms: number }

/** A request sent exactly as given: nothing is normalised, so malformed input reaches the engine. */
export function send(port: number, method: string, path: string, headers: Record<string, string>, body: string | null): Promise<Reply> {
  const started = Date.now();
  return new Promise((resolve) => {
    const failed = (why: string) => resolve({ status: 0, body: why, json: undefined, headers: {}, ms: Date.now() - started });
    const req = request({ host: '127.0.0.1', port, method, path, agent, headers: { ...headers, ...(body === null ? {} : { 'content-length': String(Buffer.byteLength(body)) }) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, body: text, json, headers: res.headers, ms: Date.now() - started });
      });
      res.on('error', (e) => failed(e.message));
    });
    req.setTimeout(15_000, () => req.destroy(new Error('no answer within 15 seconds')));
    req.on('error', (e) => failed(e.message));
    req.end(body ?? undefined);
  });
}
