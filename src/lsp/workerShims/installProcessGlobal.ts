/** Some server code reads the global `process` (sqlint calls `process.cwd()`
 *  on every change): give the worker the stand-in. Imported first. */
import process from "./process";

(globalThis as { process?: unknown }).process ??= process;
