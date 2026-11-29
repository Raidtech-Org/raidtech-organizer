import type { Candidate, Database, PlanItem } from '@kinoshelf/core';

/**
 * The works chosen by hand, by path: a validation, or a match corrected from a work's page. A scan
 * reads the names alone, so without this a work the name does not settle (`Star Wars - Episode II
 * - Attack of the Clones (2002).mkv` scores close to the other episodes) waits to be validated
 * again after every scan. Both the path the file had and the one its plan gives it are kept, so the
 * choice holds before and after its transfer.
 */
export class ManualMatches {
  constructor(private readonly database: Database) {}

  remember(paths: readonly string[], candidate: Candidate, now = new Date()): void {
    const statement = this.database.prepare(
      'INSERT OR REPLACE INTO manual_matches (path, candidate, chosen_at) VALUES (?, ?, ?)',
    );
    for (const path of new Set(paths)) {
      statement.run(path, JSON.stringify(candidate), now.toISOString());
    }
  }

  recall(path: string): Candidate | undefined {
    const row = this.database
      .prepare('SELECT candidate FROM manual_matches WHERE path = ?')
      .get(path) as { candidate: string } | undefined;
    return row === undefined ? undefined : (JSON.parse(row.candidate) as Candidate);
  }
}

export const sameWork = (a: Candidate, b: Candidate): boolean =>
  a.kind === b.kind && a.id.provider === b.id.provider && a.id.id === b.id.id;

/** Where a planned video is now and where its plan puts it. */
export function pathsOf(path: string, item: PlanItem | null | undefined): string[] {
  const moved = (item?.operations ?? []).flatMap((operation) =>
    operation.type === 'transfer' && operation.role === 'main' ? [operation.destination] : [],
  );
  return [path, ...moved];
}
