import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Clock, Database, FileQuestion, FolderOpen, Plus, Search, X } from "lucide-react";
import { useGraftStore } from "../store/useGraftStore";
import { NewProjectModal } from "../components/NewProjectModal";
import { Toasts } from "../components/Toasts";
import { describeRecentDatabase } from "../store/recentProjects";
import type { RecentProject } from "../types";

const MINUTE_MS = 60_000;
const SEARCH_THRESHOLD = 6;

function relativeTime(isoDate: string): string {
  const minutes = Math.round((Date.now() - new Date(isoDate).getTime()) / MINUTE_MS);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** Which recent project files still exist (checked once per list change). */
function useMissingProjects(projects: RecentProject[]): Set<string> {
  const [missing, setMissing] = useState<Set<string>>(new Set());
  useEffect(() => {
    let isCurrent = true;
    Promise.all(
      projects.map(async (project) => ({
        path: project.projectPath,
        exists: await invoke<boolean>("path_exists", { path: project.projectPath }).catch(() => true),
      })),
    ).then((checks) => {
      if (isCurrent) setMissing(new Set(checks.filter((check) => !check.exists).map((check) => check.path)));
    });
    return () => {
      isCurrent = false;
    };
  }, [projects]);
  return missing;
}

function ProjectCard({ project, isMissing }: { project: RecentProject; isMissing: boolean }) {
  const openProjectByPath = useGraftStore((s) => s.openProjectByPath);
  const removeRecentProject = useGraftStore((s) => s.removeRecentProject);
  return (
    <div
      className={`project-card${isMissing ? " is-missing" : ""}`}
      role="button"
      tabIndex={0}
      title={project.projectPath}
      onClick={() => !isMissing && void openProjectByPath(project.projectPath)}
      onKeyDown={(event) => event.key === "Enter" && !isMissing && void openProjectByPath(project.projectPath)}
    >
      <div className="project-card__head">
        <span className="project-card__name">{project.name}</span>
        <button
          className="icon-button icon-button--xs project-card__remove"
          title="Remove from the list (the file is kept)"
          onClick={(event) => {
            event.stopPropagation();
            removeRecentProject(project.projectPath);
          }}
        >
          <X size={12} />
        </button>
      </div>
      <div className="project-card__meta">
        {isMissing ? (
          <span className="is-warning">
            <FileQuestion size={12} /> File not found
          </span>
        ) : (
          <span>
            <Database size={12} /> {describeRecentDatabase(project)}
          </span>
        )}
        <span>
          <Clock size={12} /> {relativeTime(project.modifiedAt)}
        </span>
      </div>
    </div>
  );
}

/** Start screen: create, open or resume a project. */
export function HomeScreen() {
  const recentProjects = useGraftStore((s) => s.recentProjects);
  const openProjectFromDialog = useGraftStore((s) => s.openProjectFromDialog);
  const openProjectName = useGraftStore((s) => (s.projectPath ? s.projectName : null));
  const isDirty = useGraftStore((s) => s.isDirty);
  const resumeProject = useGraftStore((s) => s.resumeProject);
  const missingProjects = useMissingProjects(recentProjects);

  const isCreating = useGraftStore((s) => s.isNewProjectOpen);
  const setCreating = useGraftStore((s) => s.setNewProjectOpen);
  const [query, setQuery] = useState("");
  const visibleProjects = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return recentProjects.filter(
      (project) =>
        !normalized ||
        project.name.toLowerCase().includes(normalized) ||
        project.projectPath.toLowerCase().includes(normalized),
    );
  }, [recentProjects, query]);

  return (
    <div className="home">
      <div className="home__content">
        <header className="home__hero">
          <div className="brand">
            <span className="brand__mark" />
            graft
          </div>
          <h1 className="home__title">Your database, mapped.</h1>
          <p className="home__subtitle">
            Lay out migrations, procedures and queries on a canvas, link them, and run them as chains.
          </p>
          <div className="home__actions">
            <button className="button button--primary button--large" onClick={() => setCreating(true)}>
              <Plus size={16} /> New project
            </button>
            <button className="button button--large" onClick={() => void openProjectFromDialog()}>
              <FolderOpen size={16} /> Open…
            </button>
            {openProjectName && (
              <button className="button button--large button--ghost" onClick={resumeProject}>
                Back to {openProjectName}
                {isDirty && <span className="unsaved-dot" />}
                <ArrowRight size={16} />
              </button>
            )}
          </div>
        </header>

        <section className="home__recents">
          <div className="home__recents-header">
            <h2 className="home__section-title">Recent projects</h2>
            {recentProjects.length > SEARCH_THRESHOLD && (
              <div className="search-field">
                <Search size={13} />
                <input placeholder="Search projects" value={query} onChange={(event) => setQuery(event.target.value)} />
              </div>
            )}
          </div>
          {recentProjects.length === 0 ? (
            <div className="home__empty">
              No project yet. Create one: Graft can start you with a small sample canvas.
            </div>
          ) : (
            <div className="project-grid">
              {visibleProjects.map((project) => (
                <ProjectCard
                  key={project.projectPath}
                  project={project}
                  isMissing={missingProjects.has(project.projectPath)}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      {isCreating && <NewProjectModal onClose={() => setCreating(false)} />}
      <Toasts />
    </div>
  );
}
