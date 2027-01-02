import { fileURLToPath } from "node:url";

const WATCHED_TOOLS = "Bash|Read|Edit|MultiEdit|Write|NotebookEdit|Grep";
const HOOK_TIMEOUT_S = 10;
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

export function guardHooks(agent = "agente"): object {
  const command = [process.execPath, fileURLToPath(new URL("./hook.js", import.meta.url)), agent].map(quoted).join(" ");
  return { PreToolUse: [{ matcher: WATCHED_TOOLS, hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_S }] }] };
}
