import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configDir, listOrgs, orgRoles, takeOrgFlag } from "../src/org.js";
import { visibleWidth } from "../src/theme.js";
import { header } from "../src/tui/header.js";

const ROOT = join(import.meta.dirname, "..");
const home = () => mkdtempSync(join(tmpdir(), "harness-org-"));

describe("várias organizações na mesma máquina", () => {
  it("cada uma tem a sua pasta, e sem escolha vale a de sempre", () => {
    expect(configDir({ XDG_CONFIG_HOME: "/c" })).toBe("/c/gaqno-harness");
    expect(configDir({ XDG_CONFIG_HOME: "/c", HARNESS_ORG: "acme" })).toBe("/c/gaqno-harness/orgs/acme");
  });

  it("lê --org em qualquer posição e recusa nome que sairia da pasta", () => {
    expect(takeOrgFlag(["run", "--org", "acme", "dev"])).toEqual({ org: "acme", args: ["run", "dev"] });
    expect(takeOrgFlag(["run"])).toEqual({ args: ["run"] });
    for (const name of ["../outra", "a/b", "..", "", undefined]) expect(() => takeOrgFlag(["--org", name as string])).toThrow("inválido");
    expect(() => configDir({ HARNESS_ORG: "../outra" })).toThrow("inválido");
  });

  it("os papéis do pacote chegam à organização sem apagar o que ela editou", () => {
    const [packaged, dir] = [home(), home()];
    mkdirSync(join(packaged, "agents"));
    writeFileSync(join(packaged, "agents", "dev.md"), "pacote");
    const roles = orgRoles(packaged, dir);
    writeFileSync(join(roles, "agents", "dev.md"), "editado");
    writeFileSync(join(packaged, "agents", "novo.md"), "novo");
    orgRoles(packaged, dir);
    expect(readFileSync(join(roles, "agents", "dev.md"), "utf8")).toBe("editado");
    expect(readFileSync(join(roles, "agents", "novo.md"), "utf8")).toBe("novo");
  });

  it("o comando lista as duas sem misturar, e ignora papéis e histórico de fora", async () => {
    const base = home();
    const save = (name: string, config: object) => {
      const dir = join(base, "gaqno-harness", "orgs", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "config.json"), JSON.stringify(config));
    };
    save("acme", { jira: { baseUrl: "https://acme", email: "e", apiToken: "segredo-da-acme", project: "ABC" }, org: "acme-gh" });
    save("beta", { jira: { baseUrl: "https://beta", email: "e", apiToken: "segredo-da-beta", project: "XYZ" } });
    expect((await listOrgs({ XDG_CONFIG_HOME: base })).map((o) => o.name)).toEqual(["acme", "beta"]);
    const foreign = home();
    const out = execFileSync(join(ROOT, "node_modules", ".bin", "tsx"), [join(ROOT, "src", "cli.ts"), "orgs", "--org", "acme"], {
      cwd: foreign, encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: base, HARNESS_DIR: foreign, HARNESS_RUNS_DIR: join(foreign, "runs") },
    });
    expect(out).toContain("● acme · Jira ABC · PRs de acme-gh");
    expect(out).toContain("○ beta · Jira XYZ · sem organização de PRs");
    expect(out).not.toContain("segredo");
    expect(existsSync(join(base, "gaqno-harness", "orgs", "acme", "harness", "agents", "dev.md"))).toBe(true);
    expect(existsSync(join(foreign, "runs"))).toBe(false);
  }, 30_000);
});

describe("o nome da organização na tela", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("aparece com o logo grande e na tela pequena, sem passar da largura", () => {
    for (const [width, height] of [[130, 40], [100, 24], [80, 24]]) {
      const draw = () => header("board", { records: [] }, width, height, 0);
      expect(draw().join("\n")).not.toContain("acme");
      vi.stubEnv("HARNESS_ORG", "acme");
      expect(draw().join("\n")).toContain("acme");
      for (const line of draw()) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      vi.unstubAllEnvs();
    }
  });

  it("o topo diz a organização e o quadro vinculados, e o que falta vincular", () => {
    for (const [width, height] of [[130, 40], [100, 24], [80, 24]]) {
      const draw = (linked: { org?: string; board?: string }) => header("agentes", { records: [], linked }, width, height, 0);
      expect(draw({ org: "acme", board: "Jira acme PROJX" }).join("\n")).toContain("organização acme · Jira acme PROJX");
      expect(draw({}).join("\n")).toContain("sem organização: /connect · sem quadro: /connect");
      for (const line of draw({ org: "a".repeat(200) })) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      expect(draw({}).length).toBe(header("agentes", { records: [] }, width, height, 0).length);
    }
  });
});
