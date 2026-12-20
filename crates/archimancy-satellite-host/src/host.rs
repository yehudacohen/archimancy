//! The Wasmtime host for `archimancy:satellite` components.
//!
//! A guest gets the interfaces its policy grants and a minimal WASI runtime
//! with nothing in it: no preopened directories, environment, arguments or
//! sockets, and no `wasi:http`. Each invocation runs in a fresh store with a
//! memory cap, and one deadline covers instantiation and the call.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use archimancy_satellite_contract::SatelliteCapability;
use wasmtime::component::{Component, HasSelf, Linker, ResourceTable};
use wasmtime::{Config, Engine, Store, StoreLimits, StoreLimitsBuilder};
use wasmtime_wasi::cli::WasiCliView as _;
use wasmtime_wasi::filesystem::WasiFilesystemView as _;
use wasmtime_wasi::{WasiCtx, WasiCtxView, WasiView};

use crate::devices::{DeviceBackend, NoDevices};
use crate::error::SatelliteHostError;
use crate::keyring::{InMemoryKeyring, KeyringBackend};
use crate::runtime::{LogLevel, RuntimeBackend, TracingRuntimeBackend, redact_log_entry};
use crate::storage::{InMemoryStorage, StorageBackend};
use crate::tls::{HostTlsClient, HttpsHeader, HttpsRequest, TlsPolicy, TunnelRegistry};

mod bindings {
    wasmtime::component::bindgen!({
        path: "../archimancy-satellite-contract/wit",
        world: "satellite",
        imports: { default: async },
        exports: { default: async },
    });
}

use bindings::archimancy::satellite::{
    host_devices, host_keyring, host_runtime, host_storage, host_tls, host_tunnel,
};

pub const DEFAULT_INVOCATION_TIMEOUT: Duration = Duration::from_secs(30);
pub const DEFAULT_MAX_MEMORY_BYTES: usize = 256 * 1024 * 1024;
const EPOCH_TICK: Duration = Duration::from_millis(10);

/// WASI a guest runtime (such as ComponentizeJS) may import: whole packages
/// (ending in `/`) or single interfaces. They are linked to an empty context,
/// so they reach nothing outside the guest.
const MINIMAL_WASI_RUNTIME: &[&str] = &[
    "wasi:cli/",
    "wasi:clocks/",
    "wasi:filesystem/preopens",
    "wasi:filesystem/types",
    "wasi:io/",
    "wasi:random/",
];

pub struct SatelliteHostConfig {
    /// Host interfaces the guest may import. Empty by default.
    pub capabilities: BTreeSet<SatelliteCapability>,
    pub tls: TlsPolicy,
    pub keyring: Arc<dyn KeyringBackend>,
    pub storage: Arc<dyn StorageBackend>,
    pub devices: Arc<dyn DeviceBackend>,
    pub runtime: Arc<dyn RuntimeBackend>,
    pub timeout: Duration,
    pub max_memory_bytes: usize,
}

impl Default for SatelliteHostConfig {
    fn default() -> Self {
        Self {
            capabilities: BTreeSet::new(),
            tls: TlsPolicy::default(),
            keyring: Arc::new(InMemoryKeyring::default()),
            storage: Arc::new(InMemoryStorage::default()),
            devices: Arc::new(NoDevices),
            runtime: Arc::new(TracingRuntimeBackend),
            timeout: DEFAULT_INVOCATION_TIMEOUT,
            max_memory_bytes: DEFAULT_MAX_MEMORY_BYTES,
        }
    }
}

/// A compiled component and its imports. It can be invoked by any host that
/// shares its engine; each host checks the imports against its own policy.
#[derive(Clone)]
pub struct CompiledSatelliteComponent {
    component: Component,
    imports: Vec<String>,
}

impl CompiledSatelliteComponent {
    pub fn imports(&self) -> &[String] {
        &self.imports
    }
}

