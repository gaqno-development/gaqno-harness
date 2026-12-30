# gaqno-harness

O fluxo do office em CLI: uma abstração sobre Claude Code, Codex e OpenRouter com agentes e skills declarativos. Despacho no formato da operação (resultado, critérios de aceite, evidência, parada), provedor trocável por uma linha, custo registrado por run.

## Rodar de qualquer máquina (npx)

```bash
npx github:gaqno-development/gaqno-harness agents
npx github:gaqno-development/gaqno-harness board
npx github:gaqno-development/gaqno-harness dispatch dev "sua tarefa" --epic GAQ-123
```

Sem projeto local, os agentes e skills de exemplo que vêm no pacote respondem. Com um `harness/` no diretório atual (ou `HARNESS_DIR` apontado), ele usa os seus declarativos.

## Uso (clone)

```bash
npm install
npm run build

node dist/cli.js agents          # lista os agentes de harness/agents/
node dist/cli.js providers       # disponibilidade de cada provedor
node dist/cli.js run dev "corrigir o teste X"            # execução direta
node dist/cli.js dispatch dev "corrigir o teste X"       # com o brief do office
node dist/cli.js dispatch dev "corrigir o teste X" --dry-run   # só o prompt montado
node dist/cli.js status          # últimos runs (custo, duração, saída)
node dist/cli.js board           # a segunda visão: TUI de épicos, subagentes, commits
node dist/cli.js board --watch   # idem, redesenho simples a cada 3s (sem interação)
```

Na TUI: **↑/↓** ou **j/k** navegam entre épicos · **Enter** expande/recolhe os runs do épico · **r** atualiza na hora · **p** pausa a atualização · **?** mostra a ajuda · **q** sai. Cada épico tem barra de progresso (runs ok × total) e custo acumulado; runs em execução aparecem com spinner e tempo decorrido, porque o record nasce `running` e é regravado `done` quando o provedor volta.
node dist/cli.js dispatch dev "tarefa" --epic GAQ-123   # run ligado a um épico
node dist/cli.js tracker         # status da integração com o Jira
node dist/cli.js tracker epic GAQ-123   # épico e issues filhas, ao vivo no Jira
```

## Jira (REST)

Configuração só por ambiente, nada é gravado em arquivo:

```bash
export JIRA_BASE_URL=https://suaempresa.atlassian.net
export JIRA_EMAIL=voce@empresa.com
export JIRA_API_TOKEN=<token de id.atlassian.com > API tokens>
```

A integração vive atrás da interface `Tracker` (épico ↔ issue, transição de status, comentário de entrega). O adaptador Atlassian MCP entra depois atrás da mesma interface.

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
