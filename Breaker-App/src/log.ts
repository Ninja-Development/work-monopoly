import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/** One request and what came back. Tokens are replaced by `<token:name>` before it gets here. */
export interface Exchange {
  n: number;
  trying: string;
  who: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | null;
  status: number;
  response: string;
  ms: number;
}

export interface Problem {
  /** Problems with the same key are one finding, counted. */
  key: string;
  severity: Severity;
  category: string;
  title: string;
  expected: string;
  actual: string;
  /** Where it was seen, when one cause shows up on several routes. */
  route?: string;
}

export interface Evidence {
  suite: string;
  trying: string;
  exchange?: Exchange;
  /** Requests leading up to it, oldest first: how to get there again. */
  history: Exchange[];
  stateBefore?: unknown;
  stateAfter?: unknown;
  serverLog: string[];
}

export interface Finding extends Problem, Evidence {
  id: number;
  count: number;
  routes: string[];
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}… (${s.length} characters)` : s);

export class RunLog {
  readonly findings = new Map<string, Finding>();
  attempts = 0;
  /** How often each thing actually happened, to show what a clean result is worth. */
  readonly coverage: Record<string, number> = {};
  readonly dir: string;

  constructor(root: string, readonly runId: string, readonly seed: number) {
    this.dir = join(root, runId);
    mkdirSync(this.dir, { recursive: true });
  }

  attempt(suite: string, exchange: Exchange): void {
    this.attempts++;
    appendFileSync(join(this.dir, 'attempts.jsonl'), `${JSON.stringify({ suite, ...exchange, body: exchange.body && clip(exchange.body, 2000), response: clip(exchange.response, 600) })}\n`);
  }

  report(problem: Problem, evidence: () => Evidence): void {
    const known = this.findings.get(problem.key);
    if (known) {
      known.count++;
      if (problem.route && !known.routes.includes(problem.route)) {
        known.routes.push(problem.route);
        this.write();
      }
      return;
    }
    const finding: Finding = { id: this.findings.size + 1, count: 1, routes: problem.route ? [problem.route] : [], ...problem, ...evidence() };
    this.findings.set(problem.key, finding);
    writeFileSync(join(this.dir, `finding-${finding.id}.json`), JSON.stringify(finding, null, 2));
    this.write();
  }

  sorted(): Finding[] {
    return [...this.findings.values()].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.id - b.id);
  }

  write(extra: Record<string, unknown> = {}): void {
    const findings = this.sorted();
    writeFileSync(join(this.dir, 'summary.json'), JSON.stringify({ runId: this.runId, seed: this.seed, attempts: this.attempts, coverage: this.coverage, ...extra, findings: findings.map(({ id, severity, category, title, count, suite }) => ({ id, severity, category, title, count, suite })) }, null, 2));
    writeFileSync(join(this.dir, 'report.md'), markdown(this.runId, this.seed, this.attempts, findings, { ...extra, coverage: this.coverage }));
  }
}

const request = (e: Exchange) => `${e.method} ${e.path}  (as ${e.who})${Object.entries(e.headers).map(([k, v]) => `\n    ${k}: ${clip(v, 120)}`).join('')}${e.body === null ? '' : `\n    body: ${clip(e.body, 600)}`}\n    -> ${e.status} ${clip(e.response.replace(/\n/g, ' '), 300)}`;
const block = (text: string) => ['~~~~', text, '~~~~'].join('\n');

function markdown(runId: string, seed: number, attempts: number, findings: Finding[], extra: Record<string, unknown>): string {
  const out = [`# Breaker report ${runId}`, '', `Seed ${seed} · ${attempts} requests · ${findings.length} distinct findings`, ''];
  if (extra.suites) out.push(`Suites: ${JSON.stringify(extra.suites)}`, '');
  out.push('| # | Severity | Category | Finding | Times |', '|---|---|---|---|---|');
  for (const f of findings) out.push(`| ${f.id} | ${f.severity} | ${f.category} | ${f.title.replaceAll('|', '\\|')} | ${f.count} |`);
  for (const f of findings) {
    out.push('', `## ${f.id}. [${f.severity}] ${f.title}`, '', `- **Suite:** ${f.suite}`, ...(f.routes.length > 0 ? [`- **Routes:** ${f.routes.join(', ')}`] : []), `- **Trying:** ${f.trying}`, `- **Expected:** ${f.expected}`, `- **Actual:** ${clip(f.actual, 1500)}`);
    if (f.exchange) out.push('', '**The request**', '', block(request(f.exchange)));
    if (f.history.length > 0) out.push('', '**Leading up to it**', '', block(f.history.map(request).join('\n')));
    if (f.serverLog.length > 0) out.push('', '**Engine log**', '', block(clip(f.serverLog.join('\n'), 3000)));
    out.push('', `Full detail, including the game state before and after: \`finding-${f.id}.json\``);
  }
  const covered = Object.entries((extra.coverage ?? {}) as Record<string, number>).sort();
  if (covered.length > 0) out.push('', '## What the run exercised', '', '| Event | Times |', '|---|---|', ...covered.map(([k, v]) => `| ${k} | ${v} |`));
  return `${out.join('\n')}\n`;
}
