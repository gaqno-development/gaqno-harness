/**
 * O dashboard interativo: board de épicos (do tracker + runs locais),
 * detalhe do épico com os agentes trabalhando em tempo real, e a
 * camada de conversa com o Maestro por cima de tudo (tecla i).
 * Atalhos: ↑/↓ ou j/k navegam · Enter/→ abre o épico · ←/Esc volta ·
 * i fala com o Maestro · g fila de atenção · r atualiza · p pausa · ? ajuda · q sai.
 * No épico: 1/2/3 trocam de aba (Árvore, Approval/Diff, Log/Trace); na
 * [2], a aprova e r rejeita (só ali; no resto da TUI, r atualiza).
 * A TUI abre na view de sessão: a transcrição do main (Maestro) ou de um
 * agente em cima, input e lista de agentes embaixo. Tab alterna com o board.
 * O loop redesenha a cada 1s a partir dos records em disco e do
 * tracker: run que nasce "running" aparece com spinner e relógio.
 */
export * from "./tui/scroll.js";
export * from "./tui/input.js";
export * from "./tui/state.js";
export * from "./tui/attention.js";
export * from "./tui/format.js";
export * from "./tui/panels.js";
export * from "./tui/board-view.js";
export * from "./tui/detail-state.js";
export * from "./tui/detail-view.js";
export * from "./tui/permission-view.js";
export * from "./tui/live-ui.js";
export * from "./tui/complete.js";
export * from "./tui/session-model.js";
export * from "./tui/session-keys.js";
export * from "./tui/session-view.js";
export * from "./tui/render.js";
export * from "./tui/loop.js";
