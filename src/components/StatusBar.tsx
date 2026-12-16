import { useGraftStore } from "../store/useGraftStore";
import { basename } from "../domain/paths";

const STATUS_TEXT = {
  none: "No database",
  ok: "Connected",
  missing: "Database file not found",
  error: "Database unreadable",
} as const;

/** Bottom bar: connection state and page counts. */
export function StatusBar() {
  const dbPath = useGraftStore((s) => s.dbPath);
  const dbStatus = useGraftStore((s) => s.dbStatus);
  const nodes = useGraftStore((s) => s.nodes);
  const links = useGraftStore((s) => s.edges);
  const blockCount = nodes.filter((node) => node.type === "sqlBlock").length;
  const flowLinkCount = links.filter((link) => link.data?.kind === "flow").length;

  return (
    <footer className="statusbar">
      <span className={`status-dot status-dot--db-${dbStatus}`} />
      <span>{STATUS_TEXT[dbStatus]}</span>
      {dbPath && <span className="text-muted">{basename(dbPath)} · SQLite</span>}
      <span className="statusbar__spacer" />
      <span>
        {blockCount} block{blockCount === 1 ? "" : "s"} · {flowLinkCount} link{flowLinkCount === 1 ? "" : "s"}
      </span>
    </footer>
  );
}
