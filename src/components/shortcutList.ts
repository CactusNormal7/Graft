/**
 * Every keyboard shortcut of the app, grouped as the shortcuts sheet shows
 * them. Keys use the notation of `shortcutLabel` ("Shift+Mod+Enter").
 * Keep this list in step with the handlers: the editor keymap (SqlEditor),
 * the canvas hooks (useCanvasEditShortcuts, useBlockKeyboardNavigation) and
 * the native menu accelerators (src-tauri/src/menu.rs).
 */
export interface Shortcut {
  keys: string;
  action: string;
}

export interface ShortcutGroup {
  title: string;
  shortcuts: Shortcut[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Run",
    shortcuts: [
      { keys: "Mod+Enter", action: "Run the block, or only the selected SQL" },
      { keys: "Shift+Mod+Enter", action: "Run the block and every block linked after it" },
      { keys: "Shift+Mod+R", action: "Run all blocks of the page" },
    ],
  },
  {
    title: "Editor",
    shortcuts: [
      { keys: "Shift+Alt+F", action: "Format the SQL" },
      { keys: "Mod+/", action: "Comment or uncomment the line" },
      { keys: "Mod+F", action: "Find in the block" },
      { keys: "Mod+Click", action: "Go to the block that creates a table" },
      { keys: "Esc", action: "Leave the editor and select its block" },
    ],
  },
  {
    title: "Navigation",
    shortcuts: [
      { keys: "Scroll", action: "Move around (Shift: sideways)" },
      { keys: "Space+Drag", action: "Move around, even from a block (or middle button)" },
      { keys: "Mod+Scroll", action: "Zoom under the pointer (or pinch)" },
      { keys: "Mod+=", action: "Zoom in" },
      { keys: "Mod+-", action: "Zoom out" },
      { keys: "Mod+0", action: "Fit to screen" },
      { keys: "F", action: "Center the selected block (on the canvas)" },
      { keys: "Mod+J", action: "Center the block, even while typing" },
      { keys: "Alt+↓", action: "Go to the next block" },
      { keys: "Alt+↑", action: "Go to the previous block" },
    ],
  },
  {
    title: "Canvas",
    shortcuts: [
      { keys: "Enter", action: "Edit the selected block" },
      { keys: "Shift+Mod+N", action: "New query block" },
      { keys: "Mod+C", action: "Copy the selection" },
      { keys: "Mod+X", action: "Cut the selection" },
      { keys: "Mod+V", action: "Paste blocks, here or on another page" },
      { keys: "Mod+Z", action: "Undo a canvas change" },
      { keys: "Shift+Mod+Z", action: "Redo a canvas change" },
      { keys: "Del", action: "Delete the selection" },
    ],
  },
  {
    title: "Project",
    shortcuts: [
      { keys: "Mod+B", action: "Show or hide the sidebar" },
      { keys: "Mod+K", action: "Search blocks, favorites and commands" },
      { keys: "Shift+Mod+H", action: "Replace in all blocks" },
      { keys: "Mod+S", action: "Save" },
      { keys: "Mod+,", action: "Project settings" },
      { keys: "Mod+N", action: "New project" },
      { keys: "Mod+O", action: "Open a project" },
      { keys: "?", action: "Show these shortcuts (on the canvas)" },
    ],
  },
];
