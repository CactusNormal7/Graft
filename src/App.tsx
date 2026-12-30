import { useEffect } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { useGraftStore } from "./store/useGraftStore";
import { HomeScreen } from "./screens/HomeScreen";
import { AccessModal } from "./components/access/AccessModal";
import { Toolbar } from "./components/Toolbar";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { PageTabs } from "./components/PageTabs";
import { CommandPalette } from "./components/CommandPalette";
import { ProjectSettingsModal } from "./components/ProjectSettingsModal";
import { ReplaceInBlocksModal } from "./components/ReplaceInBlocksModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { Toasts } from "./components/Toasts";
import { MenuCommandBridge } from "./components/MenuCommandBridge";
import { GraftCanvas } from "./canvas/GraftCanvas";
import { useSqlLanguageServer } from "./lsp/useSqlLanguageServer";
import { useProjectFileWatch } from "./store/useProjectFileWatch";

function App() {
  const view = useGraftStore((s) => s.view);
  const isSidebarVisible = useGraftStore((s) => s.isSidebarVisible);

  useEffect(() => {
    void useGraftStore.getState().syncProductionMarks();
  }, []);

  // The provider wraps both screens so the menu bar bridge (which zooms and
  // places blocks) is always mounted, even on the home screen.
  return (
    <ReactFlowProvider>
      <MenuCommandBridge />
      <ShortcutsModal />
      {view === "home" ? <HomeScreen /> : <ProjectWorkspace isSidebarVisible={isSidebarVisible} />}
    </ReactFlowProvider>
  );
}

function ProjectWorkspace({ isSidebarVisible }: { isSidebarVisible: boolean }) {
  useSqlLanguageServer();
  useProjectFileWatch();
  return (
    <div className="app-shell">
      <Toolbar />
      <div className="app-body">
        {isSidebarVisible && <Sidebar />}
        <main className="workspace">
          <GraftCanvas />
          <PageTabs />
        </main>
      </div>
      <StatusBar />
      <CommandPalette />
      <ProjectSettingsModal />
      <ReplaceInBlocksModal />
      <AccessModal />
      <Toasts />
    </div>
  );
}

export default App;
