/**
 * Notices when the open project file changed outside Graft: a `git pull`,
 * a checkout, another editor. Graft remembers the file exactly as it last
 * read or wrote it, and compares the file on disk with that text, so its own
 * saves never count as outside changes.
 */
import { invoke } from "@tauri-apps/api/core";

/** The project file as Graft last read or wrote it; null while no project is open. */
let knownContents: string | null = null;

export function rememberProjectFileContents(contents: string) {
  knownContents = contents;
}

/** The file as Graft last read or wrote it: the common base of a merge. */
export function knownProjectFileContents(): string | null {
  return knownContents;
}

export function forgetProjectFileContents() {
  knownContents = null;
}

/** The file's new text when it changed outside Graft, null otherwise. */
export async function readOutsideChange(projectPath: string): Promise<string | null> {
  if (knownContents === null) return null;
  let contents: string;
  try {
    contents = await invoke<string>("load_notebook", { path: projectPath });
  } catch {
    // Moved or deleted: nothing to reload, and the next save writes it back.
    return null;
  }
  return contents === knownContents ? null : contents;
}
