import { useMemo, useState, type MouseEvent } from "react";
import { ChevronDown, Database, Plus } from "lucide-react";
import { describeConnection } from "../domain/connections";
import { databaseChoices, findDatabaseName } from "../domain/projectDatabases";
import { useGraftStore } from "../store/useGraftStore";
import { ContextMenu, type MenuAction } from "./ui/ContextMenu";

const MENU_GAP_PX = 4;
const ICON_SIZE = 13;

/** Which database the explorer shows, once the project has several. */
export function DatabaseSwitcher() {
  const mainConnection = useGraftStore((s) => s.connection);
  const addedDatabases = useGraftStore((s) => s.addedDatabases);
  const choices = useMemo(() => databaseChoices(mainConnection, addedDatabases), [mainConnection, addedDatabases]);
  const activeDatabaseId = useGraftStore((s) => s.activeDatabaseId);
  const activeName = useGraftStore((s) => findDatabaseName(s.addedDatabases, s.activeDatabaseId));
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  if (choices.length < 2) return null;

  const openMenu = (event: MouseEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuPosition({ x: rect.left, y: rect.bottom + MENU_GAP_PX });
  };
  const actions = useGraftStore.getState;
  const menuActions: MenuAction[] = [
    ...choices.map((choice) => ({
      label: choice.name,
      hint: describeConnection(choice.connection),
      isChecked: choice.id === activeDatabaseId,
      onClick: () => void actions().exploreDatabase(choice.id),
    })),
    { separator: true as const },
    {
      label: "Manage databases…",
      icon: <Plus size={ICON_SIZE} />,
      onClick: () => actions().setProjectSettingsOpen(true),
    },
  ];

  return (
    <>
      <button
        className="database-switcher"
        title="The database the explorer shows and new blocks run on"
        onClick={openMenu}
      >
        <Database size={ICON_SIZE} />
        <span className="database-switcher__name">{activeName}</span>
        <ChevronDown size={ICON_SIZE} />
      </button>
      {menuPosition && <ContextMenu {...menuPosition} actions={menuActions} onClose={() => setMenuPosition(null)} />}
    </>
  );
}
