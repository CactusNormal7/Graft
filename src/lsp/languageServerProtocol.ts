/** What the main thread and the language server worker agree on. */

/** Posts the schema JSON to the worker: `{ path, text }`. */
export const SCHEMA_NOTIFICATION = "graft/schema";
/** Where the server reads the schema (a file of the worker's in-memory fs). */
export const SCHEMA_PATH = "/graft/schema.json";
export const SCHEMA_CONNECTION_NAME = "graft";

export interface SchemaNotification {
  path: string;
  text: string;
}
