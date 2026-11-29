import type { Database } from '@kinoshelf/core';

export interface IgnoredFile {
  readonly path: string;
  /** ISO 8601. */
  readonly ignoredAt: string;
}

/**
 * The videos set aside by hand, by path. A scan leaves them out from then on, so a file no provider
 * knows (a special, a bonus) stops coming back to be validated; nothing on the disk changes. The
 * Settings list them, and showing one again lets the next scan read it.
 */
export class IgnoredFiles {
  constructor(private readonly database: Database) {}

  add(paths: readonly string[], now = new Date()): void {
    const statement = this.database.prepare(
      'INSERT OR IGNORE INTO ignored_files (path, ignored_at) VALUES (?, ?)',
    );
    for (const path of new Set(paths)) {
      statement.run(path, now.toISOString());
    }
  }

  /** Every ignored path, for a scan to leave out. */
  paths(): Set<string> {
    return new Set(
      this.database
        .prepare<[], { path: string }>('SELECT path FROM ignored_files')
        .all()
        .map(({ path }) => path),
    );
  }

  list(): IgnoredFile[] {
    return this.database
      .prepare<[], { path: string; ignored_at: string }>(
        'SELECT path, ignored_at FROM ignored_files ORDER BY path',
      )
      .all()
      .map(({ path, ignored_at }) => ({ path, ignoredAt: ignored_at }));
  }

  /** Shows these files again; returns how many were ignored. */
  restore(paths: readonly string[]): number {
    return this.database
      .prepare('DELETE FROM ignored_files WHERE path IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(paths)).changes;
  }
}
