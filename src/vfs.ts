import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";

/**
 * Tiny file API used for all persisted state (session, taste profile, store cache, credentials file).
 * - Node (stdio / HTTP): the real filesystem.
 * - Cloudflare Workers: an in-memory map per request/user, loaded from and saved to KV by the worker.
 *   AsyncLocalStorage keeps concurrent requests of different users apart.
 */
export interface Vfs {
  read(file: string): string | undefined;
  write(file: string, data: string): void;
  mtime(file: string): number | undefined;
  remove(file: string): void;
}

export const nodeVfs: Vfs = {
  read(file) {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  },
  write(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600);
  },
  mtime(file) {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return undefined;
    }
  },
  remove(file) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* already gone */
    }
  },
};

/** In-memory file map (used by the Cloudflare Worker); `dirty` tells the worker whether to save. */
export class MemoryVfs implements Vfs {
  dirty = false;
  constructor(readonly files: Record<string, { data: string; mtime: number }> = {}) {}
  read(file: string) {
    return this.files[file]?.data;
  }
  write(file: string, data: string) {
    if (this.files[file]?.data === data) return;
    this.files[file] = { data, mtime: Date.now() };
    this.dirty = true;
  }
  mtime(file: string) {
    return this.files[file]?.mtime;
  }
  remove(file: string) {
    if (this.files[file]) {
      delete this.files[file];
      this.dirty = true;
    }
  }
}

const storage = new AsyncLocalStorage<Vfs>();

/** The file API for the current request (worker) or the real filesystem (Node). */
export const vfs = (): Vfs => storage.getStore() ?? nodeVfs;

export function withVfs<T>(v: Vfs, fn: () => Promise<T>): Promise<T> {
  return storage.run(v, fn);
}
