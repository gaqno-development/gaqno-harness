import { createInterface } from "node:readline";
import { CONFIG_PATH, loadConfig, saveConfig } from "./config.js";
import { PROVIDERS } from "./providers.js";

/** Valida a chave do OpenRouter na API de verdade (GET /auth/key). */
export async function validateOpenRouterKey(key: string, fetchFn: typeof fetch = fetch): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetchFn("https://openrouter.ai/api/v1/auth/key", { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) return { ok: false, detail: `a API respondeu ${res.status} (chave recusada)` };
    const data = (await res.json()) as { data?: { label?: string; usage?: number; limit?: number | null } };
    const limit = data.data?.limit == null ? "sem teto" : `teto US$ ${data.data.limit}`;
    return { ok: true, detail: `válida · uso US$ ${data.data?.usage ?? 0} · ${limit}` };
  } catch (err) {
    return { ok: false, detail: `sem resposta da API (${(err as Error).message})` };
  }
}

/** Valida o Jira chamando /myself: devolve o nome da conta quando conecta. */
export async function validateJira(
  cfg: { baseUrl: string; email: string; apiToken: string },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const auth = Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString("base64");
    const res = await fetchFn(`${cfg.baseUrl.replace(/\/$/, "")}/rest/api/3/myself`, {
      headers: { Authorization: `Basic ${auth}`, Accept: "application/json" },
    });
    if (!res.ok) return { ok: false, detail: `o Jira respondeu ${res.status} (confira site, e-mail e token)` };
    const me = (await res.json()) as { displayName?: string; emailAddress?: string };
    return { ok: true, detail: `conectado como ${me.displayName ?? "?"} (${me.emailAddress ?? cfg.email})` };
  } catch (err) {
    return { ok: false, detail: `sem resposta do site (${(err as Error).message})` };
  }
}

function ask(rl: ReturnType<typeof createInterface>, question: string): Promise<string> {
  return new Promise((resolve) => rl.question(question, (answer) => resolve(answer.trim())));
}

/** Pergunta com eco mascarado (segredo não aparece na tela). */
function askSecret(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) {
      // Sem TTY não há como mascarar: lê a linha crua e segue.
      let buf = "";
      stdin.once("data", (d) => resolve(String(d).split("\n")[0].trim() || buf));
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    let value = "";
    const onData = (chunk: Buffer) => {
      for (const ch of String(chunk)) {
        if (ch === "\n" || ch === "\r") {
          stdin.setRawMode(false);
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f") {
          value = value.slice(0, -1);
          process.stdout.write("\b \b");
        } else {
          value += ch;
          process.stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

/**
 * O wizard de conexão: confere os CLIs locais, pede o que falta de
 * OpenRouter e Jira, VALIDA cada conexão com uma chamada real e só salva
 * o que passou. Enter vazio pula a etapa; o que já existe é mantido.
 */
export async function runConnectWizard(): Promise<void> {
  console.log("🔌 Wizard de conexão do gaqno-harness\n");
  console.log("Provedores locais:");
  for (const p of [PROVIDERS["claude-code"], PROVIDERS["codex"]]) {
    const a = await p.available();
    console.log(`  ${p.id} · ${a.ok ? "✓" : "✗"} ${a.detail}`);
  }

  const existing = await loadConfig();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const saved: string[] = [];

  console.log("\nOpenRouter (provedor via API):");
  if (existing.openrouterApiKey && !process.env.OPENROUTER_API_KEY) console.log("  já configurado no arquivo (Enter mantém)");
  const orKey = await askSecret("  Chave de API (Enter pula): ");
  if (orKey) {
    const v = await validateOpenRouterKey(orKey);
    console.log(`  ${v.ok ? "✓" : "✗"} ${v.detail}`);
    if (v.ok) {
      await saveConfig({ openrouterApiKey: orKey });
      saved.push("OpenRouter");
    }
  }

  console.log("\nJira (tracker):");
  if (existing.jira) console.log(`  já configurado (${existing.jira.baseUrl}, Enter mantém cada campo)`);
  const baseUrl = (await ask(rl, "  Site (ex.: https://empresa.atlassian.net): ")) || existing.jira?.baseUrl || "";
  if (baseUrl) {
    const email = (await ask(rl, "  E-mail da conta Atlassian: ")) || existing.jira?.email || "";
    const apiToken = (await askSecret("  API token (id.atlassian.com > API tokens): ")) || existing.jira?.apiToken || "";
    if (email && apiToken) {
      const v = await validateJira({ baseUrl, email, apiToken });
      console.log(`  ${v.ok ? "✓" : "✗"} ${v.detail}`);
      if (v.ok) {
        await saveConfig({ jira: { baseUrl: baseUrl.replace(/\/$/, ""), email, apiToken } });
        saved.push("Jira");
      }
    } else {
      console.log("  etapa pulada (faltou e-mail ou token)");
    }
  }
  rl.close();

  console.log(`\nResumo: ${saved.length ? `salvo agora: ${saved.join(", ")} · ` : ""}configuração em ${CONFIG_PATH} (permissão 0600). Ambiente sempre vence o arquivo.`);
}