#[derive(Clone)]
pub struct SatelliteHost {
    engine: Engine,
    capabilities: BTreeSet<SatelliteCapability>,
    tls: HostTlsClient,
    keyring: Arc<dyn KeyringBackend>,
    storage: Arc<dyn StorageBackend>,
    devices: Arc<dyn DeviceBackend>,
    runtime: Arc<dyn RuntimeBackend>,
    timeout: Duration,
    max_memory_bytes: usize,
}

impl SatelliteHost {
    pub fn new(config: SatelliteHostConfig) -> Result<Self, SatelliteHostError> {
        Self::with_engine(satellite_engine()?, config)
    }

    /// Builds a host on an engine from [`satellite_engine`], so several hosts
    /// can share compiled components.
    pub fn with_engine(
        engine: Engine,
        config: SatelliteHostConfig,
    ) -> Result<Self, SatelliteHostError> {
        Ok(Self {
            engine,
            capabilities: config.capabilities,
            tls: HostTlsClient::new(config.tls)?,
            keyring: config.keyring,
            storage: config.storage,
            devices: config.devices,
            runtime: config.runtime,
            timeout: config.timeout,
            max_memory_bytes: config.max_memory_bytes,
        })
    }

    /// Compiles a component and checks its imports against this host's
    /// policy, before any guest code runs.
    pub fn compile(&self, bytes: &[u8]) -> Result<CompiledSatelliteComponent, SatelliteHostError> {
        let component = Component::new(&self.engine, bytes)?;
        let imports = component
            .component_type()
            .imports(&self.engine)
            .map(|(name, _)| name.to_string())
            .collect::<Vec<_>>();
        validate_imports(&imports, &self.capabilities)?;
        Ok(CompiledSatelliteComponent { component, imports })
    }

    pub async fn invoke_bytes(
        &self,
        bytes: &[u8],
        input_json: &str,
    ) -> Result<String, SatelliteHostError> {
        let compiled = self.compile(bytes)?;
        self.invoke(&compiled, input_json).await
    }

    /// The per-invocation state. Its WASI context is empty: no preopened
    /// directories, environment, arguments or inherited stdio.
    fn store_state(&self) -> StoreState {
        StoreState {
            tls: self.tls.clone(),
            tunnels: TunnelRegistry::new(self.tls.policy().max_open_tunnels),
            keyring: Arc::clone(&self.keyring),
            storage: Arc::clone(&self.storage),
            devices: Arc::clone(&self.devices),
            runtime: Arc::clone(&self.runtime),
            secrets: Vec::new(),
            wasi: WasiCtx::builder().build(),
            table: ResourceTable::new(),
            limits: StoreLimitsBuilder::new()
                .memory_size(self.max_memory_bytes)
                .build(),
        }
    }

    /// Runs `handle(input-json)` in a fresh store.
    pub async fn invoke(
        &self,
        compiled: &CompiledSatelliteComponent,
        input_json: &str,
    ) -> Result<String, SatelliteHostError> {
        validate_imports(&compiled.imports, &self.capabilities)?;
        let mut linker = Linker::new(&self.engine);
        link_minimal_wasi_runtime(&mut linker)?;
        link_granted_interfaces(&mut linker, &self.capabilities)?;

        let mut store = Store::new(&self.engine, self.store_state());
        store.limiter(|state| &mut state.limits);
        // Yield to the async runtime on every epoch tick, so a guest that never
        // returns cannot hold its thread and the deadline below can fire.
        store.set_epoch_deadline(1);
        store.epoch_deadline_async_yield_and_update(1);

        let run = async {
            let satellite =
                bindings::Satellite::instantiate_async(&mut store, &compiled.component, &linker)
                    .await?;
            satellite.call_handle(&mut store, input_json).await
        };
        match tokio::time::timeout(self.timeout, run).await {
            Ok(Ok(Ok(output))) => Ok(output),
            Ok(Ok(Err(guest_error))) => Err(SatelliteHostError::GuestFailed(guest_error)),
            Ok(Err(trap)) => Err(SatelliteHostError::GuestTrap(format!("{trap:?}"))),
            Err(_) => Err(SatelliteHostError::GuestTimedOut {
                timeout_ms: u64::try_from(self.timeout.as_millis()).unwrap_or(u64::MAX),
            }),
        }
    }
}

