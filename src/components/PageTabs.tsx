import { useEffect, useRef, useState } from "react";
import { useGraftStore } from "../store/useGraftStore";
import { Plus } from "lucide-react";
import { NavigationHints } from "../canvas/NavigationHints";
import { ContextMenu, type MenuAction } from "./ui/ContextMenu";

/**
 * Excel-like sheet tabs at the bottom of the canvas. Each tab is a page with
 * its own nodes/edges. Click to switch, double-click to rename, right-click for
 * a menu (rename / duplicate / delete), and "+" adds a page.
 */
export function PageTabs() {
  const pages = useGraftStore((s) => s.pages);
  const activePageId = useGraftStore((s) => s.activePageId);
  const switchPage = useGraftStore((s) => s.switchPage);
  const addPage = useGraftStore((s) => s.addPage);
  const renamePage = useGraftStore((s) => s.renamePage);
  const deletePage = useGraftStore((s) => s.deletePage);
  const duplicatePage = useGraftStore((s) => s.duplicatePage);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<
    { x: number; y: number; actions: MenuAction[] } | null
  >(null);

  const activeTabRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activePageId]);

  /** A mouse wheel only turns vertically: it scrolls the tabs sideways. */
  const scrollTabs = (event: React.WheelEvent<HTMLElement>) => {
    if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
  };

  const startRename = (id: string, name: string) => {
    setDraft(name);
    setEditingId(id);
  };
  const commit = (id: string) => {
    renamePage(id, draft);
    setEditingId(null);
  };

  const openMenu = (e: React.MouseEvent, id: string, name: string) => {
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      actions: [
        { label: "Rename", onClick: () => startRename(id, name) },
        { label: "Duplicate", onClick: () => duplicatePage(id) },
        {
          label: "Delete page",
          onClick: () => deletePage(id),
          danger: true,
          disabled: pages.length <= 1,
        },
      ],
    });
  };

  return (
    <div className="page-tabs">
      <div className="page-tabs__list" onWheel={scrollTabs}>
        {pages.map((p) => {
          const active = p.id === activePageId;
          return editingId === p.id ? (
            <input
              key={p.id}
              autoFocus
              className="page-tabs__input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => commit(p.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commit(p.id);
                if (e.key === "Escape") setEditingId(null);
              }}
            />
          ) : (
            <button
              key={p.id}
              ref={active ? activeTabRef : undefined}
              className={`page-tabs__tab${active ? " is-active" : ""}`}
              onClick={() => switchPage(p.id)}
              onDoubleClick={() => startRename(p.id, p.name)}
              onContextMenu={(e) => openMenu(e, p.id, p.name)}
              title={p.name}
            >
              {p.name}
            </button>
          );
        })}
      </div>
      <button className="page-tabs__add" onClick={addPage} title="Add page">
        <Plus size={14} />
      </button>
      <NavigationHints />

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          actions={menu.actions}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
