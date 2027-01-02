import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { missingEssentials } from "../src/connections/catalog.js";
import type { Terminal } from "../src/connections/types.js";
import { buildMaestroContext } from "../src/maestro.js";
import { chosenOrg, inScope, pullScope } from "../src/scope.js";

const github = { owner: "minha-org", ownerType: "org", projectNumber: 1 } as const;
const file = { org: "Antiga", eu: "pessoa", revisores: ["ana"], linhaDoTempo: ["antiga/api"], auto: { ligado: true } as never };

describe("uma organização só", () => {
  it("a escolhida no connect vence, e o arquivo de outra não traz nada dela", () => {
    expect(pullScope({ org: "nova" }, file)).toEqual({ org: "nova" });
    expect(pullScope({ org: "antiga" }, file)).toEqual({ ...file, org: "antiga" });
    expect(pullScope({}, file)).toEqual(file);
    expect(pullScope({}, {}).org).toBeUndefined();
  });

  it("o quadro do GitHub em uso já diz a organização; guardado e fora de uso, não", () => {
    expect(chosenOrg({ github, board: { provider: "github" } })).toBe("minha-org");
    expect(chosenOrg({ github, board: { provider: "jira" } })).toBeUndefined();
  });

  it("compara o dono inteiro do repositório", () => {
    expect(inScope("Nova/api", { org: "nova" })).toBe(true);
    expect(inScope("nova-outra/api", { org: "nova" })).toBe(false);
  });

  it("o Maestro sabe qual é", () => {
    expect(buildMaestroContext({ records: [], org: "nova" })).toContain("ORGANIZAÇÃO NO GITHUB: nova");
  });
});

describe("conexão Pull requests", () => {
  afterEach(() => vi.unstubAllEnvs());

  /** Um `gh` de mentira: o login cria o arquivo que faz a conta responder. */
  async function setup(loggedIn: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "harness-gh-"));
    if (loggedIn) writeFileSync(join(dir, "conta"), "");
    writeFileSync(join(dir, "gh"), `#!/bin/sh\n[ -f ${dir}/conta ] || { echo "please run:  gh auth login" >&2; exit 4; }\ncase "$2" in user/orgs) printf 'org-a\\norg-b\\n';; *) echo pessoa;; esac\n`);
    chmodSync(join(dir, "gh"), 0o755);
    vi.stubEnv("PATH", `${dir}:/bin:/usr/bin`);
    vi.stubEnv("XDG_CONFIG_HOME", dir);
    vi.resetModules();
    const { pullsConnection } = await import("../src/connections/pulls.js");
    const terminal = (...answers: string[]): Terminal => ({
      say: () => {}, ask: async () => answers.shift() ?? "", askSecret: async () => "", confirm: async () => true,
      run: async () => (writeFileSync(join(dir, "conta"), ""), 0),
    });
    return { pullsConnection, terminal };
  }

  it("entra na conta, escolhe a organização, troca e esquece", async () => {
    const { pullsConnection, terminal } = await setup(false);
    const before = await pullsConnection.check();
    expect(before.state).toBe("login");
    await pullsConnection.nextStep(before)!.run(terminal("2"));
    expect(await pullsConnection.check()).toMatchObject({ state: "ok", detail: "só de org-b", linked: true });
    await pullsConnection.configure!.run(terminal(""));
    expect((await pullsConnection.check()).detail).toBe("só de org-b");
    await pullsConnection.configure!.run(terminal("pessoa"));
    expect((await pullsConnection.check()).detail).toBe("só de pessoa");
    await pullsConnection.remove!.run(terminal());
    expect((await pullsConnection.check()).state).toBe("setup");
  });

  it("não conta como quadro conectado", async () => {
    const { pullsConnection } = await setup(true);
    expect(missingEssentials([{ connection: pullsConnection, health: { state: "ok", detail: "" } }])).toContain("o quadro");
  });
});
