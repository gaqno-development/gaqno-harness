const NAME = /(token|secret|passw(or)?d|api_?key|private_?key|access_?key|credentials?|database_ur[il]|dsn)$/i;
const PUBLIC_NAME = /(ur[il]|host|port|user(name)?|client_?id|email|mode|region|project|org|dir|path)$/i;
const MIN_LENGTH = 8;

export const isPublicName = (name: string): boolean => PUBLIC_NAME.test(name) && !NAME.test(name);

const SHAPES: [RegExp, string][] = [
  [/\bATATT[\w=-]{20,}/g, "***"],
  [/\b(?:gh[pousr]_\w{30,}|github_pat_\w{30,}|glpat-[\w-]{20,}|glsa_\w{30,}|xox[abeprs]-[\w-]{10,}|npm_\w{30,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35})/g, "***"],
  [/\bsk-[\w-]{20,}/g, "***"],
  [/\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{10,}/g, "***"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[^"]*?-----END [A-Z ]*PRIVATE KEY-----/g, "***"],
  [/(:\/\/[^:/@\s"\\]+:)[^@\s"\\/]+@/g, "$1***@"],
];

const known = new Set<string>();

export function learnSecrets(...values: (string | undefined)[]): void {
  for (const v of values) if (v && v.length >= MIN_LENGTH) known.add(v);
}

export function learnNamed(vars: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(vars)) if (NAME.test(name)) learnSecrets(value);
}

export function maskSecrets(text: string): string {
  learnNamed(process.env);
  let out = text;
  for (const secret of [...known].sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join("***");
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) out = out.split(escaped).join("***");
  }
  return SHAPES.reduce((acc, [shape, mark]) => acc.replace(shape, mark), out);
}

const own = new Set<string>();

export function setOwnEnv(name: string, value: string): void {
  process.env[name] = value;
  own.add(name);
}

export function dropOwnEnv(...names: string[]): void {
  for (const name of names) if (own.delete(name)) delete process.env[name];
}

export function agentEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of own) delete env[name];
  return env;
}
