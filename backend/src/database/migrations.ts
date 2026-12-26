// Versioned schema migrations: numbered .sql files in backend/database/migrations/.
// The same relative path works from src/ (tsx) and dist/ (the Docker image copies database/ to /app/database).
export const MIGRATIONS_DIR = new URL('../../database/migrations/', import.meta.url);

const FILE_RE = /^(\d{3})_([a-z0-9_]+)\.sql$/;

export interface Migration {
  version: number;
  name: string;
  file: string;
}

// Turns a directory listing into the ordered list of migrations. Throws on a badly named .sql
// file (a typo must not be skipped silently) or on two files sharing a version.
export function planMigrations(files: string[]): Migration[] {
  const seen = new Map<number, string>();
  const plan: Migration[] = [];
  for (const file of files) {
    if (!file.endsWith('.sql')) continue;
    const m = FILE_RE.exec(file);
    if (!m) throw new Error(`Migration file "${file}" must be named like 002_add_something.sql`);
    const version = Number(m[1]);
    const clash = seen.get(version);
    if (clash) throw new Error(`Migrations "${clash}" and "${file}" share version ${m[1]}`);
    seen.set(version, file);
    plan.push({ version, name: m[2], file });
  }
  return plan.sort((a, b) => a.version - b.version);
}

export function pendingMigrations(plan: Migration[], applied: Iterable<number>): Migration[] {
  const done = new Set(applied);
  return plan.filter((m) => !done.has(m.version));
}