/// A component-model engine with epoch interruption. A background thread
/// advances the epoch every 10 ms and stops when the engine is dropped.
pub fn satellite_engine() -> Result<Engine, SatelliteHostError> {
    let mut config = Config::new();
    config.wasm_component_model(true);
    config.epoch_interruption(true);
    let engine = Engine::new(&config)?;
    let weak = engine.weak();
    std::thread::spawn(move || {
        while let Some(engine) = weak.upgrade() {
            engine.increment_epoch();
            drop(engine);
            std::thread::sleep(EPOCH_TICK);
        }
    });
    Ok(engine)
}

fn validate_imports(
    imports: &[String],
    capabilities: &BTreeSet<SatelliteCapability>,
) -> Result<(), SatelliteHostError> {
    for import in imports {
        if let Some(capability) = SatelliteCapability::from_wit_import(import) {
            if !capabilities.contains(&capability) {
                return Err(SatelliteHostError::CapabilityNotGranted(import.clone()));
            }
            continue;
        }
        let unversioned = import.split('@').next().unwrap_or(import);
        let in_runtime = MINIMAL_WASI_RUNTIME.iter().any(|allowed| {
            if allowed.ends_with('/') {
                unversioned.starts_with(allowed)
            } else {
                unversioned == *allowed
            }
        });
        if !in_runtime {
            return Err(SatelliteHostError::ForbiddenImport(import.clone()));
        }
    }
    Ok(())
}

fn link_minimal_wasi_runtime(linker: &mut Linker<StoreState>) -> Result<(), SatelliteHostError> {
    use wasmtime_wasi::cli::WasiCli;
    use wasmtime_wasi::filesystem::WasiFilesystem;
    use wasmtime_wasi::p2::bindings::{cli, filesystem, random};
    use wasmtime_wasi::random::WasiRandom;

    // wasi:io, wasi:clocks, wasi:random/random and wasi:cli/std{in,out,err}.
    wasmtime_wasi::p2::add_to_linker_proxy_interfaces_async(linker)?;
    random::insecure::add_to_linker::<_, WasiRandom>(linker, |s| s.ctx().ctx.random())?;
    random::insecure_seed::add_to_linker::<_, WasiRandom>(linker, |s| s.ctx().ctx.random())?;
    cli::environment::add_to_linker::<_, WasiCli>(linker, StoreState::cli)?;
    cli::exit::add_to_linker::<_, WasiCli>(linker, &Default::default(), StoreState::cli)?;
    cli::terminal_input::add_to_linker::<_, WasiCli>(linker, StoreState::cli)?;
    cli::terminal_output::add_to_linker::<_, WasiCli>(linker, StoreState::cli)?;
    cli::terminal_stdin::add_to_linker::<_, WasiCli>(linker, StoreState::cli)?;
    cli::terminal_stdout::add_to_linker::<_, WasiCli>(linker, StoreState::cli)?;
    cli::terminal_stderr::add_to_linker::<_, WasiCli>(linker, StoreState::cli)?;
    // The JS runtime imports the filesystem interfaces; with no preopened
    // directory there is no descriptor to use them with.
    filesystem::types::add_to_linker::<_, WasiFilesystem>(linker, StoreState::filesystem)?;
    filesystem::preopens::add_to_linker::<_, WasiFilesystem>(linker, StoreState::filesystem)?;
    Ok(())
}

fn link_granted_interfaces(
    linker: &mut Linker<StoreState>,
    capabilities: &BTreeSet<SatelliteCapability>,
) -> Result<(), SatelliteHostError> {
    for capability in capabilities {
        match capability {
            SatelliteCapability::HostTls => {
                host_tls::add_to_linker::<_, HasSelf<_>>(linker, |s| s)?
            }
            SatelliteCapability::HostTunnel => {
                host_tunnel::add_to_linker::<_, HasSelf<_>>(linker, |s| s)?
            }
            SatelliteCapability::HostKeyring => {
                host_keyring::add_to_linker::<_, HasSelf<_>>(linker, |s| s)?
            }
            SatelliteCapability::HostStorage => {
                host_storage::add_to_linker::<_, HasSelf<_>>(linker, |s| s)?
            }
            SatelliteCapability::HostDevices => {
                host_devices::add_to_linker::<_, HasSelf<_>>(linker, |s| s)?
            }
            SatelliteCapability::HostRuntime => {
                host_runtime::add_to_linker::<_, HasSelf<_>>(linker, |s| s)?
            }
        }
    }
    Ok(())
}

