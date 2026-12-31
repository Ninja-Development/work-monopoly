import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { defaultSettings, playRequestSchema, settingsSchema, type PlayRequest, type Settings } from './settings.js';

interface Credential {
  playerId: string;
  token: string;
}

interface Data {
  settings: Settings;
  /** Keyed by engine and name, so a token is only ever sent to the engine that issued it. */
  credentials: Record<string, Credential>;
  /** What was last asked for, so a game resumed after a restart can be followed by another like it. */
  request?: PlayRequest;
}

const key = (s: Settings) => `${s.engineUrl}|${s.name.toLowerCase()}`;

export class Store {
  private data: Data;

  constructor(private readonly file: string) {
    this.data = { settings: defaultSettings(), credentials: {} };
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    // A damaged file stops startup rather than being overwritten: it holds the only copy of the tokens.
    const saved = JSON.parse(text) as Partial<Data>;
    this.data = {
      settings: settingsSchema.parse({ ...defaultSettings(), ...saved.settings }),
      credentials: saved.credentials ?? {},
      request: playRequestSchema.safeParse(saved.request).data,
    };
  }

  get settings(): Settings {
    return this.data.settings;
  }

  saveSettings(settings: Settings): void {
    this.data.settings = settings;
    this.write();
  }

  credential(): Credential | undefined {
    return this.data.credentials[key(this.data.settings)];
  }

  saveCredential(credential: Credential | undefined): void {
    if (credential) this.data.credentials[key(this.data.settings)] = credential;
    else delete this.data.credentials[key(this.data.settings)];
    this.write();
  }

  get request(): PlayRequest | undefined {
    return this.data.request;
  }

  saveRequest(request: PlayRequest | undefined): void {
    this.data.request = request;
    this.write();
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(temp, this.file);
  }
}
