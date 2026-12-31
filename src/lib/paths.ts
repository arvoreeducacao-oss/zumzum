import path from "node:path";

type Env = Record<string, string | undefined>;

export function dataDirectory(env: Env = process.env): string {
  return path.resolve(/* turbopackIgnore: true */ env.DATA_DIR?.trim() || "./data");
}

export function migrationsDirectory(env: Env = process.env): string {
  return path.resolve(/* turbopackIgnore: true */ env.MIGRATIONS_DIR?.trim() || "./migrations");
}
