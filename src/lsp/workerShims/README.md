Stand-ins for the Node modules sql-language-server imports, so the real
server runs in a Web Worker of the webview (no Node runtime shipped with
Graft). `vite/sqlLanguageServerWorker.ts` points the worker's imports here.
