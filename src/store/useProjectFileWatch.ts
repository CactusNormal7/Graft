import { useEffect } from "react";
import { useGraftStore } from "./useGraftStore";

/** Check the project file for outside changes each time the window comes back to the front,
 *  which is when a `git pull` or another editor has had the chance to change it. */
export function useProjectFileWatch() {
  useEffect(() => {
    const checkOnDisk = () => void useGraftStore.getState().checkProjectFileOnDisk();
    window.addEventListener("focus", checkOnDisk);
    return () => window.removeEventListener("focus", checkOnDisk);
  }, []);
}