struct StoreState {
    tls: HostTlsClient,
    tunnels: TunnelRegistry,
    keyring: Arc<dyn KeyringBackend>,
    storage: Arc<dyn StorageBackend>,
    devices: Arc<dyn DeviceBackend>,
    runtime: Arc<dyn RuntimeBackend>,
    /// Keyring values this invocation read or wrote; redacted from its logs.
    secrets: Vec<String>,
    wasi: WasiCtx,
    table: ResourceTable,
    limits: StoreLimits,
}

impl WasiView for StoreState {
    fn ctx(&mut self) -> WasiCtxView<'_> {
        WasiCtxView {
            ctx: &mut self.wasi,
            table: &mut self.table,
        }
    }
}

impl StoreState {
    fn remember_secret(&mut self, value: &str) {
        if !self.secrets.iter().any(|known| known == value) {
            self.secrets.push(value.to_string());
        }
    }
}

impl host_tls::Host for StoreState {
    async fn request(
        &mut self,
        req: host_tls::HttpsRequest,
    ) -> Result<host_tls::HttpsResponse, String> {
        let response = self
            .tls
            .https_request(HttpsRequest {
                method: req.method,
                url: req.url,
                headers: req
                    .headers
                    .into_iter()
                    .map(|h| HttpsHeader {
                        name: h.name,
                        value: h.value,
                    })
                    .collect(),
                body: req.body,
                timeout_ms: req.timeout_ms,
            })
            .await
            .map_err(|error| error.to_string())?;
        Ok(host_tls::HttpsResponse {
            status: response.status,
            headers: response
                .headers
                .into_iter()
                .map(|h| host_tls::HttpHeader {
                    name: h.name,
                    value: h.value,
                })
                .collect(),
            body: response.body,
            tls_key_exchange_group: response.tls.key_exchange_group,
            tls_protocol_version: response.tls.protocol_version,
        })
    }
}

impl host_tunnel::Host for StoreState {
    async fn open(
        &mut self,
        req: host_tunnel::TunnelOpenRequest,
    ) -> Result<host_tunnel::TunnelHandle, String> {
        self.tunnels.has_capacity()?;
        let (stream, tls) = self
            .tls
            .connect_tls(
                &req.host,
                req.port,
                req.server_name.as_deref(),
                req.timeout_ms,
            )
            .await
            .map_err(|error| error.to_string())?;
        Ok(host_tunnel::TunnelHandle {
            id: self.tunnels.insert(stream)?,
            tls_key_exchange_group: tls.key_exchange_group,
            tls_protocol_version: tls.protocol_version,
        })
    }

    async fn write(&mut self, tunnel_id: u64, data: Vec<u8>) -> Result<u64, String> {
        self.tunnels.write(tunnel_id, &data).await
    }

    async fn read(
        &mut self,
        tunnel_id: u64,
        max_bytes: u32,
        timeout_ms: u32,
    ) -> Result<Vec<u8>, String> {
        self.tunnels.read(tunnel_id, max_bytes, timeout_ms).await
    }

    async fn close(&mut self, tunnel_id: u64) -> Result<(), String> {
        self.tunnels.close(tunnel_id).await
    }
}

impl host_keyring::Host for StoreState {
    async fn get(&mut self, reference: String) -> Result<Option<String>, String> {
        let value = self.keyring.get(&reference)?;
        if let Some(value) = &value {
            self.remember_secret(value);
        }
        Ok(value)
    }

    async fn set(&mut self, reference: String, value: String) -> Result<(), String> {
        self.remember_secret(&value);
        self.keyring.set(&reference, &value)
    }

