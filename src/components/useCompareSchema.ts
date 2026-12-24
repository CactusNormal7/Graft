import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";
import { useCanvasNavigation } from "../canvas/useCanvasNavigation";
import type { DbConnection } from "../domain/connections";
import { basename } from "../domain/paths";
import { pickSqliteFile } from "../native";
import { useGraftStore } from "../store/useGraftStore";

/** Compare the project's schema with another database, then frame the note
 *  listing the differences. */
export function useCompareSchema() {
  const { screenToFlowPosition } = useReactFlow();
  const { showNodes } = useCanvasNavigation();

  const compareWith = useCallback(
    async (other: DbConnection, otherLabel: string) => {
      const viewportCentre = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
      const noteId = await useGraftStore.getState().compareSchemaWith(other, otherLabel, viewportCentre);
      if (noteId) showNodes([noteId]);
    },
    [showNodes, screenToFlowPosition],
  );

  const compareWithSqliteFile = useCallback(async () => {
    const path = await pickSqliteFile();
    if (path) await compareWith({ engine: "sqlite", path }, basename(path));
  }, [compareWith]);

  return { compareWith, compareWithSqliteFile };
}
