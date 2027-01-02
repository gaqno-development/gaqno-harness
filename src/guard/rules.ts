import { commandsIn } from "./shell.js";

export interface Finding {
  level: "never" | "person";
  reason: string;
}

type Input = Record<string, unknown>;
type Rule = (args: string[]) => Finding | undefined;

const never = (reason: string): Finding => ({ level: "never", reason });
const person = (reason: string): Finding => ({ level: "person", reason });

const MAIN_BRANCH = /^(?:refs\/heads\/)?(?:main|master)$/;
const WHOLE_TREE = /^(?:\/+\*?|~\/?\*?|\$\{?HOME\}?\/?\*?|\/(?:home|root|Users|etc|usr|var)(?:\/[^/]+)?\/?\*?|\.\.(?:\/\.\.)*\/?\*?)$/;
const CREDENTIAL = /(?:^|\/)(?:\.claude\.json|\.netrc|\.ssh\/id_[^/]*|\.aws\/credentials|\.codex\/auth\.json|\.config\/gh\/hosts\.yml|\.kube\/config|gaqno-harness\/(?:orgs\/[^/]+\/)?(?:config|mcp-tokens)\.json)$/;
const DESTRUCTIVE_SQL = /\b(?:drop\s+(?:table|database|schema)|truncate)\b/i;
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree"]);

const hasFlag = (args: string[], long: RegExp, short?: RegExp): boolean => args.some((arg) => long.test(arg) || (short !== undefined && /^-[A-Za-z]+$/.test(arg) && short.test(arg)));
const hasPair = (args: string[], first: string, second: string): boolean => args.some((arg, i) => arg === first && args[i + 1] === second);

function gitSubcommand(args: string[]): { name?: string; rest: string[] } {
  let i = 0;
  while (args[i]?.startsWith("-")) i += GIT_OPTIONS_WITH_VALUE.has(args[i]) ? 2 : 1;
  return { name: args[i], rest: args.slice(i + 1) };
}

const git: Rule = (args) => {
  const { name, rest } = gitSubcommand(args);
  if (args.some((arg) => /^core\.hooksPath=/i.test(arg)) || hasFlag(rest, /^--no-verify$/) || (name === "commit" && rest.some((arg) => /^-[aqsv]*n[aqsv]*m?$/.test(arg)))) return never("pular os hooks do git");
  if (name !== "push") return undefined;
  const targets = rest.filter((arg) => !arg.startsWith("-"));
  if (hasFlag(rest, /^--(?:force|mirror)/, /f/) || targets.some((ref) => ref.startsWith("+"))) return never("push forçado, que apaga trabalho dos outros");
  return targets.some((ref) => MAIN_BRANCH.test(ref.split(":").at(-1)!)) ? person("push direto na branch principal") : undefined;
};

const gh: Rule = (args) => {
  if (hasPair(args, "repo", "delete")) return never("apagar um repositório");
  const merges = hasPair(args, "pr", "merge") || (args[0] === "api" && args.some((arg) => /\/merge$/.test(arg)));
  return merges ? person("mesclar uma PR") : undefined;
};

const rm: Rule = (args) => hasFlag(args, /^--recursive$/, /r/i) && args.some((arg) => WHOLE_TREE.test(arg)) ? never("apagar uma pasta inteira do sistema ou do usuário") : undefined;

const sql: Rule = (args) => (args.some((arg) => DESTRUCTIVE_SQL.test(arg)) ? person("apagar dados do banco") : undefined);

const whenAction = (actions: string[], reason: string): Rule => (args) => (args.some((arg) => actions.includes(arg)) ? person(reason) : undefined);

const RULES: Record<string, Rule> = {
  git,
  gh,
  rm,
  psql: sql,
  mysql: sql,
  kubectl: whenAction(["apply", "delete", "replace", "patch", "scale", "rollout", "drain"], "mudar o cluster"),
  helm: whenAction(["install", "upgrade", "uninstall", "rollback"], "mudar o cluster"),
  terraform: whenAction(["apply", "destroy"], "mudar a infraestrutura"),
  npm: whenAction(["publish"], "publicar um pacote"),
};

const expandHome = (path: string): string => path.replace(/^(?:~|\$\{?HOME\}?)(?=\/)/, "");
const touchesCredential = (values: string[]): Finding | undefined => (values.some((value) => CREDENTIAL.test(expandHome(value))) ? person("ler ou mudar um arquivo de credencial") : undefined);

function inspectShell(command: string): Finding | undefined {
  const findings = commandsIn(command).flatMap(([program, ...args]) => [(Object.hasOwn(RULES, program) ? RULES[program] : undefined)?.(args), touchesCredential(args)]);
  return findings.find((finding) => finding?.level === "never") ?? findings.find(Boolean);
}

export function inspect(toolName: string, input: Input): Finding | undefined {
  if (toolName === "Bash") return typeof input.command === "string" ? inspectShell(input.command) : undefined;
  const paths = [input.file_path, input.path, input.notebook_path].filter((value): value is string => typeof value === "string");
  return touchesCredential(paths);
}
