import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPORTS, SUITES, configSchema, startRun, type Run } from './runner.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'],
};
const RUN_ID = /^[0-9T-]+-seed\d+$/;

class Refused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  // Only a same-origin page can send this content type without a preflight, which is never answered.
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Refused(415, 'Send JSON');
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000) throw new Refused(413, 'Too large');
  }
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new Refused(400, 'That is not JSON');
  }
}

function pastRuns(): unknown[] {
  if (!existsSync(REPORTS)) return [];
  return readdirSync(REPORTS)
    .filter((id) => RUN_ID.test(id) && existsSync(join(REPORTS, id, 'summary.json')))
    .sort()
    .reverse()
    .slice(0, 30)
    .map((id) => {
      const s = JSON.parse(readFileSync(join(REPORTS, id, 'summary.json'), 'utf8')) as { seed: number; attempts: number; status?: string; findings: unknown[] };
      return { runId: id, seed: s.seed, attempts: s.attempts, status: s.status ?? 'interrupted', findings: s.findings.length };
    });
}

function file(runId: string, name: string): string {
  const path = join(REPORTS, runId, name);
  if (!RUN_ID.test(runId) || !existsSync(path)) throw new Refused(404, 'No such report');
  return readFileSync(path, 'utf8');
}

export function createDashboard(port: number) {
  let run: Run | null = null;

  const route = async (req: IncomingMessage, res: ServerResponse) => {
    // Refuse other host names, so a web page cannot reach this server by pointing a domain at 127.0.0.1.
    if (req.headers.host !== `localhost:${port}` && req.headers.host !== `127.0.0.1:${port}`) throw new Refused(403, 'Open the dashboard on localhost');
    const url = new URL(req.url ?? '/', 'http://localhost');
    const reply = (body: unknown, type = 'application/json') => {
      res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'content-security-policy': "default-src 'self'", 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
      res.end(type === 'application/json' ? JSON.stringify(body) : (body as string | Buffer));
    };
    const asset = FILES[url.pathname];
    if (req.method === 'GET' && asset) return reply(readFileSync(join(PUBLIC, asset[0])), asset[1]);
    if (req.method === 'GET' && url.pathname === '/api/status') {
      return reply({
        suites: SUITES,
        run: run && { runId: run.log.runId, status: run.status, note: run.note, seed: run.config.seed, attempts: run.log.attempts, coverage: run.log.coverage },
        runs: pastRuns(),
      });
    }
    const report = /^\/api\/runs\/([^/]+)(?:\/(report|finding-\d+))?$/.exec(url.pathname);
    if (req.method === 'GET' && report) {
      const [, id, part] = report as unknown as [string, string, string?];
      if (part === 'report') return reply(file(id, 'report.md'), 'text/plain');
      return reply(JSON.parse(file(id, part ? `${part}.json` : 'summary.json')));
    }
    if (req.method === 'POST' && url.pathname === '/api/run') {
      const config = configSchema.safeParse(await readJson(req));
      if (!config.success) throw new Refused(400, config.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      if (run?.status === 'running') throw new Refused(409, 'A run is already going');
      run = startRun(config.data);
      return reply({ runId: run.log.runId });
    }
    if (req.method === 'POST' && url.pathname === '/api/stop') {
      await readJson(req);
      run?.stop();
      return reply({ stopping: true });
    }
    throw new Refused(404, 'Not found');
  };

  return createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      const status = e instanceof Refused ? e.status : 500;
      if (status === 500) console.error(e);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: e instanceof Refused ? e.message : 'Something went wrong' }));
    });
  });
}
