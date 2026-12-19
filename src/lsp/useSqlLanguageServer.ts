import { useEffect, useSyncExternalStore } from "react";
import type { LSPClient } from "@codemirror/lsp-client";
import { useGraftStore } from "../store/useGraftStore";
import { toLanguageServerSchema } from "../domain/languageServerSchema";
import {
  languageServerStatus,
  publishLanguageServerSchema,
  readyLanguageClient,
  startLanguageServer,
  subscribeToLanguageServerStatus,
  type LanguageServerStatus,
} from "./sqlLanguageClient";

/** Starts the language server with the project and keeps its schema current.
 *  Mounted once, in the project workspace. */
export function useSqlLanguageServer(): void {
  const tables = useGraftStore((s) => s.dbSchema);
  const routines = useGraftStore((s) => s.dbRoutines);

  useEffect(() => startLanguageServer(), []);
  useEffect(() => publishLanguageServerSchema(toLanguageServerSchema(tables, routines)), [tables, routines]);
}

export function useLanguageServerStatus(): LanguageServerStatus {
  return useSyncExternalStore(subscribeToLanguageServerStatus, languageServerStatus);
}

/** The client once the server answers; null before, and if it failed. */
export function useReadyLanguageClient(): LSPClient | null {
  useLanguageServerStatus();
  return readyLanguageClient();
}
