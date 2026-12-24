import { useCallback } from "react";
import { useCanvasNavigation } from "../canvas/useCanvasNavigation";
import type { DbConnection } from "../domain/connections";
import { basename } from "../domain/paths";
import { pickSqliteFile } from "../native";
import { useGraftStore } from "../store/useGraftStore";

/** Compare the project's schema with another database, then frame the note
 *  listing the differences. */
export function useCompareSchema() {
  const { newNodePosition, showNodes } = useCanvasNavigation();

  const compareWith = useCallback(
    async (other: DbConnection, otherLabel: string) => {
      const noteId = await useGraftStore.getState().compareSchemaWith(other, otherLabel, newNodePosition());
      if (noteId) showNodes([noteId]);
    },
    [newNodePosition, showNodes],
  );

  const compareWithSqliteFile = useCallback(async () => {
    const path = await pickSqliteFile();
    if (path) await compareWith({ engine: "sqlite", path }, basename(path));
  }, [compareWith]);

  return { compareWith, compareWithSqliteFile };
}
