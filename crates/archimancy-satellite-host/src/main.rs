//! Headless satellite host: `run` a component once, `inspect` its imports, or
//! print the `wit` world.

use std::collections::BTreeSet;
use std::fs;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use archimancy_satellite_host::{
    AllowedEgressRule, EgressPolicy, FileKeyring, FileStorage, InMemoryKeyring, InMemoryStorage,
    KeyringBackend, SATELLITE_CONTRACT_VERSION, SATELLITE_WIT_SOURCE, SatelliteCapability,
    SatelliteHost, SatelliteHostConfig, StorageBackend, TlsPolicy,
};

const USAGE: &str = "\
USAGE:
  archimancy-satellite-host run --component <file.wasm> [OPTIONS]
  archimancy-satellite-host inspect --component <file.wasm>
  archimancy-satellite-host wit

RUN OPTIONS:
  --input <json>            Argument to handle(input-json) (default: {})
  --allow <interface>       Grant a host interface: host-tls, host-tunnel, host-keyring,
                            host-storage, host-devices, host-runtime (repeatable)
  --allow-host <host:port>  Allow TLS egress to host:port (repeatable)
  --pq-only                 Require X25519MLKEM768 over TLS 1.3
  --keyring-dir <dir>       File keyring directory (default: in memory)
  --storage-file <path>     Storage file (default: in memory)
  --timeout-ms <ms>         Invocation deadline (default: 30000)";

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .with_writer(std::io::stderr)
        .json()
        .init();

    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("run") => run(&args[1..]).await,
        Some("inspect") => inspect(&args[1..]),
        Some("wit") => {
            print!("{SATELLITE_WIT_SOURCE}");
            Ok(())
        }
        _ => {
            println!("archimancy-satellite-host ({SATELLITE_CONTRACT_VERSION})\n\n{USAGE}");
            Ok(())
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("archimancy-satellite-host: {message}");
            ExitCode::FAILURE
        }
    }
}

struct RunOptions {
    component: Option<String>,
    input: String,
    capabilities: BTreeSet<SatelliteCapability>,
    egress: EgressPolicy,
    pq_only: bool,
    keyring_dir: Option<String>,
    storage_file: Option<String>,
    timeout: Duration,
}

fn parse(args: &[String]) -> Result<RunOptions, String> {
    let mut options = RunOptions {
        component: None,
        input: "{}".to_string(),
        capabilities: BTreeSet::new(),
        egress: EgressPolicy::default(),
        pq_only: false,
        keyring_dir: None,
        storage_file: None,
        timeout: Duration::from_secs(30),
    };
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        if flag == "--pq-only" {
            options.pq_only = true;
            continue;
        }
        let value = args
            .next()
            .ok_or_else(|| format!("{flag} needs a value"))?
            .clone();
        match flag.as_str() {
            "--component" => options.component = Some(value),
            "--input" => options.input = value,
            "--allow" => {
                let capability = SatelliteCapability::from_name(&value)
                    .ok_or_else(|| format!("unknown host interface {value}"))?;
                options.capabilities.insert(capability);
            }
            "--allow-host" => {
                let (host, port) = value
                    .rsplit_once(':')
                    .ok_or_else(|| format!("--allow-host expects host:port, got {value}"))?;
                let port = port
                    .parse()
                    .map_err(|_| format!("invalid port in {value}"))?;
                options.egress = options.egress.allow(AllowedEgressRule::new(host, port));
            }
            "--keyring-dir" => options.keyring_dir = Some(value),
            "--storage-file" => options.storage_file = Some(value),
            "--timeout-ms" => {
                let millis = value
                    .parse()
                    .map_err(|_| format!("invalid --timeout-ms {value}"))?;
                options.timeout = Duration::from_millis(millis);
            }
            other => return Err(format!("unknown option {other}\n\n{USAGE}")),
        }
    }
    Ok(options)
}

fn read_component(path: Option<&String>) -> Result<Vec<u8>, String> {
    let path = path.ok_or_else(|| format!("--component is required\n\n{USAGE}"))?;
    fs::read(path).map_err(|error| format!("cannot read {path}: {error}"))
}

fn inspect(args: &[String]) -> Result<(), String> {
    let options = parse(args)?;
    let bytes = read_component(options.component.as_ref())?;
    // A host that grants every interface, so inspection reports instead of refusing.
    let host = SatelliteHost::new(SatelliteHostConfig {
        capabilities: SatelliteCapability::ALL.into_iter().collect(),
        ..SatelliteHostConfig::default()
    })
    .map_err(|error| error.to_string())?;
    let compiled = host.compile(&bytes).map_err(|error| error.to_string())?;
    let summary = serde_json::json!({
        "contractVersion": SATELLITE_CONTRACT_VERSION,
        "imports": compiled.imports(),
    });
    println!("{summary:#}");
    Ok(())
}

async fn run(args: &[String]) -> Result<(), String> {
    let options = parse(args)?;
    let bytes = read_component(options.component.as_ref())?;
    let keyring: Arc<dyn KeyringBackend> = match options.keyring_dir {
        Some(dir) => Arc::new(FileKeyring::new(dir, false)),
        None => Arc::new(InMemoryKeyring::default()),
    };
    let storage: Arc<dyn StorageBackend> = match options.storage_file {
        Some(file) => Arc::new(FileStorage::open(file)?),
        None => Arc::new(InMemoryStorage::default()),
    };
    let host = SatelliteHost::new(SatelliteHostConfig {
        capabilities: options.capabilities,
        tls: TlsPolicy {
            pq_only: options.pq_only,
            egress: options.egress,
            ..TlsPolicy::default()
        },
        keyring,
        storage,
        timeout: options.timeout,
        ..SatelliteHostConfig::default()
    })
    .map_err(|error| error.to_string())?;
    let output = host
        .invoke_bytes(&bytes, &options.input)
        .await
        .map_err(|error| error.to_string())?;
    println!("{output}");
    Ok(())
}
