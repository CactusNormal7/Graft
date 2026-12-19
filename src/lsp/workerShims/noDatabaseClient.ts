/** Replaces the server's database clients (pg, mysql2, sqlite3, BigQuery):
 *  Graft always passes the schema as JSON, so connecting is never right. */
export default function getDatabaseClient(): never {
  throw new Error("Graft passes the schema to the language server as JSON");
}
