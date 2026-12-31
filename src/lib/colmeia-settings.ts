type Env = Record<string, string | undefined>;

export function colmeiaSetting(env: Env, name: string): string | undefined {
  return env[name] ?? env[name.replace("COLMEIA", "ENXAME")];
}
