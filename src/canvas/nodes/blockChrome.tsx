/**
 * UI pieces shared by the SQL block and the result block, so both show
 * status, result views and footers the same way.
 */
import {
  BarChart3,
  Braces,
  CheckCircle2,
  Circle,
  Clock3,
  LoaderCircle,
  Network,
  Table2,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import type { BlockType, ExecStatus, QueryResult, ResultView } from "../../types";
import { MIGRATION_STATE_LABEL, type MigrationApplication, type MigrationState } from "../../domain/migrationStatus";
import { relativeTime } from "../../domain/relativeTime";

const ICON_SIZE = 12;

const STATUS_META: Record<ExecStatus, { label: string; Icon: LucideIcon }> = {
  idle: { label: "Ready", Icon: Circle },
  queued: { label: "Queued", Icon: Clock3 },
  running: { label: "Running", Icon: LoaderCircle },
  success: { label: "Done", Icon: CheckCircle2 },
  error: { label: "Error", Icon: XCircle },
};

/** Colour plus icon, so states stay distinguishable without colour vision. */
export function StatusPill({ status }: { status: ExecStatus }) {
  const { label, Icon } = STATUS_META[status];
  return (
    <span className={`status-pill status-pill--${status}`} title={label}>
      <Icon size={ICON_SIZE} className={status === "running" ? "spin" : undefined} />
      <span className="status-pill__label">{label}</span>
    </span>
  );
}

function migrationTooltip(state: MigrationState, application: MigrationApplication | undefined): string {
  if (!application) return "Not applied to this database yet. Running the whole block marks it applied.";
  const ranOn = `Ran on ${application.target}, ${new Date(application.appliedAt).toLocaleString()}`;
  if (state === "edited") return `${ranOn}. Its SQL changed since.`;
  if (state === "appliedElsewhere") return `${ranOn}, not on the project's current database.`;
  return `${ranOn}.`;
}

/** Where a migration block stands on the project's database. */
export function MigrationStateChip({
  state,
  application,
}: {
  state: MigrationState;
  application: MigrationApplication | undefined;
}) {
  const label =
    state === "applied" && application
      ? `Applied ${relativeTime(application.appliedAt)}`
      : MIGRATION_STATE_LABEL[state];
  return (
    <span className={`migration-chip migration-chip--${state}`} title={migrationTooltip(state, application)}>
      {label}
    </span>
  );
}

/** On a block whose row changes are in the database. */
export function AppliedChangesChip({ appliedAt }: { appliedAt: string }) {
  return (
    <span
      className="migration-chip migration-chip--applied"
      title={`Applied ${new Date(appliedAt).toLocaleString()}. Run all, chains and zones leave this block out, and running it again asks first.`}
    >
      Applied {relativeTime(appliedAt)}
    </span>
  );
}

export const BLOCK_TYPE_LABEL: Record<BlockType, string> = {
  query: "Query",
  migration: "Migration",
  procedure: "Procedure",
  trigger: "Trigger",
  view: "View",
  script: "Script",
};

export const BLOCK_TYPES = Object.keys(BLOCK_TYPE_LABEL) as BlockType[];

export function BlockTypeBadge({ blockType, onClick }: { blockType: BlockType; onClick?: (event: React.MouseEvent) => void }) {
  return (
    <button
      className={`type-badge type-badge--${blockType} nodrag`}
      title={onClick ? "Change block type" : BLOCK_TYPE_LABEL[blockType]}
      onClick={onClick}
      disabled={!onClick}
    >
      {BLOCK_TYPE_LABEL[blockType]}
    </button>
  );
}

const RESULT_VIEWS: { view: ResultView; label: string; Icon: LucideIcon }[] = [
  { view: "table", label: "Table", Icon: Table2 },
  { view: "json", label: "JSON tree", Icon: Braces },
  { view: "chart", label: "Chart", Icon: BarChart3 },
];

const PLAN_VIEW = { view: "plan" as const, label: "Query plan", Icon: Network };

interface ResultViewSwitcherProps {
  view: ResultView;
  onChange: (view: ResultView) => void;
  /** The result is a query plan: offer the plan view. */
  hasPlan: boolean;
}

export function ResultViewSwitcher({ view, onChange, hasPlan }: ResultViewSwitcherProps) {
  const views = hasPlan ? [PLAN_VIEW, ...RESULT_VIEWS] : RESULT_VIEWS;
  return (
    <div className="segmented nodrag" role="tablist" aria-label="Result view">
      {views.map(({ view: option, label, Icon }) => (
        <button
          key={option}
          role="tab"
          aria-selected={view === option}
          className={`segmented__option${view === option ? " is-active" : ""}`}
          title={label}
          onClick={() => onChange(option)}
        >
          <Icon size={ICON_SIZE} />
        </button>
      ))}
    </div>
  );
}

interface StatementResultSwitcherProps {
  result: QueryResult;
  onShow: (index: number) => void;
}

/** One button per statement of the script that returned rows; nothing for a single result. */
export function StatementResultSwitcher({ result, onShow }: StatementResultSwitcherProps) {
  const resultSets = result.statement_results ?? [];
  if (resultSets.length < 2) return null;
  const shownIndex = result.shown_statement_result ?? resultSets.length - 1;
  return (
    <div className="segmented segmented--statements nodrag" role="tablist" aria-label="Statement results">
      {resultSets.map((resultSet, index) => (
        <button
          key={index}
          role="tab"
          aria-selected={index === shownIndex}
          className={`segmented__option${index === shownIndex ? " is-active" : ""}`}
          title={`Result of statement ${index + 1} of ${resultSets.length}: ${resultSet.total_rows} row(s)`}
          onClick={() => onShow(index)}
        >
          {index + 1}
        </button>
      ))}
    </div>
  );
}

/** Row count (with truncation notice) or affected rows, plus timing. */
export function ResultFooter({ result }: { result: QueryResult }) {
  const shownRows = result.rows.length;
  const summary =
    result.columns.length === 0
      ? `${result.rows_affected} row(s) affected`
      : result.truncated
        ? `${shownRows} of ${result.total_rows} rows (truncated)`
        : `${shownRows} row(s)`;
  return (
    <footer className="block-footer">
      <span>{summary}</span>
      <span className="text-muted">{result.elapsed_ms} ms</span>
    </footer>
  );
}
