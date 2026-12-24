import { useMemo, useState, type MouseEvent } from "react";
import { Database } from "lucide-react";
import { databaseChoices, findDatabaseName } from "../../domain/projectDatabases";
import { describeConnection } from "../../domain/connections";
import { useGraftStore } from "../../store/useGraftStore";
import { ContextMenu, type MenuAction } from "../../components/ui/ContextMenu";

const MENU_GAP_PX = 4;

/**
 * Which database a block runs on, in its header, once the project has more
 * than one; a click picks another. A database the project lost is flagged.
 */
export function BlockDatabaseChip({ blockId, databaseId }: { blockId: string; databaseId: string | undefined }) {
  const mainConnection = useGraftStore((s) => s.connection);
  const addedDatabases = useGraftStore((s) => s.addedDatabases);
  const choices = useMemo(() => databaseChoices(mainConnection, addedDatabases), [mainConnection, addedDatabases]);
  const name = useGraftStore((s) => findDatabaseName(s.addedDatabases, databaseId));
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  if (choices.length < 2 && name !== undefined) return null;

  const openMenu = (event: MouseEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuPosition({ x: rect.left, y: rect.bottom + MENU_GAP_PX });
  };
  const menuActions: MenuAction[] = choices.map((choice) => ({
    label: choice.name,
    hint: describeConnection(choice.connection),
    isChecked: choice.id === (databaseId ?? null),
    onClick: () => useGraftStore.getState().setBlockDatabase(blockId, choice.id),
  }));
  const isMissing = name === undefined;

  return (
    <>
      <button
        className={`database-chip nodrag${isMissing ? " is-missing" : ""}`}
        title={isMissing ? "This block's database was removed: pick another one" : `Runs on ${name}: click to change`}
        onClick={openMenu}
      >
        <Database size={10} />
        {name ?? "No database"}
      </button>
      {menuPosition && <ContextMenu {...menuPosition} actions={menuActions} onClose={() => setMenuPosition(null)} />}
    </>
  );
}