    async fn delete(&mut self, reference: String) -> Result<bool, String> {
        self.keyring.delete(&reference)
    }
}

impl host_storage::Host for StoreState {
    async fn kv_get(&mut self, key: String) -> Result<Option<Vec<u8>>, String> {
        self.storage.get(&key)
    }

    async fn kv_set(&mut self, key: String, value: Vec<u8>) -> Result<(), String> {
        self.storage.set(&key, &value)
    }

    async fn kv_delete(&mut self, key: String) -> Result<bool, String> {
        self.storage.delete(&key)
    }

    async fn kv_list(&mut self, prefix: String) -> Result<Vec<String>, String> {
        self.storage.list(&prefix)
    }
}

impl host_devices::Host for StoreState {
    async fn open(&mut self, device: String) -> Result<u64, String> {
        self.devices.open(device).await
    }

    async fn write(&mut self, handle: u64, data: Vec<u8>) -> Result<u64, String> {
        self.devices.write(handle, data).await
    }

    async fn read(
        &mut self,
        handle: u64,
        max_bytes: u32,
        timeout_ms: u32,
    ) -> Result<Option<Vec<u8>>, String> {
        self.devices.read(handle, max_bytes, timeout_ms).await
    }

    async fn close(&mut self, handle: u64) -> Result<(), String> {
        self.devices.close(handle).await
    }
}

impl host_runtime::Host for StoreState {
    async fn log(&mut self, level: host_runtime::LogLevel, message: String, fields_json: String) {
        let level = match level {
            host_runtime::LogLevel::Debug => LogLevel::Debug,
            host_runtime::LogLevel::Info => LogLevel::Info,
            host_runtime::LogLevel::Warn => LogLevel::Warn,
            host_runtime::LogLevel::Error => LogLevel::Error,
        };
        let (message, fields) = redact_log_entry(&message, &fields_json, &self.secrets);
        self.runtime.log(level, &message, &fields);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wasmtime_wasi::p2::bindings::cli::environment::Host as _;
    use wasmtime_wasi::p2::bindings::filesystem::preopens::Host as _;

    #[test]
    fn guest_wasi_context_has_no_directories_environment_or_arguments() {
        let host = SatelliteHost::new(SatelliteHostConfig::default()).expect("host");
        let mut state = host.store_state();
        assert!(
            state
                .filesystem()
                .get_directories()
                .expect("preopens")
                .is_empty()
        );
        let mut cli = state.cli();
        assert!(cli.get_environment().expect("environment").is_empty());
        assert!(cli.get_arguments().expect("arguments").is_empty());
        assert_eq!(cli.initial_cwd().expect("cwd"), None);
    }

    #[test]
    fn only_granted_interfaces_and_the_empty_wasi_runtime_are_importable() {
        let granted: BTreeSet<_> = [SatelliteCapability::HostRuntime].into_iter().collect();
        for import in [
            "archimancy:satellite/host-runtime",
            "wasi:cli/environment@0.2.10",
            "wasi:filesystem/preopens@0.2.10",
            "wasi:filesystem/types@0.2.10",
            "wasi:io/streams@0.2.10",
        ] {
            assert!(
                validate_imports(&[import.into()], &granted).is_ok(),
                "{import}"
            );
        }
        assert!(matches!(
            validate_imports(&["archimancy:satellite/host-tls".into()], &granted),
            Err(SatelliteHostError::CapabilityNotGranted(_))
        ));
        for import in [
            "wasi:sockets/tcp@0.2.10",
            "wasi:sockets/ip-name-lookup@0.2.10",
            "wasi:http/outgoing-handler@0.2.10",
            "wasi:http/types@0.2.10",
            "wasi:filesystem/other@0.2.10",
            "wasi:filesystem/preopensx",
            "wasi:clocksx/wall-clock",
            "other:satellite/host-tls",
            "archimancy:handler/capabilities",
        ] {
            assert!(
                matches!(
                    validate_imports(&[import.into()], &granted),
                    Err(SatelliteHostError::ForbiddenImport(_))
                ),
                "{import}"
            );
        }
    }
}
