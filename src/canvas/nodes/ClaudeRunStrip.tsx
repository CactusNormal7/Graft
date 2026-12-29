import { useEffect, useReducer } from "react";
import { Bot } from "lucide-react";
import {
  claudeRunSummary,
  isEditedSinceRun,
  onRunCutShort,
  shownOutcome,
  type ClaudeRun,
  type ClaudeRunOutcome,
} from "../../domain/claudeRun";
import { relativeTime } from "../../domain/relativeTime";

const OUTCOME_LABEL: Record<ClaudeRunOutcome, string> = {
  running: "Claude is running this",
  applied: "Run by Claude",
  failed: "Run by Claude: failed, nothing applied",
  unknown: "Run by Claude: outcome unknown, check the database",
};

const ICON_SIZE = 14;

/** What came of the SQL Claude ran, under the block that records it. */
export function ClaudeRunStrip({ run, sql }: { run: ClaudeRun; sql: string }) {
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => onRunCutShort(run, renderAgain), [run]);
  const outcome = shownOutcome(run);
  const startedAt = new Date(run.startedAt);
  return (
    <div className={`claude-run claude-run--${outcome}`}>
      <div className="claude-run__line">
        <Bot size={ICON_SIZE} />
        <strong>{OUTCOME_LABEL[outcome]}</strong>
        <span className="text-muted" title={startedAt.toLocaleString()}>
          {relativeTime(startedAt.toISOString())}
        </span>
        {run.elapsedMs !== undefined && <span className="text-muted">{run.elapsedMs} ms</span>}
        {isEditedSinceRun({ sql, claudeRun: run }) && (
          <span className="claude-run__edited">SQL edited since: it is not what ran</span>
        )}
      </div>
      <div className="claude-run__line text-muted">
        {claudeRunSummary(run)} · {run.database}
      </div>
      {run.error && <pre className="claude-run__error">{run.error}</pre>}
    </div>
  );
}
