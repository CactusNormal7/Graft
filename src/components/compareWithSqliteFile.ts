import { basename } from "../domain/paths";
import { pickSqliteFile } from "../native";
import { useGraftStore } from "../store/useGraftStore";

/** Compare the project's schema with a SQLite file the user picks. */
export async function compareWithSqliteFile() {
  const path = await pickSqliteFile();
  if (path) await useGraftStore.getState().compareSchemaWith({ engine: "sqlite", path }, basename(path));
}
