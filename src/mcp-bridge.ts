import { basename } from "node:path";

interface Launch {
  command?: string;
  args?: string[];
}

const BRIDGE = "mcp-bridge";
const WITHOUT_SESSION = "--no-session-id";
const SESSION_OPTIONS = new Set(["--agent", "--channel"]);

const needsSession = ({ command, args = [] }: Launch): boolean => basename(command ?? "") === "ai-memory" && args.includes(BRIDGE) && !args.includes(WITHOUT_SESSION);

const isSessionOption = (arg: string): boolean => SESSION_OPTIONS.has(arg.split("=")[0]);

export function withoutClaudeSession<T extends Launch>(server: T): T {
  if (!needsSession(server)) return server;
  const args = server.args!.filter((arg, i, all) => !isSessionOption(arg) && !SESSION_OPTIONS.has(all[i - 1]));
  return { ...server, args: [...args, WITHOUT_SESSION] };
}
