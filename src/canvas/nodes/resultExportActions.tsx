import { Braces, FileJson, FileSpreadsheet, Sheet, Table } from "lucide-react";
import type { MenuAction } from "../../components/ui/ContextMenu";
import { useGraftStore } from "../../store/useGraftStore";

const MENU_ICON_SIZE = 14;

/** Copy / export entries for a block's result, shared by SQL and result blocks. */
export function resultExportActions(blockId: string, hasColumns: boolean): MenuAction[] {
  const actions = useGraftStore.getState;
  const disabled = !hasColumns;
  return [
    {
      label: "Copy result as CSV",
      icon: <Sheet size={MENU_ICON_SIZE} />,
      disabled,
      onClick: () => void actions().copyResult(blockId, "csv"),
    },
    {
      label: "Copy result as JSON",
      icon: <Braces size={MENU_ICON_SIZE} />,
      disabled,
      onClick: () => void actions().copyResult(blockId, "json"),
    },
    {
      label: "Copy result as Markdown",
      icon: <Table size={MENU_ICON_SIZE} />,
      hint: "A table to paste in a ticket, a pull request or a wiki",
      disabled,
      onClick: () => void actions().copyResult(blockId, "markdown"),
    },
    {
      label: "Export result (.csv)…",
      icon: <FileSpreadsheet size={MENU_ICON_SIZE} />,
      disabled,
      onClick: () => void actions().exportResult(blockId, "csv"),
    },
    {
      label: "Export result (.json)…",
      icon: <FileJson size={MENU_ICON_SIZE} />,
      disabled,
      onClick: () => void actions().exportResult(blockId, "json"),
    },
  ];
}
