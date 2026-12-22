/**
 * sql-language-server, run in a Web Worker of the webview: the real server,
 * with its Node-only modules replaced (see `workerShims/`). Messages are
 * LSP JSON-RPC objects posted to and from the main thread.
 *
 * Besides LSP, the worker takes one notification of its own: `graft/schema`
 * puts the schema JSON at the path the server was configured to read.
 */
import "./workerShims/installProcessGlobal";
import { BrowserMessageReader, BrowserMessageWriter, createConnection } from "vscode-languageserver/browser";
import { createServerWithConnection } from "sql-language-server/dist/src/createServer";
import { setVirtualFile } from "./workerShims/fs";
import { SCHEMA_NOTIFICATION, type SchemaNotification } from "./languageServerProtocol";

// The server times each completion with console.time: keep the console quiet.
console.time = () => undefined;
console.timeEnd = () => undefined;

const workerScope = self as unknown as ConstructorParameters<typeof BrowserMessageReader>[0];
const connection = createConnection(new BrowserMessageReader(workerScope), new BrowserMessageWriter(workerScope));
connection.onNotification(SCHEMA_NOTIFICATION, ({ path, text }: SchemaNotification) => setVirtualFile(path, text));
createServerWithConnection(connection);
