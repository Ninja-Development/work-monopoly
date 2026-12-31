// Runs a private copy of the engine for the breaker: in memory, seeded dice, on a free port.
// This is the only file that imports engine code. The checks never do, so they cannot share its bugs.
import { buildApp } from '../../../src/api/server.js';
import { seededRandom } from '../../../src/engine/random.js';

const num = (name: string) => Number(process.env[name] ?? 0);
const app = buildApp({
  random: seededRandom(num('BREAKER_SEED')),
  logger: true,
  adminPassword: process.env.ADMIN_PASSWORD,
  rateLimits: { registerPerHour: num('LIMIT_REGISTER'), requestsPerMinute: num('LIMIT_REQUESTS'), authFailuresPerMinute: num('LIMIT_AUTH') },
});
await app.listen({ port: 0, host: '127.0.0.1' });
const address = app.server.address();
process.stdout.write(`BREAKER_LISTENING ${typeof address === 'object' && address ? address.port : 0}\n`);
process.on('disconnect', () => process.exit(0)); // never outlive the breaker
