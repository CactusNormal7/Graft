import { useCallback, useEffect, useMemo, useRef } from "react";
import CodeMirror from "@uiw/react-codemirror";
import {
  sql,
  MySQL,
  PostgreSQL,
  SQLite,
  keywordCompletionSource,
  schemaCompletionSource,
  type SQLNamespace,
} from "@codemirror/lang-sql";
import { EditorView, keymap, tooltips } from "@codemirror/view";
import { Prec } from "@codemirror/state";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
} from "@codemirror/autocomplete";
import {
  bracketMatching,
  indentOnInput,
  foldKeymap,
} from "@codemirror/language";
import type { DbEngine } from "../domain/connections";
import type { SqlErrorRange } from "../domain/sqlErrorLocation";
import type { EnumInfo, TableInfo, TextRange } from "../types";
import { registerEditor, unregisterEditor } from "./editorRegistry";
import { showSqlError, sqlErrorHighlight } from "./sqlErrorHighlight";
import { knownTablesFacet, unknownNameHighlight } from "./unknownNameHighlight";
import { schemaTablesFacet, tableHoverTooltip } from "./tableHoverTooltip";
import { enumLabelCompletionSource, enumTypesFacet } from "./enumLabelCompletion";
import { wordAt } from "../domain/tableHover";
import { serverCompletionSource } from "@codemirror/lsp-client";
import { blockDocumentUri } from "../lsp/sqlLanguageClient";
import { useReadyLanguageClient } from "../lsp/useSqlLanguageServer";

const CODEMIRROR_DIALECT = { sqlite: SQLite, postgres: PostgreSQL, mysql: MySQL } as const;

/** One object for good: `@uiw/react-codemirror` compares this prop by identity,
 *  and a new one makes it reconfigure the whole editor. */
const BASIC_SETUP = {
  lineNumbers: true,
  foldGutter: false,
  highlightActiveLine: true,
  highlightActiveLineGutter: true,
  highlightSelectionMatches: true,
  indentOnInput: false,
  // We provide our own autocompletion config below.
  autocompletion: false,
  bracketMatching: false,
  closeBrackets: false,
};

interface SqlEditorProps {
  blockId: string;
  value: string;
  /** table/view → columns, for autocompletion. */
  schema: Record<string, string[]>;
  /** Engine of the project database: drives keywords and highlighting. */
  engine: DbEngine;
  /** The database's tables, shown when hovering their name. */
  schemaTables: TableInfo[];
  /** PostgreSQL enum types: their labels complete `column = '…`. */
  enumTypes: EnumInfo[];
  /** Table names the page knows; others are underlined as unknown. */
  knownTables: ReadonlySet<string>;
  /** Where the last run failed, underlined until the next edit. */
  errorRange?: SqlErrorRange | null;
  onChange: (value: string) => void;
  /** Mod+Enter: run the block, or only the selected text when there is one. */
  onRun: (selection?: TextRange) => void;
  /** Shift+Mod+Enter: run this block and every block linked after it. */
  onRunChain: () => void;
  /** Shift+Alt+F: reformat the SQL. */
  onFormat: () => void;
  onFocus?: () => void;
  /** Escape: the caret leaves the editor, so the canvas keys apply again. */
  onLeave?: () => void;
  /** Mod+click on a name: the jump to where that table is defined, or null
   *  when there is nowhere to go. */
  tableJump?: TableJump;
}

type TableJump = (name: string) => (() => void) | null;

/** The jump a Mod+click on a table name asks for, or null when it asks for none. */
function jumpAt(event: MouseEvent, view: EditorView, tableJump: TableJump | undefined): (() => void) | null {
  if (!(event.metaKey || event.ctrlKey) || !tableJump) return null;
  // The canvas may have zoomed since the editor last measured itself, which it
  // does not notice: without this, `posAtCoords` answers for the former scale.
  view.requestMeasure();
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (position === null) return null;
  const line = view.state.doc.lineAt(position);
  const word = wordAt(line.text, position - line.from);
  return word && tableJump(word.text);
}

