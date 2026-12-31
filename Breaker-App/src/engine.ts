import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HOST_SCRIPT = fileURLToPath(new URL('./host/engineHost.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export interface Limits { register?: number; requests?: number; auth?: number }

/** One private engine process. Its error log is kept so a finding can carry the server's stack trace. */
export class Engine {
  port = 0;
  readonly adminPassword = randomUUID();
  private child: ChildProcess | null = null;
  private errors: string[] = [];
  private stderr = '';
  exited: string | null = null;

  constructor(private seed: number, private limits: Limits = {}) {}

  async start(): Promise<void> {
    this.exited = null;
    this.stderr = '';
    const child = spawn(process.execPath, ['--import', 'tsx', HOST_SCRIPT], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        BREAKER_SEED: String(this.seed),
        ADMIN_PASSWORD: this.adminPassword,
        LIMIT_REGISTER: String(this.limits.register ?? 0),
        LIMIT_REQUESTS: String(this.limits.requests ?? 0),
        LIMIT_AUTH: String(this.limits.auth ?? 0),
      },
    });
    this.child = child;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`The engine did not start. ${this.stderr}`)), 30_000);
      let buffer = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const listening = /^BREAKER_LISTENING (\d+)/.exec(line);
          if (listening) {
            this.port = Number(listening[1]);
            clearTimeout(timeout);
            resolve();
          } else if (/"level":(50|60)/.test(line)) this.errors.push(line.slice(0, 4000));
        }
      });
      child.stderr!.on('data', (chunk: Buffer) => (this.stderr = (this.stderr + chunk.toString()).slice(-6000)));
      child.on('exit', (code, signal) => {
        if (this.child === child) this.exited = `exit code ${code}, signal ${signal}\n${this.stderr}`;
        clearTimeout(timeout);
        reject(new Error(`The engine stopped while starting. ${this.stderr}`));
      });
    });
  }

  /** Server errors logged since the last call. */
  takeErrors(): string[] {
    return this.errors.splice(0);
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.kill();
    });
  }
}
