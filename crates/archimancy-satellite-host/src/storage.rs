//! `host-storage`: a key-value store the host keeps for the guest.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;

pub trait StorageBackend: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, String>;
    fn set(&self, key: &str, value: &[u8]) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<bool, String>;
    /// Keys starting with `prefix`, in order.
    fn list(&self, prefix: &str) -> Result<Vec<String>, String>;
}

type Entries = BTreeMap<String, Vec<u8>>;

fn lock(entries: &Mutex<Entries>) -> Result<MutexGuard<'_, Entries>, String> {
    entries
        .lock()
        .map_err(|_| "STORAGE_UNAVAILABLE: lock poisoned".to_string())
}

fn keys_with_prefix(entries: &Entries, prefix: &str) -> Vec<String> {
    entries
        .range(prefix.to_string()..)
        .take_while(|(key, _)| key.starts_with(prefix))
        .map(|(key, _)| key.clone())
        .collect()
}

#[derive(Debug, Default)]
pub struct InMemoryStorage {
    entries: Mutex<Entries>,
}

impl StorageBackend for InMemoryStorage {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(lock(&self.entries)?.get(key).cloned())
    }

    fn set(&self, key: &str, value: &[u8]) -> Result<(), String> {
        lock(&self.entries)?.insert(key.to_string(), value.to_vec());
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<bool, String> {
        Ok(lock(&self.entries)?.remove(key).is_some())
    }

    fn list(&self, prefix: &str) -> Result<Vec<String>, String> {
        Ok(keys_with_prefix(&*lock(&self.entries)?, prefix))
    }
}

/// All entries in one JSON file (values base64), rewritten atomically on
/// every change. A change that fails to persist is not applied.
#[derive(Debug)]
pub struct FileStorage {
    path: PathBuf,
    entries: Mutex<Entries>,
}

impl FileStorage {
    pub fn open(path: impl Into<PathBuf>) -> Result<Self, String> {
        let path = path.into();
        let entries = match fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str::<BTreeMap<String, String>>(&raw)
                .map_err(|error| format!("STORAGE_CORRUPT: {error}"))?
                .into_iter()
                .map(|(key, encoded)| {
                    STANDARD
                        .decode(encoded)
                        .map(|value| (key, value))
                        .map_err(|error| format!("STORAGE_CORRUPT: {error}"))
                })
                .collect::<Result<Entries, String>>()?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Entries::new(),
            Err(error) => return Err(format!("STORAGE_OPEN_FAILED: {error}")),
        };
        Ok(Self {
            path,
            entries: Mutex::new(entries),
        })
    }

    fn persist(&self, entries: &Entries) -> Result<(), String> {
        let failed = |error: std::io::Error| format!("STORAGE_WRITE_FAILED: {error}");
        let encoded: BTreeMap<&str, String> = entries
            .iter()
            .map(|(key, value)| (key.as_str(), STANDARD.encode(value)))
            .collect();
        let text = serde_json::to_string(&encoded)
            .map_err(|error| format!("STORAGE_WRITE_FAILED: {error}"))?;
        if let Some(parent) = self.path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent).map_err(failed)?;
        }
        let temporary = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let written = options.open(&temporary).and_then(|mut file| {
            file.write_all(text.as_bytes())?;
            file.sync_all()
        });
        if let Err(error) = written.and_then(|()| fs::rename(&temporary, &self.path)) {
            let _ = fs::remove_file(&temporary);
            return Err(failed(error));
        }
        Ok(())
    }

    fn update(&self, change: impl FnOnce(&mut Entries) -> bool) -> Result<bool, String> {
        let mut entries = lock(&self.entries)?;
        let mut next = entries.clone();
        let changed = change(&mut next);
        if changed {
            self.persist(&next)?;
            *entries = next;
        }
        Ok(changed)
    }
}

impl StorageBackend for FileStorage {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(lock(&self.entries)?.get(key).cloned())
    }

    fn set(&self, key: &str, value: &[u8]) -> Result<(), String> {
        self.update(|entries| {
            entries.insert(key.to_string(), value.to_vec());
            true
        })
        .map(|_| ())
    }

    fn delete(&self, key: &str) -> Result<bool, String> {
        self.update(|entries| entries.remove(key).is_some())
    }

    fn list(&self, prefix: &str) -> Result<Vec<String>, String> {
        Ok(keys_with_prefix(&*lock(&self.entries)?, prefix))
    }
}
