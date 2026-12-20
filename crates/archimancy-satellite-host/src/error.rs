use thiserror::Error;

#[derive(Debug, Error)]
pub enum SatelliteHostError {
    #[error("wasmtime: {0}")]
    Wasmtime(#[from] wasmtime::Error),

    #[error("component imports {0}, which this host's policy does not grant")]
    CapabilityNotGranted(String),

    #[error("component imports {0}, which a satellite host never provides")]
    ForbiddenImport(String),

    #[error("egress denied: {0}")]
    EgressDenied(String),

    #[error("TLS handshake failed: {0}")]
    TlsHandshakeFailed(String),

    #[error("guest returned an error: {0}")]
    GuestFailed(String),

    #[error("guest trapped: {0}")]
    GuestTrap(String),

    #[error("guest did not finish within {timeout_ms} ms")]
    GuestTimedOut { timeout_ms: u64 },

    #[error("invalid host configuration: {0}")]
    InvalidConfig(String),
}
