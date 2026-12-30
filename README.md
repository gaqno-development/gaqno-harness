# gaqno-harness

O fluxo do office em CLI: uma abstração sobre Claude Code, Codex e OpenRouter com agentes e skills declarativos. Despacho no formato da operação (resultado, critérios de aceite, evidência, parada), provedor trocável por uma linha, custo registrado por run.

## Uso

```bash
npm install
npm run build

node dist/cli.js agents          # lista os agentes de harness/agents/
node dist/cli.js providers       # disponibilidade de cada provedor
node dist/cli.js run dev "corrigir o teste X"            # execução direta
node dist/cli.js dispatch dev "corrigir o teste X"       # com o brief do office
node dist/cli.js dispatch dev "corrigir o teste X" --dry-run   # só o prompt montado
node dist/cli.js status          # últimos runs (custo, duração, saída)
```

## Declarativo

Agente = `harness/agents/<nome>.md`:

```md
---
name: dev
provider: claude-code
model: opus
skills: ponytail
---
Prompt do papel aqui.
```

Skill = `harness/skills/<nome>/SKILL.md`, anexada ao prompt de quem a declara.
Trocar de provedor é trocar o `provider:` do agente (ou `--provider` na chamada). Modelo idem.

Provedores: `claude-code` (CLI `claude -p`, custo via saída JSON), `codex` (CLI `codex exec`), `openrouter` (API, exige `OPENROUTER_API_KEY`), `fake` (teste, custo zero).

Estado: um JSON por run em `.harness/runs/`. Sem banco, sem daemon.
