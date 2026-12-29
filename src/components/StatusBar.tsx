import { Bot } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { canClaudeWrite } from "../claudeAccess";
import { findDatabaseName } from "../domain/projectDatabases";
import { activeConnection } from "../store/projectSnapshot";
import { useGraftStore } from "../store/useGraftStore";
import { ENGINE_LABEL, describeConnection, isServerConnection } from "../domain/connections";
import { findSavedConnection } from "../store/savedConnections";
import { outstandingMigrationCount } from "../store/pendingMigrations";
import { useLanguageServerStatus } from "../lsp/useSqlLanguageServer";
import type { LanguageServerStatus } from "../lsp/sqlLanguageClient";

const STATUS_TEXT = {
  none: "No database",
  ok: "Connected",
  missing: "Database file not found",
  error: "Database unreachable",
} as const;

/** Which completion the editors use, and why. */
const COMPLETION_STATUS: Record<LanguageServerStatus, { label: string; title: string }> = {
  stopped: { label: "Built-in completion", title: "The SQL language server has not started" },
  starting: { label: "SQL server starting…", title: "Built-in completion until the SQL language server answers" },
  ready: { label: "SQL server", title: "Completion comes from sql-language-server, with the project's schema" },
  failed: {
    label: "Built-in completion",
    title: "The SQL language server could not start: Graft's own completion is used",
  },
};

/** Bottom bar: the explored database's state, open transactions, and page counts. */
export function StatusBar() {
  const connection = useGraftStore(activeConnection);
  const hasSeveralDatabases = useGraftStore((s) => s.addedDatabases.length > 0);
  const exploredName = useGraftStore((s) => findDatabaseName(s.addedDatabases, s.activeDatabaseId));
  const transactionDatabaseNames = useGraftStore(
    useShallow((s) => s.openTransactionDatabaseIds.map((id) => findDatabaseName(s.addedDatabases, id) ?? "?")),
  );
  const dbStatus = useGraftStore((s) => s.dbStatus);
  const nodes = useGraftStore((s) => s.nodes);
  const links = useGraftStore((s) => s.edges);
  const blockCount = nodes.filter((node) => node.type === "sqlBlock").length;
  const flowLinkCount = links.filter((link) => link.data?.kind === "flow").length;
  const isInTransaction = useGraftStore((s) => s.isInTransaction);
  const isRunningBatch = useGraftStore((s) => s.isRunningBatch);
  const savedConnections = useGraftStore((s) => s.savedConnections);
  const savedConnection = isServerConnection(connection)
    ? findSavedConnection(savedConnections, connection)
    : undefined;
  const isClaudeAllowed = useGraftStore((s) => canClaudeWrite(s.claudeWriteAccess));
  const pendingMigrationCount = useGraftStore(outstandingMigrationCount);
  const actions = useGraftStore.getState;
  const completionStatus = COMPLETION_STATUS[useLanguageServerStatus()];

  return (
    <footer className="statusbar">
      <span className={`status-dot status-dot--db-${dbStatus}`} />
      <span>{STATUS_TEXT[dbStatus]}</span>
      {connection && (
        <span className="text-muted">
          {hasSeveralDatabases && <strong className="statusbar__connection-name">{exploredName}</strong>}
          {savedConnection?.name && <strong className="statusbar__connection-name">{savedConnection.name}</strong>}
          {describeConnection(connection)} · {ENGINE_LABEL[connection.engine]}
        </span>
      )}
      {savedConnection?.isProduction && (
        <span className="production-badge" title="Changes on this server ask for confirmation before they run">
          production
        </span>
      )}
      {isClaudeAllowed && (
        <button
          className="claude-badge"
          title="Claude can change this project's databases, except those on a server marked as production. Click to see or turn it off."
          onClick={() => actions().setProjectSettingsOpen(true)}
        >
          <Bot size={12} /> Claude can write
        </button>
      )}
      {isInTransaction && (
        <span className="statusbar__transaction" title="A block began a transaction: its changes are not saved yet">
          <span className="status-dot status-dot--transaction" />
          Transaction open
          {hasSeveralDatabases && transactionDatabaseNames.length > 0 && ` on ${transactionDatabaseNames.join(", ")}`}
          <button
            className="statusbar__action"
            disabled={isRunningBatch}
            onClick={() => void actions().endTransaction("commit")}
          >
            Commit
          </button>
          <button
            className="statusbar__action is-danger"
            disabled={isRunningBatch}
            onClick={() => void actions().endTransaction("rollback")}
          >
            Rollback
          </button>
        </span>
      )}
      <span className="statusbar__spacer" />
      {pendingMigrationCount > 0 && (
        <span
          className="statusbar__migrations"
          title="Migration blocks of this page not applied to this database yet, or edited since"
        >
          {pendingMigrationCount} pending migration{pendingMigrationCount === 1 ? "" : "s"}
          <button
            className="statusbar__action"
            disabled={isRunningBatch}
            onClick={() => void actions().runPendingMigrations()}
          >
            Run
          </button>
        </span>
      )}
      <span className="text-muted" title={completionStatus.title}>
        {completionStatus.label}
      </span>
      <span>
        {blockCount} block{blockCount === 1 ? "" : "s"} · {flowLinkCount} link{flowLinkCount === 1 ? "" : "s"}
      </span>
    </footer>
  );
}
