/**
 * The connection to the SQL language server (sql-language-server, in a Web
 * Worker). One server for the whole app: each block's editor is one document
 * (`blockDocumentUri`). The server is started on first use; until it answers,
 * and if it fails, editors keep Graft's built-in completion.
 *
 * The server learns the schema only from Graft (`publishLanguageServerSchema`):
 * it is configured to read a JSON file, which the worker keeps in memory, so
 * it never connects to a database.
 */
import { LSPClient, type Transport } from "@codemirror/lsp-client";
import type { LanguageServerSchema } from "../domain/languageServerSchema";
import { SCHEMA_CONNECTION_NAME, SCHEMA_NOTIFICATION, SCHEMA_PATH } from "./languageServerProtocol";

export type LanguageServerStatus = "stopped" | "starting" | "ready" | "failed";

/** Completion must feel instant; a slower answer is dropped. */
const REQUEST_TIMEOUT_MS = 3000;
const CONFIGURATION_REQUEST = "workspace/configuration";
const DOCUMENT_URI_PREFIX = "graft://block/";

interface JsonRpcMessage {
  id?: number | string;
  method?: string;
  params?: { items?: unknown[] };
}

let status: LanguageServerStatus = "stopped";
let client: LSPClient | null = null;
let worker: Worker | null = null;
let lastSchemaText: string | null = null;
const statusListeners = new Set<() => void>();

function setStatus(next: LanguageServerStatus) {
  status = next;
  for (const listener of statusListeners) listener();
}

export function languageServerStatus(): LanguageServerStatus {
  return status;
}

export function subscribeToLanguageServerStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** The ready client, or null while the server starts or after it failed. */
export function readyLanguageClient(): LSPClient | null {
  return status === "ready" ? client : null;
}

export function blockDocumentUri(blockId: string): string {
  return `${DOCUMENT_URI_PREFIX}${blockId}.sql`;
}

/** The server asks for its settings: always the in-memory schema file. */
function configurationReply(message: JsonRpcMessage): object {
  const items = message.params?.items ?? [];
  const settings = { connections: [{ name: SCHEMA_CONNECTION_NAME, adapter: "json", filename: SCHEMA_PATH }] };
  return { jsonrpc: "2.0", id: message.id, result: items.map(() => settings) };
}

/** The client speaks JSON text, the worker structured messages. Requests for
 *  settings are answered here: the CodeMirror client does not handle them. */
export function workerTransport(target: Worker): Transport {
  const handlers = new Set<(message: string) => void>();
  target.addEventListener("message", ({ data }: MessageEvent<JsonRpcMessage>) => {
    if (data.method === CONFIGURATION_REQUEST && data.id !== undefined) {
      target.postMessage(configurationReply(data));
      return;
    }
    const text = JSON.stringify(data);
    for (const handler of handlers) handler(text);
  });
  return {
    send: (message) => target.postMessage(JSON.parse(message)),
    subscribe: (handler) => handlers.add(handler),
    unsubscribe: (handler) => handlers.delete(handler),
  };
}

function postSchema(target: Worker, text: string) {
  target.postMessage({ jsonrpc: "2.0", method: SCHEMA_NOTIFICATION, params: { path: SCHEMA_PATH, text } });
}

/** Start the server once; later calls do nothing. */
export function startLanguageServer(): void {
  if (status !== "stopped") return;
  setStatus("starting");
  try {
    worker = new Worker(new URL("./sqlLanguageServer.worker.ts", import.meta.url), { type: "module" });
  } catch {
    // Handled by falling back: editors keep the built-in completion.
    setStatus("failed");
    return;
  }
  worker.addEventListener("error", () => setStatus("failed"));
  if (lastSchemaText !== null) postSchema(worker, lastSchemaText);
  client = new LSPClient({
    rootUri: "graft://project",
    timeout: REQUEST_TIMEOUT_MS,
    extensions: [{ clientCapabilities: { workspace: { configuration: true } } }],
  }).connect(workerTransport(worker));
  client.initializing.then(
    () => setStatus("ready"),
    () => setStatus("failed"),
  );
}

/** Give the server the project's schema; kept for a server started later. */
export function publishLanguageServerSchema(schema: LanguageServerSchema): void {
  const text = JSON.stringify(schema);
  if (text === lastSchemaText) return;
  lastSchemaText = text;
  if (worker) postSchema(worker, text);
}
