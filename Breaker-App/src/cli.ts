// `npm run break -- --seed 7 --games 50 --suites input,gameplay`
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { configSchema, startRun } from './runner.js';

const { values } = parseArgs({ options: { seed: { type: 'string' }, games: { type: 'string' }, steps: { type: 'string' }, suites: { type: 'string' } } });
const run = startRun(configSchema.parse({ ...values, suites: values.suites?.split(',') }));
let last = '';
const timer = setInterval(() => {
  const line = `${run.log.attempts} requests, ${run.log.findings.size} findings - ${run.note}`;
  if (line !== last) console.log((last = line));
}, 5000);
await run.done;
clearInterval(timer);
for (const f of run.log.sorted()) console.log(`[${f.severity}] ${f.title} (x${f.count})`);
console.log(`\n${run.status}: ${run.note}\nReport: ${join(run.log.dir, 'report.md')}`);
process.exitCode = run.status === 'finished' && run.log.findings.size === 0 ? 0 : 1;
