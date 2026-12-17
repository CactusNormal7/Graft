import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";
import type { DbConnection } from "../domain/connections";
import { basename } from "../domain/paths";
import { pickSqliteFile } from "../native";
import { useGraftStore } from "../store/useGraftStore";

/** React Flow measures the new note over the next frames. */
const NOTE_SETTLE_MS = 60;
const FIT_OPTIONS = { duration: 300, maxZoom: 1.1, padding: 0.4 };

/** Compare the project's schema with another database, then frame the note
 *  listing the differences. */
export function useCompareSchema() {
  const { fitView, screenToFlowPosition } = useReactFlow();

  const compareWith = useCallback(
    async (other: DbConnection, otherLabel: string) => {
      const viewportCentre = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
      const noteId = await useGraftStore.getState().compareSchemaWith(other, otherLabel, viewportCentre);
      if (!noteId) return;
      window.setTimeout(() => void fitView({ nodes: [{ id: noteId }], ...FIT_OPTIONS }), NOTE_SETTLE_MS);
    },
    [fitView, screenToFlowPosition],
  );

  const compareWithSqliteFile = useCallback(async () => {
    const path = await pickSqliteFile();
    if (path) await compareWith({ engine: "sqlite", path }, basename(path));
  }, [compareWith]);

  return { compareWith, compareWithSqliteFile };
}
