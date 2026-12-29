//! One writer at a time among the app and every `graft-mcp`: a `.graft` file
//! is read, changed and written back, and two of them doing so at once would
//! drop what the other wrote. The lock is a file of its own in the user data
//! directory, never beside the project; the system releases it when its
//! holder exits, however it does.

use std::fs::{self, File, TryLockError};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Far longer than writing a project takes: past it, something is stuck.
const PATIENCE: Duration = Duration::from_secs(10);
const RETRY_INTERVAL: Duration = Duration::from_millis(5);

/// Held until dropped.
pub struct FileLock {
    _file: File,
}

fn default_path() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("Graft").join("files.lock"))
}

/// Wait for the turn to change Graft's files.
pub fn lock_files() -> Result<FileLock, String> {
    let path = default_path().ok_or("No user data directory to keep a lock in.")?;
    lock(&path, PATIENCE)
}

fn lock(path: &Path, patience: Duration) -> Result<FileLock, String> {
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    let deadline = Instant::now() + patience;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(FileLock { _file: file }),
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(RETRY_INTERVAL);
            }
            Err(TryLockError::WouldBlock) => {
                return Err("another Graft program has been writing for too long".into())
            }
            Err(TryLockError::Error(error)) => return Err(format!("{}: {error}", path.display())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lets_one_holder_in_at_a_time() {
        let path = std::env::temp_dir().join(format!("graft-lock-{}", std::process::id()));
        let held = lock(&path, Duration::ZERO).unwrap();
        assert!(lock(&path, Duration::from_millis(20)).is_err());
        drop(held);
        assert!(lock(&path, Duration::ZERO).is_ok());
        fs::remove_file(path).ok();
    }
}
