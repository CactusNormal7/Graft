import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useGraftStore } from "./useGraftStore";

/** Sent by the backend's live bridge when graft-mcp (Claude) wrote a project file. */
const BRIDGE_PROJECT_CHANGED_EVENT = "bridge-project-changed";

/** Check the project file for outside changes each time the window comes back to the front,
 *  which is when a `git pull` or another editor has had the chance to change it, and as soon
 *  as Claude writes a block into it. The check compares contents, so which file the bridge
 *  names does not matter: only a change to the open one shows. */
export function useProjectFileWatch() {
  useEffect(() => {
    const checkOnDisk = () => void useGraftStore.getState().checkProjectFileOnDisk();
    window.addEventListener("focus", checkOnDisk);
    const stopListening = listen<string>(BRIDGE_PROJECT_CHANGED_EVENT, checkOnDisk);
    return () => {
      window.removeEventListener("focus", checkOnDisk);
      void stopListening.then((unlisten) => unlisten());
    };
  }, []);
}
