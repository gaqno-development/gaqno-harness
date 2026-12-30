# AGENT HARNESS v2 — blueprint (Gabriel, 2026-12-30)

```
[Goal / Ticket]
       │
       ▼
┌─────────────────────────────────────────────────────────────┐
│                    AGENT HARNESS v2                         │
│  1. Context Loader ──► [BoardProvider] (Jira / GH / Linear) │
│  2. Planner (DAG)  ──► [Tasks + Acceptance Criteria]        │
│  3. Sandbox Runner ──► [Read / Patch / Test / Lint]         │
│      pass? / fail ──► Retry / Re-plan (max N) ──► Escalate  │
│  4. Approval Gate  ──► [Diff + Logs + Cost] (HITL)          │
│  5. Committer      ──► [PR / Move Card / Update Status]     │
│  [Trace Store: SQLite/JSONL] ◄── eventos de cada etapa      │
└─────────────────────────────────────────────────────────────┘
```

## Componentes

- **Control Plane (Loop)**: gerencia estados (queued → planning → running → waiting_approval → done | failed), orçamento de tokens e max_retries.
- **Tool Router**: ferramentas tipadas com permissions por escopo (read:repo, write:branch, write:board).
- **Evaluator / Verifier**: roda testes, typecheck e lint antes de considerar o passo concluído; nunca confia só no texto do modelo.
- **Memory / State**: snapshot do estado a cada transição para permitir resume, replay e rollback.

## Contrato mínimo (TypeScript)

```ts
export type HarnessState =
  | "queued" | "planning" | "running" | "verifying"
  | "waiting_approval" | "done" | "failed";

export interface HarnessStep {
  id: string;
  tool: string;
  input: unknown;
  status: "pending" | "ok" | "error";
  output?: unknown;
  durationMs?: number;
}

export interface HarnessRun {
  runId: string;
  itemKey: string;
  state: HarnessState;
  attempt: number;
  maxAttempts: number;
  budgetTokens: number;
  usedTokens: number;
  steps: HarnessStep[];
  diff?: string;
}
```

## Políticas

- **Idempotência**: toda mutação externa (mover card, comentar PR) usa idempotencyKey (runId:stepId).
- **Approval Gate**: ações destrutivas ou externas param em waiting_approval com preview no TUI ([a] aprovar [e] editar [r] rejeitar).
- **Circuit Breaker**: aborta automaticamente ao estourar maxAttempts, budgetTokens ou timeoutMs.
- **Observabilidade**: cada transição grava um evento estruturado para exibir no painel em tempo real (spinner, log stream e árvore de passos).

## Abstração multi-provedor (BoardProvider)

```
BoardProvider (interface)
 ├── listBoards() · listItems(boardId, filter) · moveItem(itemId, status)
 ├── watch(boardId, onEvent) · authStatus()
 ├── JiraProvider (REST v3 / JQL)
 ├── GitHubProvider (GraphQL Projects v2)
 └── LinearProvider (GraphQL)
```

Modelo canônico do item: `id`, `provider`, `key`, `title`, `status` (backlog | todo | doing | review | done), `assignee`, `priority`, `url`, `updatedAt`.
Credenciais: `~/.config/<app>/config` + variáveis de ambiente. Cache local para offline/diff rápido.

## UX/TUI (referência)

Kanban por colunas com detalhe em drawer, command palette (`:`), filtro (`/`), spinners braille só em item ativo, optimistic move com reconciliação, animações desligadas em NO_COLOR/CI/TERM=dumb, throttle de render.

## Adoção no gaqno-harness (ordem)

- **V1** Contrato + Trace Store JSONL + Control Plane (estados, breakers, snapshot/resume).
- **V2** Pipeline `work`: Context Loader (tracker) → Planner → Runner → Verifier → Approval Gate → Committer idempotente.
- **V3** BoardProvider: generalizar o Tracker atual (Jira) e somar GitHub Projects.
- **V4** TUI kanban do blueprint sobre o board atual.
