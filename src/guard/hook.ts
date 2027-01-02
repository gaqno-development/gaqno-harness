import { text } from "node:stream/consumers";
import { logGuard, requestText } from "./log.js";
import { inspect } from "./rules.js";

interface HookCall {
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

const DECISION = { never: "deny", person: "ask" } as const;

async function main(agent: string): Promise<void> {
  const { tool_name: tool = "", tool_input: input = {} } = JSON.parse(await text(process.stdin)) as HookCall;
  const finding = inspect(tool, input);
  if (!finding) return;
  const reason = finding.level === "never" ? `Bloqueado pela proteção do harness: ${finding.reason}. Não contorne: siga por outro caminho ou relate ao usuário.` : `Precisa do usuário: ${finding.reason}.`;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: DECISION[finding.level], permissionDecisionReason: reason } }));
  logGuard({ agent, action: finding.level === "never" ? "blocked" : "asked", request: requestText(tool, input), reason: finding.reason });
}

main(process.argv[2] ?? "agente").catch((err: Error) => {
  process.stderr.write(`A proteção do harness não conseguiu avaliar este pedido: ${err.message}\n`);
  process.exitCode = 2;
});
