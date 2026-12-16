/** Recently opened projects, persisted in the webview's localStorage. */
import { ENGINE_LABEL } from "../domain/connections";
import { basename } from "../domain/paths";
import type { RecentProject } from "../types";

const STORAGE_KEY = "graft.recentProjects";
const MAX_RECENT_PROJECTS = 12;

export function loadRecentProjects(): RecentProject[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? (JSON.parse(stored) as RecentProject[]) : [];
  } catch {
    // A corrupt list is dropped: it only costs the user their shortcuts.
    return [];
  }
}

function saveRecentProjects(projects: RecentProject[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
  } catch {
    // Storage unavailable: the list still works for this session.
  }
}

/** Move (or insert) `entry` to the top of the list, and persist it. */
export function withRecentProject(
  projects: RecentProject[],
  entry: Omit<RecentProject, "modifiedAt">,
): RecentProject[] {
  const others = projects.filter((project) => project.projectPath !== entry.projectPath);
  const next = [{ ...entry, modifiedAt: new Date().toISOString() }, ...others].slice(
    0,
    MAX_RECENT_PROJECTS,
  );
  saveRecentProjects(next);
  return next;
}

export function withoutRecentProject(projects: RecentProject[], projectPath: string): RecentProject[] {
  const next = projects.filter((project) => project.projectPath !== projectPath);
  saveRecentProjects(next);
  return next;
}

/** "SQLite · app.db", "PostgreSQL · me@db:5432/app"… Entries saved before
 *  v7 only know their SQLite file. */
export function describeRecentDatabase(project: RecentProject): string {
  if (project.engine && project.connectionLabel) {
    return `${ENGINE_LABEL[project.engine]} · ${project.connectionLabel}`;
  }
  return project.dbPath ? `SQLite · ${basename(project.dbPath)}` : "No database";
}
