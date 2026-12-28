/**
 * Editing a result's rows: the changes wait beside the result, then become
 * one SQL block to review. Nothing here touches the database; running the
 * review block does (see `executionSlice`).
 */
import { revealWhenDone } from "../../canvas/canvasView";
import { NO_ROW_EDITS, countRowEdits, type RowEdits, type RowKey } from "../../domain/rowEdits";
import { NO_CHANGES_SQL, rowEditsSql } from "../../domain/rowEditsSql";
import type { Cell } from "../../domain/resultShape";
import type { QueryResult } from "../../types";
import {
  BLOCK_SIZE,
  absolutePosition,
  findClearSpot,
  isSqlNode,
  nodeSize,
  patchNodeData,
  type SqlNode,
} from "../canvasModel";
import type { SliceCreator } from "../graftState";
import { pagesWithActiveCommitted, withChangedNodes } from "../projectSnapshot";
import {
  allNodes,
  confirmLosingRowEdits,
  findResultHolder,
  isFollowing,
  reviewBlockContents,
  rowTargetOf,
  shownResultSetIndex,
  type ResultHolder,
} from "../pendingRowEdits";

/** The cell whose field is open, in the result shown by `holderId`. */
export interface CellBeingEdited {
  holderId: string;
  rowKey: RowKey;
  columnIndex: number;
}

export interface RowEditsSlice {
  cellBeingEdited: CellBeingEdited | null;
  openCell: (cell: CellBeingEdited) => void;
  /** Close the field open in this result, if any. */
  closeCell: (holderId: string) => void;
  /** Change the pending edits of the result a node shows (`rows`: its rows).
   *  A block reviewing them follows. Returns them changed; null when the node
   *  shows no result. */
  editRows: (holderId: string, change: (edits: RowEdits, rows: Cell[][]) => RowEdits) => RowEdits | null;
  /** Forget every pending edit of the result shown, after asking. */
  discardRowEdits: (holderId: string) => Promise<void>;
  /** The pending edits as one transaction in a script block beside the result
   *  (not run); the same block is shown again while it follows them. Returns
   *  its id, or null when the rows can't be written back. */
  reviewRowEdits: (holderId: string) => string | null;
}

/** Space between a result and the block opened to review its changes. */
const REVIEW_BLOCK_GAP = 60;

export const createRowEditsSlice: SliceCreator<RowEditsSlice> = (set, get) => {
  const shownResult = (holderId: string): { holder: ResultHolder; result: QueryResult; edits: RowEdits } | null => {
    const holder = findResultHolder(get().nodes, holderId);
    const result = holder?.data.result;
    if (!holder || !result) return null;
    return { holder, result, edits: holder.data.rowEdits?.[shownResultSetIndex(result)] ?? NO_ROW_EDITS };
  };

  const keepEdits = (holderId: string, result: QueryResult, edits: RowEdits) => {
    const current = findResultHolder(get().nodes, holderId)?.data.rowEdits;
    const rowEdits = { ...current, [shownResultSetIndex(result)]: edits };
    set({ nodes: patchNodeData(get().nodes, holderId, { rowEdits }) });
  };

  /** The block written for these edits; it may have moved to another page. */
  const reviewBlockOf = (edits: RowEdits): SqlNode | undefined =>
    allNodes(get())
      .filter(isSqlNode)
      .find((block) => block.id === edits.review?.blockId);

  const writeReviewBlock = (blockId: string, sql: string) =>
    set(withChangedNodes(get(), (nodes) => patchNodeData(nodes, blockId, reviewBlockContents(sql))));

  const showBlock = (blockId: string) => {
    const page = pagesWithActiveCommitted(get()).find(({ nodes }) => nodes.some((node) => node.id === blockId));
    if (page) get().switchPage(page.id);
    get().selectOnlyBlock(blockId);
    revealWhenDone([blockId]);
  };

  const sqlOf = (result: QueryResult, edits: RowEdits): string | null => {
    if (countRowEdits(edits).total === 0) return NO_CHANGES_SQL;
    const target = rowTargetOf(get(), result);
    return target.ok ? rowEditsSql(target.target, result.columns, result.rows, edits) : null;
  };

  /** Rewrite the review block for `edits`. A block deleted, applied, or whose
   *  SQL was edited by hand, is let go: the user's own SQL, like what was
   *  applied, is never overwritten. */
  const withFollowingReview = (result: QueryResult, edits: RowEdits): RowEdits => {
    if (!edits.review) return edits;
    const block = reviewBlockOf(edits);
    const sql = sqlOf(result, edits);
    if (!block || !isFollowing(block, edits.review) || sql === null) {
      if (block) {
        get().notify(
          "info",
          `"${block.data.title}" no longer follows the table.`,
          "Its SQL was applied or changed since. Review the changes again to get an up-to-date block.",
        );
      }
      return { ...edits, review: undefined };
    }
    writeReviewBlock(block.id, sql);
    return { ...edits, review: { blockId: block.id, sql } };
  };

  return {
    cellBeingEdited: null,

    openCell: (cell) => set({ cellBeingEdited: cell }),

    closeCell: (holderId) => {
      if (get().cellBeingEdited?.holderId === holderId) set({ cellBeingEdited: null });
    },

    editRows: (holderId, change) => {
      const shown = shownResult(holderId);
      if (!shown) return null;
      const changed = withFollowingReview(shown.result, change(shown.edits, shown.result.rows));
      keepEdits(holderId, shown.result, changed);
      return changed;
    },

    discardRowEdits: async (holderId) => {
      const shown = shownResult(holderId);
      if (!shown) return;
      const { total } = countRowEdits(shown.edits);
      const isConfirmed = await confirmLosingRowEdits(total, "The table goes back to the rows it read.", "Discard all");
      if (isConfirmed) get().editRows(holderId, (edits) => ({ ...NO_ROW_EDITS, review: edits.review }));
    },

    reviewRowEdits: (holderId) => {
      const shown = shownResult(holderId);
      if (!shown) return null;
      const { holder, result, edits } = shown;
      const followingBlock = reviewBlockOf(edits);
      if (followingBlock) {
        showBlock(followingBlock.id);
        return followingBlock.id;
      }
      const target = rowTargetOf(get(), result);
      if (!target.ok) {
        get().notify("info", "These changes can't be written as SQL.", target.reason);
        return null;
      }
      const sql = rowEditsSql(target.target, result.columns, result.rows, edits);
      const position = absolutePosition(holder, get().nodes);
      const besideResult = { x: position.x + nodeSize(holder).width + REVIEW_BLOCK_GAP, y: position.y };
      const blockId = get().openSqlBlock(
        {
          title: `Changes to ${target.target.table}`,
          blockType: "script",
          sql,
          databaseId: result.source?.databaseId,
        },
        findClearSpot(besideResult, BLOCK_SIZE, get().nodes),
      );
      writeReviewBlock(blockId, sql);
      keepEdits(holderId, result, { ...edits, review: { blockId, sql } });
      // The SQL is read next to the rows it changes.
      revealWhenDone([holderId]);
      return blockId;
    },
  };
};
