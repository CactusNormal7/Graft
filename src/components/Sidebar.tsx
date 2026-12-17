import { useMemo, useState, type ReactNode } from "react";
import { useReactFlow } from "@xyflow/react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  KeyRound,
  Layers,
  Link,
  ListTree,
  RefreshCw,
  Search,
  Star,
  Table2,
  Trash2,
} from "lucide-react";
import { describeIndexKind, groupTablesBySchema, shortTableName, type SchemaGroup } from "../domain/schemaTree";
import { useGraftStore, type SqlNode } from "../store/useGraftStore";
import { isSqlNode } from "../store/canvasModel";
import { confirmDialog } from "../native";
import type { TableInfo } from "../types";
import { insertIntoEditor } from "./editorRegistry";

const ICON_SIZE = 13;

function SidebarSection({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(true);
  return (
    <section className={`sidebar-section${isOpen ? " is-open" : ""}`}>
      <header className="sidebar-section__header">
        <button className="sidebar-section__toggle" onClick={() => setOpen(!isOpen)}>
          {isOpen ? <ChevronDown size={ICON_SIZE} /> : <ChevronRight size={ICON_SIZE} />}
          <span>{title}</span>
          {count !== undefined && <span className="sidebar-section__count">{count}</span>}
        </button>
        {action}
      </header>
      {isOpen && <div className="sidebar-section__body">{children}</div>}
    </section>
  );
}

function TableRow({ table, isExpanded, onToggle }: { table: TableInfo; isExpanded: boolean; onToggle: () => void }) {
  const focusedBlockId = useGraftStore((s) => s.focusedBlockId);
  const addSelectBlock = useGraftStore((s) => s.addSelectBlock);
  const foreignKeyColumns = new Set(table.foreign_keys.map((key) => key.column));
  const Icon = table.kind === "view" ? Eye : Table2;

  return (
    <div className="schema-table">
      <div
        className="schema-table__row"
        onClick={onToggle}
        onDoubleClick={() => addSelectBlock(table.name)}
        title="Double-click to preview its rows in a new block"
      >
        {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Icon size={ICON_SIZE} className="schema-table__icon" />
        <span className="schema-table__name">{shortTableName(table)}</span>
        <span className="schema-table__count">{table.columns.length}</span>
      </div>
      {isExpanded && (
        <ul className="schema-columns">
          {table.columns.map((column) => (
            <li
              key={column.name}
              className="schema-column"
              title={
                focusedBlockId
                  ? `Double-click to insert ${table.name}.${column.name} in the focused block`
                  : column.data_type
              }
              onDoubleClick={() => focusedBlockId && insertIntoEditor(focusedBlockId, `${table.name}.${column.name}`)}
            >
              <span className="schema-column__marker">
                {column.pk ? (
                  <KeyRound size={11} className="is-key" />
                ) : foreignKeyColumns.has(column.name) ? (
                  <Link size={11} className="is-foreign" />
                ) : null}
              </span>
              <span className="schema-column__name">{column.name}</span>
              <span className="schema-column__type">{column.data_type.toLowerCase()}</span>
            </li>
          ))}
          {table.indexes?.map((index) => (
            <li
              key={index.name}
              className="schema-column schema-index"
              title={`${index.name} (${describeIndexKind(index)})`}
            >
              <span className="schema-column__marker">
                <ListTree size={11} />
              </span>
              <span className="schema-column__name">{index.columns.join(", ")}</span>
              <span className="schema-column__type">{describeIndexKind(index)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SchemaHeader({ group, isOpen, onToggle }: { group: SchemaGroup; isOpen: boolean; onToggle: () => void }) {
  return (
    <div
      className="schema-table__row schema-group"
      onClick={onToggle}
      title={group.isOnSearchPath ? "On the search_path: tables are written without the schema" : undefined}
    >
      {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      <Layers size={ICON_SIZE} className="schema-group__icon" />
      <span className="schema-table__name">{group.schema}</span>
      <span className="schema-table__count">{group.tables.length}</span>
    </div>
  );
}

/** Left panel: database schema, favorites, and the blocks of the page. */
export function Sidebar() {
  const dbSchema = useGraftStore((s) => s.dbSchema);
  const dbStatus = useGraftStore((s) => s.dbStatus);
  const snippets = useGraftStore((s) => s.snippets);
  const focusedBlockId = useGraftStore((s) => s.focusedBlockId);
  const nodes = useGraftStore((s) => s.nodes);
  const actions = useGraftStore.getState;
  const { fitView } = useReactFlow();

  const [query, setQuery] = useState("");
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [openSchemas, setOpenSchemas] = useState<Record<string, boolean>>({});
  const blocks = useMemo(() => nodes.filter(isSqlNode), [nodes]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleTables = useMemo(
    () =>
      dbSchema.filter(
        (table) =>
          !normalizedQuery ||
          table.name.toLowerCase().includes(normalizedQuery) ||
          table.columns.some((column) => column.name.toLowerCase().includes(normalizedQuery)),
      ),
    [dbSchema, normalizedQuery],
  );
  const schemaGroups = useMemo(() => groupTablesBySchema(visibleTables), [visibleTables]);
  // A single schema (or none, on SQLite and MySQL) needs no header.
  const hasSchemaHeaders = schemaGroups.length > 1;
  const isSchemaOpen = (group: SchemaGroup) =>
    normalizedQuery !== "" || (openSchemas[group.schema ?? ""] ?? group.isOnSearchPath);
  const isTableExpanded = (table: TableInfo) =>
    expandedTables[table.name] ??
    (normalizedQuery !== "" && table.columns.some((column) => column.name.toLowerCase().includes(normalizedQuery)));

  const focusBlock = (block: SqlNode) => {
    actions().setFocusedBlock(block.id);
    void fitView({ nodes: [{ id: block.id }], duration: 300, maxZoom: 1.1, padding: 0.4 });
  };

  const removeSnippet = async (id: string, name: string) => {
    const isConfirmed = await confirmDialog("Remove favorite", `Remove the favorite {{${name}}}?`, "Remove");
    if (isConfirmed) actions().deleteSnippet(id);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar__search">
        <Search size={ICON_SIZE} />
        <input placeholder="Filter tables & columns" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>

      <div className="sidebar__scroll">
        <SidebarSection
          title="Schema"
          count={dbSchema.length}
          action={
            <button
              className="icon-button icon-button--xs"
              title="Refresh schema"
              disabled={dbStatus === "none"}
              onClick={() => void actions().refreshSchema()}
            >
              <RefreshCw size={12} />
            </button>
          }
        >
          {dbStatus === "none" && <p className="sidebar__empty">No database linked.</p>}
          {dbStatus === "missing" && <p className="sidebar__empty is-warning">Database file not found.</p>}
          {dbStatus === "ok" && dbSchema.length === 0 && (
            <p className="sidebar__empty">Empty database. Run a migration to create tables.</p>
          )}
          {dbSchema.length > 0 && visibleTables.length === 0 && (
            <p className="sidebar__empty">No match for “{query}”.</p>
          )}
          {schemaGroups.map((group) => (
            <div key={group.schema ?? ""}>
              {hasSchemaHeaders && (
                <SchemaHeader
                  group={group}
                  isOpen={isSchemaOpen(group)}
                  onToggle={() =>
                    setOpenSchemas((current) => ({ ...current, [group.schema ?? ""]: !isSchemaOpen(group) }))
                  }
                />
              )}
              {(!hasSchemaHeaders || isSchemaOpen(group)) && (
                <div className={hasSchemaHeaders ? "schema-group__tables" : undefined}>
                  {group.tables.map((table) => (
                    <TableRow
                      key={table.name}
                      table={table}
                      isExpanded={isTableExpanded(table)}
                      onToggle={() =>
                        setExpandedTables((current) => ({ ...current, [table.name]: !isTableExpanded(table) }))
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
        </SidebarSection>

        <SidebarSection title="Favorites" count={snippets.length}>
          {snippets.length === 0 && (
            <p className="sidebar__empty">Block menu → “Save as favorite” to reuse SQL as {"{{name}}"}.</p>
          )}
          {snippets.map((snippet) => (
            <div
              key={snippet.id}
              className="sidebar-item"
              title={focusedBlockId ? "Double-click to insert the reference" : "Double-click to open as a block"}
              onDoubleClick={() =>
                focusedBlockId
                  ? actions().insertSnippetReference(snippet.id)
                  : actions().addBlockFromSnippet(snippet.id)
              }
            >
              <Star size={12} className="sidebar-item__icon is-favorite" />
              <span className="sidebar-item__name">{`{{${snippet.name}}}`}</span>
              <button
                className="icon-button icon-button--xs sidebar-item__action"
                title="Remove favorite"
                onClick={() => void removeSnippet(snippet.id, snippet.name)}
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </SidebarSection>

        <SidebarSection title="Blocks" count={blocks.length}>
          {blocks.length === 0 && <p className="sidebar__empty">No blocks on this page.</p>}
          {blocks.map((block) => (
            <button
              key={block.id}
              className={`sidebar-item${focusedBlockId === block.id ? " is-active" : ""}`}
              title="Show on the canvas"
              onClick={() => focusBlock(block)}
            >
              <span className={`type-dot type-dot--${block.data.blockType}`} />
              <span className="sidebar-item__name">{block.data.title}</span>
              <span className={`status-dot status-dot--${block.data.status}`} />
            </button>
          ))}
        </SidebarSection>
      </div>
    </aside>
  );
}
