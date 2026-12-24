/**
 * Runs the commands of the native menu bar (`src-tauri/src/menu.rs`). Each
 * menu item emits its id; this component maps it to a store action or a
 * canvas operation. It renders nothing.
 */
import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { useCanvasNavigation } from "../canvas/useCanvasNavigation";
import { useGraftStore, type GraftState } from "../store/useGraftStore";
import { installInClaudeDesktop, setProjectCommandsEnabled } from "../native";

const MENU_COMMAND_EVENT = "menu-command";

/** View commands of the menu bar, for the browser version (`npm run dev`),
 *  which has no menu bar. */
const BROWSER_VIEW_COMMANDS: Record<string, string> = {
  "=": "view.zoom_in",
  "+": "view.zoom_in",
  "-": "view.zoom_out",
  "0": "view.fit_to_screen",
  j: "view.center_block",
};

type MenuCommandHandlers = Record<string, () => void>;

const isCanvasShown = (state: GraftState) => state.view === "canvas" && state.projectPath !== null;

/** Commands that only make sense while a project's canvas is shown. */
const CANVAS_ONLY_PREFIXES = ["view.", "block.", "edit."];

async function addGraftToClaudeDesktop() {
  const { notify } = useGraftStore.getState();
  try {
    const configFile = await installInClaudeDesktop();
    notify("success", "Graft is in Claude Desktop: restart it to see your projects.", configFile);
  } catch (error) {
    notify("error", "Could not add Graft to Claude Desktop.", String(error));
  }
}

export function MenuCommandBridge() {
  const { fitPage, recentre, zoomIn, zoomOut } = useCanvasNavigation();
  const isProjectOpen = useGraftStore(isCanvasShown);

  // Grey out what cannot run on the home screen, as native apps do.
  useEffect(() => {
    setProjectCommandsEnabled(isProjectOpen).catch((error) =>
      useGraftStore.getState().notify("error", "Could not update the menu bar.", String(error)),
    );
  }, [isProjectOpen]);

  const handlersRef = useRef<MenuCommandHandlers>({});
  const store = useGraftStore.getState;
  handlersRef.current = {
    "file.new_project": () => {
      store().goHome();
      store().setNewProjectOpen(true);
    },
    "file.open_project": () => void store().openProjectFromDialog(),
    "file.save_project": () => void store().saveProject(),
    "file.import": () => void store().importDataFile(),
    "file.export_migrations": () => void store().exportMigrationFiles(),
    "file.import_migrations": () => void store().importMigrationFolder(),
    "file.export_page_sql": () => void store().exportActivePage("sql"),
    "file.export_page_markdown": () => void store().exportActivePage("markdown"),
    "file.export_page_html": () => void store().exportActivePage("html"),
    "file.project_settings": () => store().setProjectSettingsOpen(true),
    "file.close_project": () => void store().closeProject(),
    "edit.command_palette": () => store().setPaletteOpen(!store().isPaletteOpen),
    "edit.replace_in_blocks": () => store().setReplaceInBlocksOpen(true),
    "view.zoom_in": zoomIn,
    "view.zoom_out": zoomOut,
    "view.fit_to_screen": fitPage,
    "view.center_block": recentre,
    "view.toggle_sidebar": () => store().toggleSidebar(),
    "view.toggle_dependencies": () => store().toggleDependencyLinks(),
    "block.new_query": () => void store().addBlock("query"),
    "block.new_zone": () => void store().addGroup(),
    "block.new_note": () => void store().addNote(),
    "block.schema_diagram": () => store().openSchemaDiagram(),
    "block.schema_dump": () => void store().addSchemaDumpBlock(),
    "block.run_all": () => void store().runAll(),
    "block.run_pending_migrations": () => void store().runPendingMigrations(),
    "block.reset_session": () => void store().resetDatabaseSession(),
    "block.cancel_query": () => void store().cancelRunningQuery(),
    "help.keyboard_shortcuts": () => store().setShortcutsOpen(true),
    "help.install_claude_desktop": () => void addGraftToClaudeDesktop(),
  };

  useEffect(() => {
    const runCommand = (commandId: string) => {
      const needsCanvas = CANVAS_ONLY_PREFIXES.some((prefix) => commandId.startsWith(prefix));
      if (needsCanvas && !isCanvasShown(useGraftStore.getState())) return;
      handlersRef.current[commandId]?.();
    };

    const stopListening = listen<string>(MENU_COMMAND_EVENT, (event) => runCommand(event.payload));
    stopListening.catch((error) =>
      useGraftStore.getState().notify("error", "The menu bar is not connected.", String(error)),
    );

    const runBrowserShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const commandId = BROWSER_VIEW_COMMANDS[event.key];
      if (!commandId) return;
      event.preventDefault();
      runCommand(commandId);
    };
    // In the app the menu bar already answers these keys: listening too would run them twice.
    if (!isTauri()) window.addEventListener("keydown", runBrowserShortcut);
    return () => {
      void stopListening.then((unlisten) => unlisten());
      window.removeEventListener("keydown", runBrowserShortcut);
    };
  }, []);

  return null;
}
