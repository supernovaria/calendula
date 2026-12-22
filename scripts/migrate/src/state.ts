import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DoneEntry {
  newId: string;
  /** What was done: insert/import for events, patch/cancel for weeks of a series. */
  how: 'insert' | 'import' | 'patch' | 'cancel' | 'found';
  calendar: string;
}

export interface State {
  version: 1;
  /** Fixed at the first real run so a resumed run filters exactly the same events. */
  runStartedAt?: string;
  /** Source key -> calendar id in the new account. */
  calendars: Record<string, string>;
  /** Old event key -> what was written. Ids only, never titles. */
  done: Record<string, DoneEntry>;
}

export function emptyState(): State {
  return { version: 1, calendars: {}, done: {} };
}

export class StateFile {
  constructor(readonly path: string) {}

  load(): State {
    if (!existsSync(this.path)) return emptyState();
    const s = JSON.parse(readFileSync(this.path, 'utf8')) as State;
    if (s.version !== 1) throw new Error(`Unknown state file version in ${this.path}`);
    return s;
  }

  /** Write-then-rename, so a crash mid-write never leaves a half file. */
  save(s: State): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(s, null, 1));
    // Windows: antivirus or the indexer can briefly lock the target; retry instead of stopping the run.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, this.path);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || attempt >= 20) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
      }
    }
  }
}
