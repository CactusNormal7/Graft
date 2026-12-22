/**
 * Lets the language server worker bundle sql-language-server for the
 * browser: Node-only modules go to the stand-ins in `src/lsp/workerShims/`,
 * and the server's database clients, log files, stdio connection and
 * diagnostics (never used by Graft) are left out.
 *
 * Only applied to worker bundles (`worker.plugins`), so the app bundle is
 * untouched.
 */
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

const SHIMS_DIRECTORY = path.resolve(__dirname, "../src/lsp/workerShims");
const shim = (fileName: string) => path.join(SHIMS_DIRECTORY, fileName);

const SHIMMED_MODULES: Record<string, string> = {
  fs: shim("fs.ts"),
  path: shim("path.ts"),
  process: shim("process.ts"),
  events: shim("events.ts"),
  log4js: shim("log4js.ts"),
  "node-ssh-forward": shim("noSshForward.ts"),
  sqlite3: shim("empty.ts"),
  chalk: shim("empty.ts"),
  "js-yaml": shim("empty.ts"),
  sqlint: shim("noSqlint.ts"),
  os: shim("empty.ts"),
};

/** The server's own modules Graft replaces, by the path they are imported with. */
const REPLACED_SERVER_MODULES: [RegExp, string][] = [
  [/\/database_libs\/getDatabaseClient$/, shim("noDatabaseClient.ts")],
  [/^\.\/createConnection$/, shim("noDatabaseClient.ts")],
  [/^\.\/initializeLogging$/, shim("noLogging.ts")],
  [/^\.\/createDiagnostics$/, shim("noDiagnostics.ts")],
];

// One copy of the LSP protocol and JSON-RPC: the one vscode-languageserver 8
// was built with. Two copies break `instanceof` checks and class hierarchies.
const languageServerRequire = createRequire(createRequire(__filename).resolve("vscode-languageserver/package.json"));
const protocolDirectory = path.dirname(languageServerRequire.resolve("vscode-languageserver-protocol/package.json"));
const jsonRpcDirectory = path.dirname(
  createRequire(path.join(protocolDirectory, "package.json")).resolve("vscode-jsonrpc/package.json"),
);
const PINNED_MODULES: Record<string, string> = {
  "vscode-languageserver-protocol": path.join(protocolDirectory, "lib/browser/main.js"),
  "vscode-languageserver-protocol/lib/common/protocol": path.join(protocolDirectory, "lib/common/protocol.js"),
  "vscode-jsonrpc": path.join(jsonRpcDirectory, "lib/browser/main.js"),
};

export function sqlLanguageServerWorker(): Plugin {
  return {
    name: "graft-sql-language-server-worker",
    enforce: "pre",
    resolveId(source, importer) {
      if (source in SHIMMED_MODULES) return SHIMMED_MODULES[source];
      if (source in PINNED_MODULES) return PINNED_MODULES[source];
      if (!importer?.includes("sql-language-server")) return null;
      const replaced = REPLACED_SERVER_MODULES.find(([pattern]) => pattern.test(source));
      return replaced ? replaced[1] : null;
    },
  };
}
