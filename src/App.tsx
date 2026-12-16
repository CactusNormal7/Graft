import { useEffect } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { useGraftStore } from "./store/useGraftStore";
import { HomeScreen } from "./screens/HomeScreen";
import { Toolbar } from "./components/Toolbar";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { PageTabs } from "./components/PageTabs";
import { CommandPalette } from "./components/CommandPalette";
import { ProjectSettingsModal } from "./components/ProjectSettingsModal";
import { Toasts } from "./components/Toasts";
import { isModKey } from "./components/shortcuts";
import { GraftCanvas } from "./canvas/GraftCanvas";

/** ⌘S saves and ⌘K opens the palette, even from inside a block editor. */
function useGlobalShortcuts(isActive: boolean) {
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isModKey(event)) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        void useGraftStore.getState().saveProject();
      } else if (key === "k") {
        event.preventDefault();
        const { isPaletteOpen, setPaletteOpen } = useGraftStore.getState();
        setPaletteOpen(!isPaletteOpen);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isActive]);
}

function App() {
  const view = useGraftStore((s) => s.view);
  useGlobalShortcuts(view === "canvas");

  if (view === "home") return <HomeScreen />;

  return (
    <ReactFlowProvider>
      <div className="app-shell">
        <Toolbar />
        <div className="app-body">
          <Sidebar />
          <main className="workspace">
            <GraftCanvas />
            <PageTabs />
          </main>
        </div>
        <StatusBar />
        <CommandPalette />
        <ProjectSettingsModal />
        <Toasts />
      </div>
    </ReactFlowProvider>
  );
}

export default App;
