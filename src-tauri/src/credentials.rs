//! Database passwords, kept in the operating system's keychain (macOS
//! Keychain, Windows Credential Manager) rather than in the `.graft` file,
//! which is plain JSON meant to be committed and shared.
//!
//! The project file only stores a `credential_id`; the password is looked up
//! by the backend when it connects and never travels back to the webview.

/// Keychain "service" under which every Graft password is filed.
const KEYCHAIN_SERVICE: &str = "dev.graft.database";

fn entry(credential_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, credential_id)
        .map_err(|error| format!("keychain unavailable: {error}"))
}

/// The stored password, or `None` when nothing was saved under this id.
pub fn read_password(credential_id: &str) -> Result<Option<String>, String> {
    match entry(credential_id)?.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!(
            "could not read the password from the keychain: {error}"
        )),
    }
}

/// Save (or replace) the password of a connection.
#[tauri::command]
pub fn save_password(credential_id: String, password: String) -> Result<(), String> {
    entry(&credential_id)?
        .set_password(&password)
        .map_err(|error| format!("could not save the password in the keychain: {error}"))
}

/// Forget the password of a connection. Forgetting a missing one is fine.
#[tauri::command]
pub fn delete_password(credential_id: String) -> Result<(), String> {
    match entry(&credential_id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!(
            "could not remove the password from the keychain: {error}"
        )),
    }
}

/// Whether a password is saved for this connection (the settings form shows
/// "saved" instead of asking again).
#[tauri::command]
pub fn has_password(credential_id: String) -> Result<bool, String> {
    read_password(&credential_id).map(|password| password.is_some())
}
