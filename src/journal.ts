import { mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Cancel, Close } from './model.js';

export interface JournalEntry {
  at: string;
  actionId: string;
  action: 'cancel-all' | 'flatten';
  event: 'dry-run' | 'intent' | 'receipt';
  plan?: (Cancel | Close)[];
  index?: number;
  outcome?: 'acknowledged' | 'unknown';
  orderId?: string;
}
// Explicit projection also protects JavaScript callers that pass an entire SDK
// response or attach transport diagnostics to a typed record.
const journalFields = [
  'at',
  'actionId',
  'action',
  'event',
  'plan',
  'index',
  'outcome',
  'orderId',
  'exchange',
  'market',
  'symbol',
  'clientOrderId',
  'marginMode',
  'assetId',
  'positionSize',
  'quantity',
  'side',
  'limitPrice',
  'estimatedNotional',
  'riskNotional',
  'reduceOnly',
  'timeInForce',
  'mode',
];
function errno(e: unknown, code: string) {
  return (e as NodeJS.ErrnoException)?.code === code;
}

/** Filesystem bakery lock. Each participant owns a unique filename. Atomic rename
 * publishes its ticket. Reclaiming a dead PID can never unlink a successor's lock. */
async function locked<T>(file: string, work: () => Promise<T>) {
  const dir = file + '.locks';
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const owner = process.pid + '-' + randomUUID();
  let mine = join(dir, 'choosing-' + owner);
  const handle = await open(mine, 'wx', 0o600);
  await handle.close();
  async function peers() {
    const names = await readdir(dir);
    const live: { ticket: number; owner: string }[] = [];
    for (const name of names) {
      const match = /^(choosing|\d+)-(\d+)-([a-f0-9-]+)$/.exec(name);
      if (!match) throw new Error('Unexpected journal lock file');
      try {
        process.kill(Number(match[2]), 0);
      } catch (e) {
        if (errno(e, 'ESRCH')) {
          await unlink(join(dir, name)).catch((e) => {
            if (!errno(e, 'ENOENT')) throw e;
          });
          continue;
        }
        if (!errno(e, 'EPERM')) throw e;
      }
      live.push({ ticket: match[1] === 'choosing' ? 0 : Number(match[1]), owner: match[2] + '-' + match[3] });
    }
    return live;
  }
  try {
    const ticket = (await peers()).reduce((max, p) => Math.max(max, p.ticket), 0) + 1;
    const published = join(dir, ticket + '-' + owner);
    await rename(mine, published);
    mine = published;
    const until = Date.now() + 15000;
    while ((await peers()).some((p) => p.ticket < ticket || (p.ticket === ticket && p.owner < owner))) {
      if (Date.now() > until) throw new Error('Timed out waiting for journal writer');
      await delay(15);
    }
    return await work();
  } finally {
    await unlink(mine);
  }
}
export class PanicJournal {
  readonly path: string;
  constructor(path = './panic-journal.jsonl') {
    this.path = resolve(path);
  }
  private async entries(): Promise<JournalEntry[]> {
    let data: string;
    try {
      data = await readFile(this.path, 'utf8');
    } catch (e) {
      if (errno(e, 'ENOENT')) return [];
      throw e;
    }
    if (!data) return [];
    if (!data.endsWith('\n')) throw new Error('Incomplete journal record; inspect before dispatch');
    return data
      .trimEnd()
      .split('\n')
      .map((line) => {
        let r;
        try {
          r = JSON.parse(line);
        } catch {
          throw new Error('Invalid journal JSON');
        }
        if (
          !r ||
          !['intent', 'dry-run', 'receipt'].includes(r.event) ||
          !r.actionId ||
          !['cancel-all', 'flatten'].includes(r.action)
        )
          throw new Error('Invalid journal record');
        return r as JournalEntry;
      });
  }
  read() {
    return locked(this.path, () => this.entries());
  }
  /** Re-check and reserve the complete live action in one critical section. */
  record(entry: Omit<JournalEntry, 'at'>): Promise<boolean> {
    return locked(this.path, async () => {
      const rows = await this.entries();
      if (entry.event === 'intent' && rows.some((r) => r.actionId === entry.actionId && r.event === 'intent'))
        return false;
      const f = await open(this.path, 'a', 0o600);
      try {
        await f.writeFile(JSON.stringify({ ...entry, at: new Date().toISOString() }, journalFields) + '\n');
        await f.sync();
      } finally {
        await f.close();
      }
      if (process.platform !== 'win32' && !rows.length) {
        const d = await open(dirname(this.path), 'r');
        try {
          await d.sync();
        } finally {
          await d.close();
        }
      }
      return true;
    });
  }
}
