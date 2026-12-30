// Runs the server and starts it again when it asks to be restarted (exit code 75, which the admin dashboard's
// restart button uses). Any other exit ends this script with the same code, so a crash is not hidden.
//   node scripts/supervise.mjs node --import tsx src/index.ts
import { spawn } from 'node:child_process';

const RESTART = 75;
const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: node scripts/supervise.mjs <command> [args...]');
  process.exit(2);
}

let child = null;
let stopping = false;
const forward = (signal) => () => {
  stopping = true;
  child?.kill(signal);
};
process.on('SIGINT', forward('SIGINT'));
process.on('SIGTERM', forward('SIGTERM'));

function start() {
  child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, SUPERVISED: '1' } }); // SUPERVISED tells the server its restart button will work
  child.on('exit', (code, signal) => {
    child = null;
    if (!stopping && code === RESTART) {
      console.log('[supervisor] restarting the server');
      setTimeout(start, 500);
      return;
    }
    process.exit(code ?? (signal ? 1 : 0));
  });
}
start();
