//! `host-runtime`: guest logs, redacted by the host before any backend sees them.

use serde_json::Value;

const REDACTED: &str = "[REDACTED]";

/// Values shorter than this are not redacted by value: they would match
/// ordinary text.
pub const MIN_REDACTED_SECRET_LEN: usize = 8;

const SENSITIVE_KEY_FRAGMENTS: &[&str] = &[
    "authorization",
    "bearer",
    "cookie",
    "credential",
    "passwd",
    "password",
    "private_key",
    "privatekey",
    "secret",
    "token",
    "api_key",
    "apikey",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

/// Where guest logs go. A shell plugs in its own log pipeline; every entry it
/// receives is already redacted.
pub trait RuntimeBackend: Send + Sync {
    fn log(&self, level: LogLevel, message: &str, fields: &Value);
}

/// Emits guest logs as `tracing` events with target `archimancy_satellite_guest`.
#[derive(Debug, Default)]
pub struct TracingRuntimeBackend;

impl RuntimeBackend for TracingRuntimeBackend {
    fn log(&self, level: LogLevel, message: &str, fields: &Value) {
        const TARGET: &str = "archimancy_satellite_guest";
        match level {
            LogLevel::Debug => tracing::debug!(target: TARGET, %fields, "{message}"),
            LogLevel::Info => tracing::info!(target: TARGET, %fields, "{message}"),
            LogLevel::Warn => tracing::warn!(target: TARGET, %fields, "{message}"),
            LogLevel::Error => tracing::error!(target: TARGET, %fields, "{message}"),
        }
    }
}

/// Redacts a guest log entry. It removes, in the message and in every field:
/// the values in `secrets` (the keyring values this invocation read or wrote),
/// the credential after `Bearer ` or `Basic `, and every field whose key names
/// a credential (`token`, `password`, `authorization` and similar). Fields that
/// are not JSON are kept as one redacted string.
pub fn redact_log_entry(message: &str, fields_json: &str, secrets: &[String]) -> (String, Value) {
    let fields = serde_json::from_str::<Value>(fields_json)
        .unwrap_or_else(|_| Value::String(fields_json.to_string()));
    (redact_text(message, secrets), redact_value(fields, secrets))
}

fn redact_value(value: Value, secrets: &[String]) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| {
                    if is_sensitive_key(&key) {
                        (key, Value::String(REDACTED.to_string()))
                    } else {
                        (key, redact_value(value, secrets))
                    }
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(
            items
                .into_iter()
                .map(|item| redact_value(item, secrets))
                .collect(),
        ),
        Value::String(text) => Value::String(redact_text(&text, secrets)),
        other => other,
    }
}

fn redact_text(text: &str, secrets: &[String]) -> String {
    let mut output = text.to_string();
    for secret in secrets {
        if secret.len() >= MIN_REDACTED_SECRET_LEN {
            output = output.replace(secret.as_str(), REDACTED);
        }
    }
    for scheme in ["bearer ", "basic "] {
        output = redact_after_scheme(&output, scheme);
    }
    output
}

/// Replaces the credential after every case-insensitive occurrence of `scheme`.
fn redact_after_scheme(text: &str, scheme: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut output = String::with_capacity(text.len());
    let mut cursor = 0;
    while let Some(found) = lower[cursor..].find(scheme) {
        let start = cursor + found + scheme.len();
        let end = text[start..]
            .find(|ch: char| ch.is_whitespace() || matches!(ch, '"' | '\'' | ','))
            .map_or(text.len(), |offset| start + offset);
        output.push_str(&text[cursor..start]);
        if end > start {
            output.push_str(REDACTED);
        }
        cursor = end;
    }
    output.push_str(&text[cursor..]);
    output
}

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase().replace('-', "_");
    SENSITIVE_KEY_FRAGMENTS
        .iter()
        .any(|fragment| lower.contains(fragment))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_every_bearer_and_basic_credential_in_any_case() {
        let (message, _) = redact_log_entry(
            "a Bearer one, b BEARER two and basic three; Bearer",
            "{}",
            &[],
        );
        assert_eq!(
            message,
            "a Bearer [REDACTED], b BEARER [REDACTED] and basic [REDACTED] Bearer"
        );
    }

    #[test]
    fn redacts_known_secret_values_under_any_key_and_sensitive_keys() {
        let secrets = vec!["s3cr3t-value-123".to_string(), "short".to_string()];
        let (message, fields) = redact_log_entry(
            "sending s3cr3t-value-123 now, short stays",
            r#"{"note":"x=s3cr3t-value-123","nested":[{"API-Key":"k","ok":1}],"session_token":"t"}"#,
            &secrets,
        );
        assert_eq!(message, "sending [REDACTED] now, short stays");
        assert_eq!(
            fields,
            serde_json::json!({
                "note": "x=[REDACTED]",
                "nested": [{"API-Key": "[REDACTED]", "ok": 1}],
                "session_token": "[REDACTED]",
            })
        );
    }

    #[test]
    fn redacts_fields_that_are_not_json() {
        let (_, fields) =
            redact_log_entry("m", "raw s3cr3t-value-123", &["s3cr3t-value-123".into()]);
        assert_eq!(fields, Value::String("raw [REDACTED]".into()));
    }
}
