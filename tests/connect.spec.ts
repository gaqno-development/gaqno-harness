import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyConfigToEnv, envWithoutConfig, forgetConfig, loadConfig, reloadConfigEnv, rememberConfig, saveConfig } from "../src/config.js";
import { validateJira } from "../src/connections/board.js";
import { openRouterConnection, validateOpenRouterKey } from "../src/connections/models.js";

describe("config", () => {
  it("salva com 0600, relê, e a conta escolhida vale inteira, mesmo com outra no shell", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-cfg-"));
    const path = join(dir, "config.json");
    await saveConfig({ openrouterApiKey: "sk-file", jira: { baseUrl: "https://x.atlassian.net", email: "a@b.c", apiToken: "t" } }, path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await loadConfig(path)).openrouterApiKey).toBe("sk-file");
    expect(JSON.parse(await readFile(path, "utf8")).jira.email).toBe("a@b.c");

    delete process.env.OPENROUTER_API_KEY;
    process.env.JIRA_EMAIL = "outra@conta.c";
    await applyConfigToEnv(path);
    expect(process.env.OPENROUTER_API_KEY).toBe("sk-file");
    expect(process.env.JIRA_EMAIL).toBe("a@b.c");
    expect(process.env.JIRA_API_TOKEN).toBe("t");
  });

  it("remover apaga só o que foi pedido, e devolve a variável que veio do shell", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "harness-cfg-")), "config.json");
    process.env.JIRA_EMAIL = "do@shell";
    await saveConfig({ openrouterApiKey: "sk", jira: { baseUrl: "https://x", email: "a@b.c", apiToken: "t" }, board: { provider: "jira" } }, path);
    await applyConfigToEnv(path);
    await forgetConfig(["jira", "board"], path);
    expect(await loadConfig(path)).toEqual({ openrouterApiKey: "sk" });
    expect(process.env.JIRA_API_TOKEN).toBeUndefined();
    expect(process.env.JIRA_EMAIL).toBe("do@shell");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("o que a pessoa acabou de informar vale na hora, mesmo com outro valor no ambiente", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "harness-cfg-")), "config.json");
    vi.stubEnv("HARNESS_OPENCODE_MODEL", "antigo/modelo");
    await rememberConfig({ opencode: { model: "novo/modelo" } }, path);
    expect(process.env.HARNESS_OPENCODE_MODEL).toBe("novo/modelo");
    expect((await loadConfig(path)).opencode?.model).toBe("novo/modelo");
    vi.unstubAllEnvs();
  });

  it("chave trocada por outro processo vale na volta, e ele não herda a velha; a do shell fica", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "harness-cfg-")), "config.json");
    process.env.JIRA_EMAIL = "do@shell";
    await saveConfig({ openrouterApiKey: "sk-velha" }, path);
    await applyConfigToEnv(path);
    expect(envWithoutConfig().OPENROUTER_API_KEY).toBeUndefined();
    expect(envWithoutConfig().JIRA_EMAIL).toBe("do@shell");
    await saveConfig({ openrouterApiKey: "sk-nova" }, path);
    await reloadConfigEnv(path);
    expect(process.env.OPENROUTER_API_KEY).toBe("sk-nova");
    expect(process.env.JIRA_EMAIL).toBe("do@shell");
  });

  it("OpenRouter sem resposta é fora do ar, e não chave errada", async () => {
    process.env.OPENROUTER_API_KEY = "sk-x";
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("timeout")));
    expect(await openRouterConnection.check()).toMatchObject({ state: "offline", linked: true });
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    expect((await openRouterConnection.check()).state).toBe("setup");
    vi.unstubAllGlobals();
  });

  afterEach(async () => {
    await reloadConfigEnv("/nao/existe");
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.JIRA_EMAIL;
    delete process.env.JIRA_API_TOKEN;
    delete process.env.JIRA_BASE_URL;
  });
});

describe("validadores do wizard", () => {
  it("OpenRouter: 200 valida com uso e teto; 401 recusa", async () => {
    const ok = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: { usage: 1.5, limit: null } }) })) as unknown as typeof fetch;
    const v = await validateOpenRouterKey("sk-x", ok);
    expect(v.ok).toBe(true);
    expect(v.detail).toContain("sem teto");
    const bad = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
    expect((await validateOpenRouterKey("sk-x", bad)).ok).toBe(false);
  });

  it("Jira: /myself devolve o nome da conta; erro vira detalhe legível", async () => {
    const ok = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ displayName: "Gabriel Aquino", emailAddress: "g@x.c" }),
    })) as unknown as typeof fetch;
    const v = await validateJira({ baseUrl: "https://x.atlassian.net", email: "g@x.c", apiToken: "t" }, ok);
    expect(v.ok).toBe(true);
    expect(v.detail).toContain("Gabriel Aquino");
    const bad = vi.fn(async () => ({ ok: false, status: 401, text: async () => "" })) as unknown as typeof fetch;
    expect((await validateJira({ baseUrl: "https://x.atlassian.net", email: "g@x.c", apiToken: "t" }, bad)).ok).toBe(false);
  });
});