/**
 * SQL editor for a block: CodeMirror 6 with the project engine's dialect,
 * schema-aware autocompletion (tables/columns + keywords), line numbers,
 * bracket matching, Cmd/Ctrl+Enter to run the block, Shift+Cmd/Ctrl+Enter
 * to run its chain and Shift+Alt+F to format it.
 */
export function SqlEditor({
  blockId,
  value,
  schema,
  engine,
  schemaTables,
  enumTypes,
  knownTables,
  errorRange = null,
  onChange,
  onRun,
  onRunChain,
  onFormat,
  onFocus,
  onLeave,
  tableJump,
}: SqlEditorProps) {
  // Keep callbacks current without rebuilding the editor extensions: that
  // injects a new style sheet per editor, enough to freeze a page of blocks.
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const runRef = useRef(onRun);
  runRef.current = onRun;
  const runChainRef = useRef(onRunChain);
  runChainRef.current = onRunChain;
  const formatRef = useRef(onFormat);
  formatRef.current = onFormat;
  const focusRef = useRef(onFocus);
  focusRef.current = onFocus;
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;
  const tableJumpRef = useRef(tableJump);
  tableJumpRef.current = tableJump;

  const handleChange = useCallback((sql: string) => changeRef.current(sql), []);

  // The EditorView is created asynchronously by @uiw/react-codemirror (after a
  // re-render), so it can't be read from a ref in a mount effect — register it
  // from `onCreateEditor` instead.
  const viewRef = useRef<EditorView | null>(null);
  const errorRangeRef = useRef(errorRange);
  errorRangeRef.current = errorRange;
  const handleCreateEditor = useCallback(
    (view: EditorView) => {
      viewRef.current = view;
      registerEditor(blockId, view);
      if (errorRangeRef.current) showSqlError(view, errorRangeRef.current);
    },
    [blockId],
  );

  useEffect(() => {
    if (viewRef.current) showSqlError(viewRef.current, errorRange);
  }, [errorRange]);

  const languageClient = useReadyLanguageClient();

  const extensions = useMemo(() => {
    const dialect = CODEMIRROR_DIALECT[engine];
    // With the language server, it completes tables, columns (by alias too),
    // functions and keywords; without it (starting, or failed), the built-in
    // schema and keyword sources do.
    const sqlCompletionSources = languageClient
      ? [serverCompletionSource]
      : [
          schemaCompletionSource({ dialect, schema: schema as SQLNamespace, upperCaseKeywords: true }),
          keywordCompletionSource(dialect, true),
        ];
    return [
      ...(languageClient ? [languageClient.plugin(blockDocumentUri(blockId), "sql")] : []),
      sql({
        dialect,
        schema: schema as SQLNamespace,
        upperCaseKeywords: true,
      }),
      // Explicit autocomplete config: open on typing (activateOnTyping),
      // and combine keyword + schema sources so tables/columns fire even
      // inside partially-typed identifiers.
      autocompletion({
        activateOnTyping: true,
        override: [...sqlCompletionSources, enumLabelCompletionSource],
      }),
      sqlErrorHighlight,
      knownTablesFacet.of(knownTables),
      unknownNameHighlight,
      schemaTablesFacet.of(schemaTables),
      enumTypesFacet.of(enumTypes),
      tableHoverTooltip,
      // Blocks clip their content: tooltips and completions live in <body>.
      tooltips({ parent: document.body }),
      closeBrackets(),
      bracketMatching(),
      indentOnInput(),
      // High precedence so Mod-Enter wins over the default editor bindings.
      Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: (view) => {
              const { from, to, empty } = view.state.selection.main;
              runRef.current(empty ? undefined : { from, to });
              return true;
            },
          },
          {
            key: "Shift-Mod-Enter",
            run: () => {
              runChainRef.current();
              return true;
            },
          },
          {
            key: "Shift-Alt-f",
            run: () => {
              formatRef.current();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...foldKeymap,
        ]),
      ),
      // Default precedence: an open completion list keeps Escape to close itself.
      keymap.of([
        {
          key: "Escape",
          run: (view) => {
            if (!leaveRef.current) return false;
            view.contentDOM.blur();
            leaveRef.current();
            return true;
          },
        },
      ]),
      EditorView.domEventHandlers({
        focus: () => {
          focusRef.current?.();
          return false;
        },
        mousedown: (event, view) => {
          if (!jumpAt(event, view, tableJumpRef.current)) return false;
          // No second caret on the way out.
          event.preventDefault();
          return true;
        },
        // Once the button is up: a view moving under a pressed button would
        // turn the end of the click into a click on something else.
        click: (event, view) => {
          const jump = jumpAt(event, view, tableJumpRef.current);
          if (!jump) return false;
          // React Flow would add the block left behind to the selection.
          event.stopPropagation();
          jump();
          return true;
        },
      }),
      EditorView.theme(
        {
          "&": {
            backgroundColor: "var(--editor-bg)",
            fontSize: "var(--mono-size)",
            // Fill the (flex) editor wrapper so the editor grows when the block
            // is resized taller; scroll internally past that.
            height: "100%",
          },
          ".cm-content": {
            fontFamily: "var(--font-mono)",
            minHeight: "84px",
            caretColor: "var(--accent)",
          },
          ".cm-scroller": {
            fontFamily: "var(--font-mono)",
            overflow: "auto",
          },
          ".cm-gutters": {
            backgroundColor: "var(--editor-bg)",
            color: "var(--muted-2)",
            border: "none",
            borderRight: "1px solid var(--border)",
          },
          ".cm-activeLineGutter": {
            backgroundColor: "var(--panel-2)",
            color: "var(--text-2)",
          },
          ".cm-activeLine": { backgroundColor: "rgba(255,255,255,0.02)" },
          ".cm-matchingBracket, .cm-nonmatchingBracket": {
            backgroundColor: "var(--accent-dim)",
            outline: "1px solid var(--accent)",
          },
          ".cm-sql-error": {
            textDecoration: "underline wavy var(--error)",
            textDecorationSkipInk: "none",
            textUnderlineOffset: "3px",
          },
          ".cm-sql-error-line": { backgroundColor: "var(--error-dim)" },
          ".cm-sql-unknown-name": {
            textDecoration: "underline wavy var(--warning)",
            textDecorationSkipInk: "none",
            textUnderlineOffset: "3px",
          },
          ".cm-selectionBackground, ::selection": {
            backgroundColor: "var(--accent-dim)",
          },
          "&.cm-focused": { outline: "none" },
          ".cm-tooltip": {
            backgroundColor: "var(--panel)",
            border: "1px solid var(--border-2)",
            borderRadius: "6px",
            boxShadow: "var(--shadow-float)",
            fontFamily: "var(--font-mono)",
          },
          ".table-hover": { padding: "6px 10px", fontSize: "11px", maxWidth: "360px" },
          ".table-hover__title": { marginBottom: "4px", color: "var(--text)", fontWeight: "600" },
          ".table-hover__column": { display: "flex", gap: "8px", lineHeight: "1.6" },
          ".table-hover__key": { width: "16px", color: "var(--accent)", fontSize: "9px", fontWeight: "600" },
          ".table-hover__name": { color: "var(--text)" },
          ".table-hover__type, .table-hover__more": { color: "var(--muted)" },
          ".table-hover__reference": { color: "var(--link-reference)" },
          ".cm-tooltip-autocomplete ul li[aria-selected]": {
            backgroundColor: "var(--accent-dim)",
            color: "var(--accent)",
          },
        },
        { dark: true },
      ),
    ];
  }, [schema, engine, knownTables, schemaTables, enumTypes, languageClient, blockId]);

  // Keep the module-level registry (used by the sidebar and the command
  // palette to insert into the focused block) free of destroyed views.
  useEffect(() => {
    // Re-register after a StrictMode remount (onCreateEditor won't fire again).
    if (viewRef.current) registerEditor(blockId, viewRef.current);
    return () => {
      if (viewRef.current) unregisterEditor(blockId, viewRef.current);
    };
  }, [blockId]);

  return (
    <CodeMirror
      className="nodrag block-editor__cm"
      value={value}
      theme="dark"
      basicSetup={BASIC_SETUP}
      extensions={extensions}
      onChange={handleChange}
      onCreateEditor={handleCreateEditor}
    />
  );
}
