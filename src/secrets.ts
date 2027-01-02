/**
 * Credencial não vai para histórico nem para agente. Aqui moram as duas
 * travas: `maskSecrets`, por onde passa tudo o que é gravado, e `agentEnv`,
 * o ambiente que os agentes recebem.
 */
const NAME = /(token|secret|passw(or)?d|api_?key|private_?key|access_?key|credentials?|database_ur[il]|dsn)$/i;
/** Valor curto casaria com palavra comum do texto. */
const MIN_LENGTH = 8;

/** Formatos conhecidos, para a credencial que o harness nunca viu. Nenhum atravessa aspas: o texto pode ser JSON. */
const SHAPES: [RegExp, string][] = [
  [/\bATATT[\w=-]{20,}/g, "***"],
  [/\b(?:gh[pousr]_\w{30,}|github_pat_\w{30,}|glpat-[\w-]{20,}|glsa_\w{30,}|xox[abeprs]-[\w-]{10,}|npm_\w{30,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35})/g, "***"],
  [/\bsk-[\w-]{20,}/g, "***"],
  [/\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{10,}/g, "***"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[^"]*?-----END [A-Z ]*PRIVATE KEY-----/g, "***"],
  [/(:\/\/[^:/@\s"\\]+:)[^@\s"\\/]+@/g, "$1***@"],
];

const known = new Set<string>();

/** Guarda valores que não podem ser gravados. */
export function learnSecrets(...values: (string | undefined)[]): void {
  for (const v of values) if (v && v.length >= MIN_LENGTH) known.add(v);
}

/** Dos pares nome e valor, guarda os que têm nome de credencial. */
export function learnNamed(vars: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(vars)) if (NAME.test(name)) learnSecrets(value);
}

/** Troca credencial por `***`. Serve para texto puro e para JSON já escrito. */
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

/** Põe no ambiente do harness uma credencial do arquivo de configuração: serve a ele, não aos agentes. */
export function setOwnEnv(name: string, value: string): void {
  process.env[name] = value;
  own.add(name);
}

/** Desfaz o `setOwnEnv`; variável que veio do shell não é mexida. */
export function dropOwnEnv(...names: string[]): void {
  for (const name of names) if (own.delete(name)) delete process.env[name];
}

/** O ambiente dos agentes e dos passos: o do harness, sem as credenciais que só ele usa. */
export function agentEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of own) delete env[name];
  return env;
}
