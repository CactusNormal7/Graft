/** Transient interface state: notifications, open panels, display toggles. */
import type { SliceCreator } from "../graftState";

export type ToastTone = "info" | "success" | "error";

export interface Toast {
  id: number;
  tone: ToastTone;
  message: string;
  /** Secondary line, e.g. the raw error returned by the backend. */
  detail?: string;
}

export interface UiSlice {
  toasts: Toast[];
  notify: (tone: ToastTone, message: string, detail?: string) => void;
  dismissToast: (id: number) => void;

  isPaletteOpen: boolean;
  /** Open (with `query` already typed) or close the command palette. */
  setPaletteOpen: (isOpen: boolean, query?: string) => void;
  /** What the palette's search field starts with when it opens. */
  paletteInitialQuery: string;

  isProjectSettingsOpen: boolean;
  setProjectSettingsOpen: (isOpen: boolean) => void;

  /** Find and replace across the SQL of every block. */
  isReplaceInBlocksOpen: boolean;
  setReplaceInBlocksOpen: (isOpen: boolean) => void;
  isShortcutsOpen: boolean;
  setShortcutsOpen: (isOpen: boolean) => void;

  /** The new-project modal, opened from the home screen or File > New Project. */
  isNewProjectOpen: boolean;
  setNewProjectOpen: (isOpen: boolean) => void;

  isSidebarVisible: boolean;
  toggleSidebar: () => void;

  /** Flow link whose caption is being edited inline, if any. */
  editingLinkId: string | null;
  setEditingLinkId: (id: string | null) => void;

  /** Show the links derived from the SQL (block B uses a table block A creates). */
  showDependencyLinks: boolean;
  toggleDependencyLinks: () => void;

  /** Save the project on its own shortly after each change. */
  isAutoSaveEnabled: boolean;
  toggleAutoSave: () => void;

  /** Tag the sidebar's block list is narrowed to, if any. */
  blockTagFilter: string | null;
  /** Narrow the sidebar's block list to `tag` (null shows every block), showing the sidebar. */
  filterBlocksByTag: (tag: string | null) => void;
}

const TOAST_DURATION_MS = { info: 3500, success: 3500, error: 8000 } as const;
const PREFERENCES_KEY = "graft.preferences";

interface Preferences {
  showDependencyLinks: boolean;
  isSidebarVisible: boolean;
  isAutoSaveEnabled: boolean;
}

function loadPreferences(): Preferences {
  const defaults: Preferences = { showDependencyLinks: true, isSidebarVisible: true, isAutoSaveEnabled: true };
  try {
    const stored = localStorage.getItem(PREFERENCES_KEY);
    return stored ? { ...defaults, ...(JSON.parse(stored) as Partial<Preferences>) } : defaults;
  } catch {
    // Unreadable preferences are not worth bothering the user about.
    return defaults;
  }
}

function savePreferences({ showDependencyLinks, isSidebarVisible, isAutoSaveEnabled }: Preferences) {
  const preferences: Preferences = { showDependencyLinks, isSidebarVisible, isAutoSaveEnabled };
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Storage full or unavailable: the toggle still works for this session.
  }
}

let toastSequence = 0;
const initialPreferences = loadPreferences();

export const createUiSlice: SliceCreator<UiSlice> = (set, get) => ({
  toasts: [],

  notify: (tone, message, detail) => {
    toastSequence += 1;
    const toast: Toast = { id: toastSequence, tone, message, ...(detail ? { detail } : {}) };
    set({ toasts: [...get().toasts, toast] });
    setTimeout(() => get().dismissToast(toast.id), TOAST_DURATION_MS[tone]);
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((toast) => toast.id !== id) }),

  isPaletteOpen: false,
  setPaletteOpen: (isOpen, query = "") => set({ isPaletteOpen: isOpen, paletteInitialQuery: query }),
  paletteInitialQuery: "",

  isProjectSettingsOpen: false,
  setProjectSettingsOpen: (isOpen) => set({ isProjectSettingsOpen: isOpen }),

  isReplaceInBlocksOpen: false,
  setReplaceInBlocksOpen: (isOpen) => set({ isReplaceInBlocksOpen: isOpen }),
  isShortcutsOpen: false,
  setShortcutsOpen: (isOpen) => set({ isShortcutsOpen: isOpen }),

  isNewProjectOpen: false,
  setNewProjectOpen: (isOpen) => set({ isNewProjectOpen: isOpen }),

  isSidebarVisible: initialPreferences.isSidebarVisible,
  toggleSidebar: () => {
    set({ isSidebarVisible: !get().isSidebarVisible });
    savePreferences(get());
  },

  editingLinkId: null,
  setEditingLinkId: (id) => set({ editingLinkId: id }),

  showDependencyLinks: initialPreferences.showDependencyLinks,
  toggleDependencyLinks: () => {
    set({ showDependencyLinks: !get().showDependencyLinks });
    savePreferences(get());
  },

  isAutoSaveEnabled: initialPreferences.isAutoSaveEnabled,
  toggleAutoSave: () => {
    set({ isAutoSaveEnabled: !get().isAutoSaveEnabled });
    savePreferences(get());
  },

  blockTagFilter: null,
  filterBlocksByTag: (tag) => {
    if (tag !== null && !get().isSidebarVisible) get().toggleSidebar();
    set({ blockTagFilter: tag });
  },
});
