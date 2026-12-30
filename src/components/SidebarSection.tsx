import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

const ICON_SIZE = 13;

/** A collapsible part of the left panel. */
export function SidebarSection({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(true);
  return (
    <section className={`sidebar-section${isOpen ? " is-open" : ""}`}>
      <header className="sidebar-section__header">
        <button className="sidebar-section__toggle" onClick={() => setOpen(!isOpen)}>
          {isOpen ? <ChevronDown size={ICON_SIZE} /> : <ChevronRight size={ICON_SIZE} />}
          <span>{title}</span>
          {count !== undefined && <span className="sidebar-section__count">{count}</span>}
        </button>
        {action}
      </header>
      {isOpen && <div className="sidebar-section__body">{children}</div>}
    </section>
  );
}
