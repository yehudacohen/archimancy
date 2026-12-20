//! `host-keyring`: credentials by reference. A shell injects the OS keychain;
//! headless hosts use [`FileKeyring`], the same layout as
//! `createFileCredentialStore` in `@archimancy/runtime-satellite`.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::Mutex;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

pub trait KeyringBackend: Send + Sync {
    fn get(&self, reference: &str) -> Result<Option<String>, String>;
    fn set(&self, reference: &str, value: &str) -> Result<(), String>;
    fn delete(&self, reference: &str) -> Result<bool, String>;
}

/// The rule of `assertApplicationCredentialReference` in `@archimancy/archimancy`:
/// `^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$` and no `..`.
pub fn validate_credential_reference(reference: &str) -> Result<(), String> {
    let mut chars = reference.chars();
    let valid = chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && reference.len() <= 200
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | '-'))
        && !reference.contains("..");
    if valid {
        Ok(())
    } else {
        Err(format!(
            "KEYRING_INVALID_REFERENCE: {reference:?} is not a credential reference"
        ))
    }
}

#[derive(Debug, Default)]
pub struct InMemoryKeyring {
    entries: Mutex<BTreeMap<String, String>>,
}

impl InMemoryKeyring {
    fn entries(&self) -> Result<std::sync::MutexGuard<'_, BTreeMap<String, String>>, String> {
        self.entries
            .lock()
            .map_err(|_| "KEYRING_UNAVAILABLE: lock poisoned".to_string())
    }
}

impl KeyringBackend for InMemoryKeyring {
    fn get(&self, reference: &str) -> Result<Option<String>, String> {
        validate_credential_reference(reference)?;
        Ok(self.entries()?.get(reference).cloned())
    }

    fn set(&self, reference: &str, value: &str) -> Result<(), String> {
        validate_credential_reference(reference)?;
        self.entries()?
            .insert(reference.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, reference: &str) -> Result<bool, String> {
        validate_credential_reference(reference)?;
        Ok(self.entries()?.remove(reference).is_some())
    }
}

/// One file per reference, named by the reference's base64url, in a 0700
/// directory; files are 0600 and written atomically. `read_only` suits a
/// `systemd-creds` or mounted secret directory.
#[derive(Debug, Clone)]
pub struct FileKeyring {
    directory: PathBuf,
    read_only: bool,
}

impl FileKeyring {
    pub fn new(directory: impl Into<PathBuf>, read_only: bool) -> Self {
        Self {
            directory: directory.into(),
            read_only,
        }
    }

    fn path(&self, reference: &str) -> Result<PathBuf, String> {
        validate_credential_reference(reference)?;
        Ok(self.directory.join(URL_SAFE_NO_PAD.encode(reference)))
    }

    fn writable(&self) -> Result<(), String> {
        if self.read_only {
            return Err("KEYRING_READ_ONLY: this credential store is read-only".to_string());
        }
        Ok(())
    }
}

impl KeyringBackend for FileKeyring {
    fn get(&self, reference: &str) -> Result<Option<String>, String> {
        match fs::read_to_string(self.path(reference)?) {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!(
                "KEYRING_READ_FAILED: {reference}: {}",
                error.kind()
            )),
        }
    }

    fn set(&self, reference: &str, value: &str) -> Result<(), String> {
        self.writable()?;
        let target = self.path(reference)?;
        let failed =
            |error: std::io::Error| format!("KEYRING_WRITE_FAILED: {reference}: {}", error.kind());
        fs::create_dir_all(&self.directory).map_err(failed)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.directory, fs::Permissions::from_mode(0o700))
                .map_err(failed)?;
        }
        let temporary = target.with_extension(format!("{}.tmp", std::process::id()));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let written = options.open(&temporary).and_then(|mut file| {
            file.write_all(value.as_bytes())?;
            file.sync_all()
        });
        if let Err(error) = written.and_then(|()| fs::rename(&temporary, &target)) {
            let _ = fs::remove_file(&temporary);
            return Err(failed(error));
        }
        Ok(())
    }

    fn delete(&self, reference: &str) -> Result<bool, String> {
        self.writable()?;
        match fs::remove_file(self.path(reference)?) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(format!(
                "KEYRING_DELETE_FAILED: {reference}: {}",
                error.kind()
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn references_follow_the_framework_rule() {
        for valid in ["a", "satellite/install-key", "A9._/-x"] {
            assert!(validate_credential_reference(valid).is_ok(), "{valid}");
        }
        let too_long = "a".repeat(201);
        for invalid in [
            "",
            "/abs",
            ".hidden",
            "a/../b",
            "a b",
            "a\\b",
            "a\n",
            too_long.as_str(),
        ] {
            assert!(
                validate_credential_reference(invalid).is_err(),
                "{invalid:?}"
            );
        }
    }
}
