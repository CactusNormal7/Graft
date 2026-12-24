//! Native menu bar (File / Edit / View / Block / Window, plus the application
//! menu on macOS).
//!
//! Graft's own items carry an id such as `file.save`; choosing one (or its
//! keyboard shortcut) emits a `menu-command` event with that id, and the
//! frontend runs the matching action (see `src/menuCommands.ts`). The system
//! items (copy, minimize, quit…) are handled by the OS.

use tauri::menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder, MenuItemKind, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Runtime};

/// Event the frontend listens to; its payload is the item id.
pub const MENU_COMMAND_EVENT: &str = "menu-command";

/// A Graft menu item: id sent to the frontend, label, optional shortcut.
struct Command {
    id: &'static str,
    label: &'static str,
    accelerator: Option<&'static str>,
}

const fn command(
    id: &'static str,
    label: &'static str,
    accelerator: Option<&'static str>,
) -> Command {
    Command {
        id,
        label,
        accelerator,
    }
}

// Shortcuts the block editor already uses (Mod+Enter, Shift+Mod+Enter, Mod+I…)
// are deliberately not taken here: a menu accelerator wins over the webview.
const NEW_PROJECT: Command = command("file.new_project", "New Project…", Some("CmdOrCtrl+N"));
const OPEN_PROJECT: Command = command("file.open_project", "Open…", Some("CmdOrCtrl+O"));
const SAVE_PROJECT: Command = command("file.save_project", "Save", Some("CmdOrCtrl+S"));
const IMPORT_FILE: Command = command("file.import", "Import .sql, .csv or .json…", None);
const IMPORT_MIGRATIONS: Command =
    command("file.import_migrations", "Import Migrations Folder…", None);
const EXPORT_PAGE_SQL: Command = command("file.export_page_sql", "Export Page as SQL…", None);
const EXPORT_PAGE_MARKDOWN: Command = command(
    "file.export_page_markdown",
    "Export Page as Markdown…",
    None,
);
const EXPORT_PAGE_HTML: Command = command("file.export_page_html", "Export Page as HTML…", None);
const EXPORT_MIGRATIONS: Command = command(
    "file.export_migrations",
    "Export Migrations as Files…",
    None,
);
const PROJECT_SETTINGS: Command = command(
    "file.project_settings",
    "Project Settings…",
    Some("CmdOrCtrl+,"),
);
const CLOSE_PROJECT: Command = command("file.close_project", "Close Project", None);
const COMMAND_PALETTE: Command = command(
    "edit.command_palette",
    "Command Palette…",
    Some("CmdOrCtrl+K"),
);
const REPLACE_IN_BLOCKS: Command = command(
    "edit.replace_in_blocks",
    "Replace in All Blocks…",
    Some("CmdOrCtrl+Shift+H"),
);
const ZOOM_IN: Command = command("view.zoom_in", "Zoom In", Some("CmdOrCtrl+="));
const ZOOM_OUT: Command = command("view.zoom_out", "Zoom Out", Some("CmdOrCtrl+-"));
const FIT_TO_SCREEN: Command = command("view.fit_to_screen", "Fit to Screen", Some("CmdOrCtrl+0"));
const CENTER_BLOCK: Command = command("view.center_block", "Center Block", Some("CmdOrCtrl+J"));
const TOGGLE_SIDEBAR: Command = command(
    "view.toggle_sidebar",
    "Show / Hide Sidebar",
    Some("CmdOrCtrl+B"),
);
const TOGGLE_DEPENDENCIES: Command = command(
    "view.toggle_dependencies",
    "Show / Hide Detected Dependencies",
    None,
);
const NEW_QUERY_BLOCK: Command = command(
    "block.new_query",
    "New Query Block",
    Some("CmdOrCtrl+Shift+N"),
);
const NEW_ZONE: Command = command("block.new_zone", "New Zone", None);
const NEW_NOTE: Command = command("block.new_note", "New Note", None);
const SCHEMA_DIAGRAM: Command = command("block.schema_diagram", "Draw Schema Diagram", None);
const SCHEMA_DUMP: Command = command("block.schema_dump", "Open Schema as SQL", None);
const RESET_SESSION: Command = command("block.reset_session", "Reset Database Session", None);
const CANCEL_QUERY: Command = command("block.cancel_query", "Cancel Running Query", None);
const KEYBOARD_SHORTCUTS: Command = command("help.keyboard_shortcuts", "Keyboard Shortcuts", None);
const INSTALL_IN_CLAUDE_DESKTOP: Command = command(
    "help.install_claude_desktop",
    "Install in Claude Desktop…",
    None,
);
const RUN_ALL: Command = command("block.run_all", "Run All Blocks", Some("CmdOrCtrl+Shift+R"));
const RUN_PENDING_MIGRATIONS: Command = command(
    "block.run_pending_migrations",
    "Run Pending Migrations",
    None,
);

/// Commands that work without an open project; every other Graft item acts
/// on the canvas and is greyed out on the home screen.
const ALWAYS_AVAILABLE: [&str; 4] = [
    NEW_PROJECT.id,
    OPEN_PROJECT.id,
    KEYBOARD_SHORTCUTS.id,
    INSTALL_IN_CLAUDE_DESKTOP.id,
];

