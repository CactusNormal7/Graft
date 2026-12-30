/**
 * The whole application state, assembled from one slice per concern. Each
 * slice lives in `./slices/` and only reaches into the others through `get()`.
 */
import type { StateCreator } from "zustand";
import type { AccessSlice } from "./slices/accessSlice";
import type { AutoRefreshSlice } from "./slices/autoRefreshSlice";
import type { BlocksSlice } from "./slices/blocksSlice";
import type { ClaudeAccessSlice } from "./slices/claudeAccessSlice";
import type { DataTransferSlice } from "./slices/dataTransferSlice";
import type { DatabasesSlice } from "./slices/databasesSlice";
import type { ExecutionSlice } from "./slices/executionSlice";
import type { HistorySlice } from "./slices/historySlice";
import type { LinksSlice } from "./slices/linksSlice";
import type { PagesSlice } from "./slices/pagesSlice";
import type { ProjectSlice } from "./slices/projectSlice";
import type { RowEditsSlice } from "./slices/rowEditsSlice";
import type { SnippetsSlice } from "./slices/snippetsSlice";
import type { UiSlice } from "./slices/uiSlice";

export type GraftState = ProjectSlice &
  DatabasesSlice &
  PagesSlice &
  BlocksSlice &
  LinksSlice &
  ExecutionSlice &
  SnippetsSlice &
  DataTransferSlice &
  UiSlice &
  HistorySlice &
  AutoRefreshSlice &
  RowEditsSlice &
  ClaudeAccessSlice &
  AccessSlice;

export type SliceCreator<Slice> = StateCreator<GraftState, [], [], Slice>;
