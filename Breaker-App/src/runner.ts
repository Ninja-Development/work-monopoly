import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { Engine } from './engine.js';
import { RunLog } from './log.js';
import { Session, Stopped } from './session.js';
import { abuse, clocks, limits, organiser } from './suites/abuse.js';
import { access } from './suites/access.js';
import { gameplay } from './suites/gameplay.js';
import { input } from './suites/input.js';

export const SUITES = {
  input: 'Bad input: malformed, oversized and wrongly typed requests',
  access: 'Access: tokens, names, seats and organiser routes',
  gameplay: 'Rules: random and hostile games, checked after every move',
  organiser: 'Organiser commands in the middle of games',
  clocks: 'Turn clocks and timeouts (about 20 seconds)',
  abuse: 'Flooding and hoarding',
  limits: 'Rate limits',
} as const;
export type Suite = keyof typeof SUITES;

export const configSchema = z.object({
  seed: z.coerce.number().int().min(0).max(4_294_967_295).default(1),
  games: z.coerce.number().int().min(1).max(2000).default(30),
  steps: z.coerce.number().int().min(10).max(5000).default(600),
  suites: z.array(z.enum(Object.keys(SUITES) as [Suite, ...Suite[]])).min(1).default(Object.keys(SUITES) as Suite[]),
});
export type Config = z.infer<typeof configSchema>;

export const REPORTS = fileURLToPath(new URL('../reports/', import.meta.url));

export interface Run {
  log: RunLog;
  config: Config;
  status: 'running' | 'finished' | 'stopped' | 'failed';
  note: string;
  stop(): void;
  done: Promise<void>;
}

export function startRun(config: Config, root = REPORTS): Run {
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-seed${config.seed}`;
  const log = new RunLog(root, runId, config.seed);
  let stopping = false;
  const run: Run = { log, config, status: 'running', note: 'starting the engine', stop: () => void (stopping = true), done: Promise.resolve() };

  run.done = (async () => {
    const engine = new Engine(config.seed);
    const failures: string[] = [];
    try {
      await engine.start();
      const session = new Session(engine, log, config.seed, () => stopping);
      const steps: Record<Suite, (progress: (n: string) => void) => Promise<void>> = {
        input: (p) => input(session, p),
        access: () => access(session),
        gameplay: (p) => gameplay(session, config, p),
        organiser: () => organiser(session),
        clocks: (p) => clocks(session, p),
        abuse: (p) => abuse(session, p),
        limits: () => limits(log, config.seed, () => stopping),
      };
      for (const suite of config.suites) {
        session.suite = suite;
        run.note = SUITES[suite];
        try {
          await steps[suite]((note) => (run.note = `${suite}: ${note}`));
        } catch (e) {
          if (e instanceof Stopped) throw e;
          // A suite that cannot carry on is itself worth knowing about; the others still run.
          const why = e instanceof Error ? (e.stack ?? e.message) : String(e);
          failures.push(`${suite}: ${why}`);
          session.fail({ key: `suite:${suite}`, severity: 'medium', category: 'run', title: `The ${suite} suite could not finish`, expected: 'the suite runs to the end', actual: why }, 'run the suite');
        }
      }
      run.status = 'finished';
    } catch (e) {
      run.status = e instanceof Stopped ? 'stopped' : 'failed';
      if (!(e instanceof Stopped)) run.note = e instanceof Error ? e.message : String(e);
    } finally {
      await engine.stop();
      log.write({ suites: config.suites, status: run.status, failures });
      if (run.status !== 'failed') run.note = `${log.attempts} requests, ${log.findings.size} findings`;
    }
  })();
  return run;
}