/// Grey out (or enable again) the items that need an open project. System
/// items (copy, minimize, quit…) are never touched.
#[tauri::command]
pub fn set_project_commands_enabled<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<(), String> {
    let Some(menu_bar) = app.menu() else {
        return Ok(());
    };
    for top_level in menu_bar.items().map_err(|error| error.to_string())? {
        let MenuItemKind::Submenu(submenu) = top_level else {
            continue;
        };
        for entry in submenu.items().map_err(|error| error.to_string())? {
            let MenuItemKind::MenuItem(graft_item) = entry else {
                continue;
            };
            if ALWAYS_AVAILABLE.contains(&graft_item.id().as_ref()) {
                continue;
            }
            graft_item
                .set_enabled(enabled)
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn item<R: Runtime>(app: &AppHandle<R>, command: &Command) -> tauri::Result<MenuItem<R>> {
    let builder = MenuItemBuilder::with_id(command.id, command.label);
    match command.accelerator {
        Some(accelerator) => builder.accelerator(accelerator).build(app),
        None => builder.build(app),
    }
}

/// Build the whole menu bar for the current platform.
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let file_menu = {
        let menu = SubmenuBuilder::new(app, "File")
            .item(&item(app, &NEW_PROJECT)?)
            .item(&item(app, &OPEN_PROJECT)?)
            .separator()
            .item(&item(app, &SAVE_PROJECT)?)
            .item(&item(app, &IMPORT_FILE)?)
            .item(&item(app, &IMPORT_MIGRATIONS)?)
            .item(&item(app, &EXPORT_PAGE_SQL)?)
            .item(&item(app, &EXPORT_PAGE_MARKDOWN)?)
            .item(&item(app, &EXPORT_PAGE_HTML)?)
            .item(&item(app, &EXPORT_MIGRATIONS)?)
            .separator()
            .item(&item(app, &PROJECT_SETTINGS)?)
            .item(&item(app, &CLOSE_PROJECT)?);
        // On macOS, Quit lives in the application menu.
        if cfg!(target_os = "macos") {
            menu.build()?
        } else {
            menu.separator().quit().build()?
        }
    };

    let edit_menu = {
        let menu = SubmenuBuilder::new(app, "Edit");
        // WKWebView only gets copy/paste/undo shortcuts through these
        // standard items. Windows' webview handles them by itself.
        let menu = if cfg!(target_os = "macos") {
            menu.undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .separator()
        } else {
            menu
        };
        menu.item(&item(app, &COMMAND_PALETTE)?)
            .item(&item(app, &REPLACE_IN_BLOCKS)?)
            .build()?
    };

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&item(app, &ZOOM_IN)?)
        .item(&item(app, &ZOOM_OUT)?)
        .item(&item(app, &FIT_TO_SCREEN)?)
        .item(&item(app, &CENTER_BLOCK)?)
        .separator()
        .item(&item(app, &TOGGLE_SIDEBAR)?)
        .item(&item(app, &TOGGLE_DEPENDENCIES)?)
        .build()?;

    let block_menu = SubmenuBuilder::new(app, "Block")
        .item(&item(app, &NEW_QUERY_BLOCK)?)
        .item(&item(app, &NEW_ZONE)?)
        .item(&item(app, &NEW_NOTE)?)
        .item(&item(app, &SCHEMA_DIAGRAM)?)
        .item(&item(app, &SCHEMA_DUMP)?)
        .separator()
        .item(&item(app, &RUN_ALL)?)
        .item(&item(app, &RUN_PENDING_MIGRATIONS)?)
        .item(&item(app, &CANCEL_QUERY)?)
        .item(&item(app, &RESET_SESSION)?)
        .build()?;

    let window_menu = {
        let menu = SubmenuBuilder::new(app, "Window").minimize().maximize();
        if cfg!(target_os = "macos") {
            menu.fullscreen().separator().bring_all_to_front().build()?
        } else {
            menu.separator().close_window().build()?
        }
    };

    let help_menu = SubmenuBuilder::new(app, "Help")
        .item(&item(app, &KEYBOARD_SHORTCUTS)?)
        .separator()
        .item(&item(app, &INSTALL_IN_CLAUDE_DESKTOP)?)
        .build()?;

    let mut menu_bar = MenuBuilder::new(app);
    if cfg!(target_os = "macos") {
        let app_menu = SubmenuBuilder::new(app, "Graft")
            .about(None)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        menu_bar = menu_bar.item(&app_menu);
    }
    menu_bar
        .items(&[
            &file_menu,
            &edit_menu,
            &view_menu,
            &block_menu,
            &window_menu,
            &help_menu,
        ])
        .build()
}

/// Forward a Graft menu item to the frontend. System items never reach here
/// with one of our ids, so anything else is ignored.
pub fn forward_to_frontend<R: Runtime>(app: &AppHandle<R>, item_id: &str) {
    if !is_graft_command(item_id) {
        return;
    }
    if let Err(error) = app.emit(MENU_COMMAND_EVENT, item_id) {
        eprintln!("graft: could not forward menu command {item_id}: {error}");
    }
}

fn is_graft_command(item_id: &str) -> bool {
    ["file.", "edit.", "view.", "block.", "help."]
        .iter()
        .any(|prefix| item_id.starts_with(prefix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_graft_commands_only() {
        assert!(is_graft_command(SAVE_PROJECT.id));
        assert!(is_graft_command(RUN_ALL.id));
        assert!(!is_graft_command("quit"));
    }
}
