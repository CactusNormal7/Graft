//! Live bridge between `graft-mcp` and the running app, so a block Claude
//! writes shows up on the open canvas at once instead of at the next window
//! focus.
//!
//! While the app runs it listens on 127.0.0.1 (a random port) and writes
//! `<user data dir>/Graft/bridge.json` = { port, token }, readable by the user
//! only. After writing a project file, `graft-mcp` sends one JSON line
//! { token, project }; the app answers `ok` and re-reads its open project
//! file itself, merging what changed. Only "this file changed" travels on the
//! socket, and the token keeps other local programs from poking the app. No
//! app running: nothing listens, and `notify` returns false.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

use crate::notebook::write_atomic;

/// Event the webview receives, with the changed project's path.
const PROJECT_CHANGED_EVENT: &str = "bridge-project-changed";
/// Past this, a client or an app that has not answered is not there.
const EXCHANGE_TIMEOUT: Duration = Duration::from_millis(500);
/// Longest message accepted: a path and a token.
const MAX_MESSAGE_BYTES: u64 = 64 * 1024;
const TOKEN_BYTES: usize = 32;
const ACCEPTED: &str = "ok";
const REFUSED: &str = "denied";

#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct BridgeInfo {
    port: u16,
    token: String,
}

#[derive(Serialize, Deserialize)]
struct Message {
    token: String,
    /// The project file graft-mcp just wrote.
    project: String,
}

/// What `stop` needs to remove the bridge file.
struct BridgeState {
    file: PathBuf,
    token: String,
}

pub fn default_path() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("Graft").join("bridge.json"))
}

/// Start listening for the app's lifetime. A failure only turns live
/// updates off (the app still checks its file on focus): it is logged.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let Some(file) = default_path() else {
        eprintln!("Live bridge off: no user data directory.");
        return;
    };
    let token = match new_token() {
        Ok(token) => token,
        Err(error) => return eprintln!("Live bridge off: {error}"),
    };
    app.manage(BridgeState {
        file: file.clone(),
        token: token.clone(),
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let emit_change = move |project: String| {
            if let Err(error) = app.emit(PROJECT_CHANGED_EVENT, project) {
                eprintln!("Live bridge: {error}");
            }
        };
        if let Err(error) = listen(&file, token, emit_change).await {
            eprintln!("Live bridge off: {error}");
        }
    });
}

/// Remove the bridge file when the app exits, if it is still ours (another
/// instance of the app may have replaced it).
pub fn stop<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<BridgeState>() {
        remove_info(&state.file, &state.token);
    }
}

/// Tell the running app that `project` changed; false when no app listens
/// (or it refused). Never waits longer than `EXCHANGE_TIMEOUT`.
pub async fn notify(info_file: &Path, project: &Path) -> bool {
    let Some(info) = read_info(info_file) else {
        return false;
    };
    let message = Message {
        token: info.token,
        project: project.to_string_lossy().into_owned(),
    };
    let exchange = async {
        let mut stream = TcpStream::connect(("127.0.0.1", info.port)).await.ok()?;
        let line = serde_json::to_string(&message).ok()? + "\n";
        stream.write_all(line.as_bytes()).await.ok()?;
        let mut reply = String::new();
        BufReader::new(stream).read_line(&mut reply).await.ok()?;
        Some(reply.trim() == ACCEPTED)
    };
    tokio::time::timeout(EXCHANGE_TIMEOUT, exchange)
        .await
        .ok()
        .flatten()
        .unwrap_or(false)
}

async fn listen<F>(file: &Path, token: String, on_change: F) -> Result<(), String>
where
    F: Fn(String) + Send + Sync + 'static,
{
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    write_info(
        file,
        &BridgeInfo {
            port,
            token: token.clone(),
        },
    )?;
    serve(listener, token, on_change).await;
    Ok(())
}

/// Answer every connection on `listener`, calling `on_change` for each
/// message that carries `token`.
async fn serve<F>(listener: TcpListener, token: String, on_change: F)
where
    F: Fn(String) + Send + Sync + 'static,
{
    let on_change = Arc::new(on_change);
    let token = Arc::new(token);
    while let Ok((stream, _)) = listener.accept().await {
        let (token, on_change) = (token.clone(), on_change.clone());
        tokio::spawn(async move { answer(stream, &token, &*on_change).await });
    }
}

async fn answer(stream: TcpStream, token: &str, on_change: &(dyn Fn(String) + Send + Sync)) {
    let (reader, mut writer) = stream.into_split();
    let mut line = String::new();
    let mut limited_reader = BufReader::new(reader.take(MAX_MESSAGE_BYTES));
    let read = limited_reader.read_line(&mut line);
    let is_read = matches!(
        tokio::time::timeout(EXCHANGE_TIMEOUT, read).await,
        Ok(Ok(_))
    );
    let reply = match serde_json::from_str::<Message>(line.trim()) {
        Ok(message) if is_read && tokens_match(&message.token, token) => {
            on_change(message.project);
            ACCEPTED
        }
        _ => REFUSED,
    };
    // The client may already be gone: nothing to do about it.
    let _ = writer.write_all(format!("{reply}\n").as_bytes()).await;
}

/// A fresh random token (hex), from the OS random source.
pub(crate) fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::getrandom(&mut bytes).map_err(|error| format!("no random source: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Compare without stopping at the first difference.
fn tokens_match(given: &str, expected: &str) -> bool {
    given.len() == expected.len()
        && given
            .bytes()
            .zip(expected.bytes())
            .fold(0u8, |difference, (first, second)| {
                difference | (first ^ second)
            })
            == 0
}

/// Write the bridge file, readable by its owner only on Unix (the user's
/// profile already protects it on Windows).
fn write_info(file: &Path, info: &BridgeInfo) -> Result<(), String> {
    if let Some(directory) = file.parent() {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    let json = serde_json::to_string(info).map_err(|error| error.to_string())?;
    write_atomic(file, &json).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(file, fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn read_info(file: &Path) -> Option<BridgeInfo> {
    serde_json::from_str(&fs::read_to_string(file).ok()?).ok()
}

fn remove_info(file: &Path, token: &str) {
    if read_info(file).is_some_and(|info| info.token == token) {
        // Already gone is fine: there is nothing left to clean.
        let _ = fs::remove_file(file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[tokio::test]
    async fn tells_the_running_app_and_only_with_its_token() {
        let directory = std::env::temp_dir().join(format!("graft-bridge-{}", std::process::id()));
        let file = directory.join("bridge.json");
        let project = Path::new("/p/a.graft");
        assert!(!notify(&file, project).await, "no app running");

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = new_token().unwrap();
        assert_eq!(token.len(), TOKEN_BYTES * 2);
        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = received.clone();
        tokio::spawn(serve(listener, token.clone(), move |project| {
            sink.lock().unwrap().push(project)
        }));
        write_info(
            &file,
            &BridgeInfo {
                port,
                token: token.clone(),
            },
        )
        .unwrap();

        assert!(notify(&file, project).await);
        assert_eq!(*received.lock().unwrap(), ["/p/a.graft"]);

        write_info(
            &file,
            &BridgeInfo {
                port,
                token: "forged".into(),
            },
        )
        .unwrap();
        assert!(!notify(&file, project).await, "a wrong token is refused");
        assert_eq!(received.lock().unwrap().len(), 1);

        remove_info(&file, &token);
        assert!(file.exists(), "not ours any more: left alone");
        remove_info(&file, "forged");
        assert!(!file.exists());
        fs::remove_dir_all(&directory).ok();
    }
}
