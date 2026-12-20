//! A thin, reusable Wasmtime host for `archimancy:satellite` components.
//!
//! Desktop and mobile shells construct a [`SatelliteHost`] with their own
//! [`KeyringBackend`], [`StorageBackend`], [`DeviceBackend`],
//! [`RuntimeBackend`] and [`DnsResolver`]; the guest component is unchanged.

pub mod devices;
pub mod egress;
pub mod error;
pub mod host;
pub mod keyring;
pub mod runtime;
pub mod storage;
pub mod tls;

pub use archimancy_satellite_contract::{
    SATELLITE_CONTRACT_VERSION, SATELLITE_WIT_SOURCE, SatelliteCapability,
};
pub use devices::{DeviceBackend, DeviceFuture, NoDevices};
pub use egress::{
    AllowedEgressRule, DnsResolveFuture, DnsResolver, EgressPolicy, SystemDnsResolver,
    is_blocked_ip, resolve_and_connect_tcp, resolve_and_validate_target,
};
pub use error::SatelliteHostError;
pub use host::{
    CompiledSatelliteComponent, DEFAULT_INVOCATION_TIMEOUT, DEFAULT_MAX_MEMORY_BYTES,
    SatelliteHost, SatelliteHostConfig, satellite_engine,
};
pub use keyring::{FileKeyring, InMemoryKeyring, KeyringBackend, validate_credential_reference};
pub use runtime::{LogLevel, RuntimeBackend, TracingRuntimeBackend, redact_log_entry};
pub use storage::{FileStorage, InMemoryStorage, StorageBackend};
pub use tls::{HostTlsClient, HttpsHeader, HttpsRequest, HttpsResponse, TlsPolicy, TlsSessionInfo};
