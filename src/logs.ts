import type { McpClient } from "./mcp.js";
import { resultText } from "./mcp.js";

/** Os logs do Grafana (Loki), lidos pelo servidor MCP: a mesma consulta serve à tela, ao comando e aos agentes. */
export interface LogFilter {
  labels: Record<string, string>;
  level?: string;
  text?: string;
  since: string;
}

export interface LogLine {
  at: number;
  level: string;
  message: string;
  labels: Record<string, string>;
  raw: string;
}

export interface LogsPage {
  lines: LogLine[];
  at: number;
  error?: string;
  /** A consulta que produziu a página, para abrir igual no Grafana. */
  query: string;
}

/** `logs.json` no diretório do harness. */
export interface LogsConfig {
  servidor: string;
  /** Labels que viram filtro, na ordem da tela. */
  filtros: string[];
  /** Valor inicial de cada filtro. */
  inicial: Record<string, string>;
  /** Restringe os valores oferecidos (ex.: só dois namespaces). */
  opcoes: Record<string, string[]>;
}
export const DEFAULT_LOGS: LogsConfig = { servidor: "grafana", filtros: ["namespace", "app"], inicial: {}, opcoes: {} };

export const LEVELS = ["error", "warn", "info", "debug"];
export const PERIODS = ["15m", "1h", "6h", "24h"];
const LEVEL_MATCH: Record<string, string> = { error: "error|critical|fatal", warn: "warn|warning", info: "info", debug: "debug|trace" };
const PAGE = 100;

export function buildLogQL(filter: LogFilter, fallbackLabel = "namespace"): string {
  const labels = Object.entries(filter.labels).filter(([, v]) => v);
  const selector = labels.length ? labels.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ") : `${fallbackLabel}=~".+"`;
  const level = filter.level ? ` | detected_level=~"${LEVEL_MATCH[filter.level] ?? filter.level.replace(/\W/g, "")}"` : "";
  const text = filter.text ? ` |~ ${JSON.stringify(`(?i)${filter.text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`)}` : "";
  return `{${selector}}${text}${level}`;
}

interface LokiEntry {
  timestamp: string;
  line?: string;
  labels?: Record<string, string>;
  structuredMetadata?: Record<string, string>;
}

/** Uma linha do Loki na forma da tela: a mensagem do JSON na frente, os campos depois. */
export function parseEntry(e: LokiEntry): LogLine {
  const raw = e.line ?? "";
  let message = raw;
  let level = e.structuredMetadata?.detected_level;
  try {
    const { time: _t, ts: _s, timestamp: _p, level: lv, msg, message: m, ...rest } = JSON.parse(raw) as Record<string, unknown>;
    level ??= typeof lv === "string" ? lv.toLowerCase() : undefined;
    const head = msg ?? m;
    if (head !== undefined) message = [String(head), ...Object.entries(rest).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)].join(" ");
  } catch {
    // linha de texto comum
  }
  return { at: Number(BigInt(e.timestamp) / 1_000_000n), level: level ?? "", message, labels: e.labels ?? {}, raw };
}

async function callJson<T>(client: McpClient, tool: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.call(tool, args);
  const text = resultText(result);
  if (result.isError) throw new Error(text.split("\n")[0].slice(0, 300) || "o Grafana recusou a consulta");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error("o Grafana respondeu num formato inesperado");
  }
}

/** Leitura dos logs com a fonte descoberta uma vez e as opções de filtro guardadas por cinco minutos. */
export class LogReader {
  private source?: Promise<string>;
  private readonly cache = new Map<string, { at: number; values: string[] }>();

  constructor(private readonly client: () => Promise<McpClient>, readonly config: LogsConfig = DEFAULT_LOGS) {}

  private datasource(): Promise<string> {
    this.source ??= (async () => {
      const { datasources } = await callJson<{ datasources?: { uid: string; type: string }[] }>(await this.client(), "list_datasources", { type: "loki" });
      const uid = datasources?.find((d) => d.type === "loki")?.uid;
      if (!uid) throw new Error("este Grafana não tem uma fonte Loki");
      return uid;
    })();
    this.source.catch(() => (this.source = undefined));
    return this.source;
  }

  async read(filter: LogFilter, limit = PAGE): Promise<LogsPage> {
    const query = buildLogQL(filter, this.config.filtros[0]);
    try {
      const datasourceUid = await this.datasource();
      const { data } = await callJson<{ data?: LokiEntry[] | null }>(await this.client(), "query_loki_logs", { datasourceUid, logql: query, limit, startRfc3339: `now-${filter.since}`, endRfc3339: "now" });
      return { lines: (data ?? []).map(parseEntry).sort((a, b) => b.at - a.at), at: Date.now(), query };
    } catch (err) {
      return { lines: [], at: Date.now(), query, error: (err as Error).message };
    }
  }

  /** Os valores de um filtro, já restritos pelos filtros que vêm antes dele. */
  async options(label: string, filter: LogFilter): Promise<string[]> {
    if (this.config.opcoes[label]) return this.config.opcoes[label];
    const before = this.config.filtros.slice(0, this.config.filtros.indexOf(label)).filter((l) => filter.labels[l]);
    const matcher = before.length ? `{${before.map((l) => `${l}=${JSON.stringify(filter.labels[l])}`).join(", ")}}` : undefined;
    const key = `${label}|${matcher ?? ""}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 300_000) return hit.values;
    const values = await callJson<string[]>(await this.client(), "list_loki_label_values", { datasourceUid: await this.datasource(), labelName: label, ...(matcher ? { matcher } : {}) });
    this.cache.set(key, { at: Date.now(), values });
    return values;
  }
}

export const formatLogLine = (l: LogLine, labels: string[]): string =>
  `${new Date(l.at).toLocaleString("pt-BR", { hour12: false })} ${(l.level || "-").toUpperCase().padEnd(5)} ${labels.map((k) => l.labels[k]).filter(Boolean).join("/")} ${l.message}`;
