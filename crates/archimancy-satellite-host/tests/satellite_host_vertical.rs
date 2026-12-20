//! Vertical tests of the satellite host: real TLS servers on loopback, real
//! Wasm components (hand-written WAT and a ComponentizeJS build).

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use archimancy_satellite_host::{
    AllowedEgressRule, DeviceBackend, DeviceFuture, DnsResolveFuture, DnsResolver, EgressPolicy,
    FileKeyring, FileStorage, HostTlsClient, HttpsHeader, HttpsRequest, InMemoryKeyring,
    InMemoryStorage, KeyringBackend, LogLevel, RuntimeBackend, SATELLITE_WIT_SOURCE,
    SatelliteCapability, SatelliteHost, SatelliteHostConfig, SatelliteHostError, StorageBackend,
    TlsPolicy, resolve_and_connect_tcp, satellite_engine,
};
use bytes::Bytes;
use http_body_util::Full;
use hyper::Response;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair};
use rustls::crypto::aws_lc_rs::{default_provider, kx_group};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

// ---------------------------------------------------------------- fixtures

/// Answers from a fixed table, a different answer per call when given
/// several, and counts calls.
struct ScriptedResolver {
    answers: BTreeMap<String, Vec<Vec<IpAddr>>>,
    calls: AtomicUsize,
}

impl ScriptedResolver {
    fn new(host: &str, answers: Vec<Vec<IpAddr>>) -> Arc<Self> {
        Arc::new(Self {
            answers: [(host.to_string(), answers)].into_iter().collect(),
            calls: AtomicUsize::new(0),
        })
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl DnsResolver for ScriptedResolver {
    fn resolve(&self, host: String, _port: u16) -> DnsResolveFuture {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        let answer = self
            .answers
            .get(&host)
            .map(|answers| answers[call.min(answers.len() - 1)].clone());
        Box::pin(async move {
            answer.ok_or_else(|| {
                SatelliteHostError::EgressDenied(format!("unknown test host {host}"))
            })
        })
    }
}

fn policy(
    host: &str,
    port: u16,
    pinned: Vec<IpAddr>,
    resolver: Arc<dyn DnsResolver>,
) -> EgressPolicy {
    EgressPolicy::default()
        .allow(AllowedEgressRule::new(host, port).with_pinned_ips(pinned))
        .with_resolver(resolver)
}

struct TestPki {
    ca_der: Vec<u8>,
    cert_der: Vec<u8>,
    key_der: Vec<u8>,
}

fn test_pki(dns_name: &str) -> TestPki {
    let mut ca_params = CertificateParams::new(Vec::<String>::new()).expect("ca params");
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    ca_params
        .distinguished_name
        .push(DnType::CommonName, "Satellite Test Root");
    let ca_key = KeyPair::generate().expect("ca key");
    let ca = ca_params.self_signed(&ca_key).expect("ca cert");
    let issuer = Issuer::from_params(&ca_params, &ca_key);
    let leaf_key = KeyPair::generate().expect("leaf key");
    let leaf = CertificateParams::new(vec![dns_name.to_string()])
        .expect("leaf params")
        .signed_by(&leaf_key, &issuer)
        .expect("leaf cert");
    TestPki {
        ca_der: ca.der().to_vec(),
        cert_der: leaf.der().to_vec(),
        key_der: leaf_key.serialize_der(),
    }
}

/// A TLS 1.3 server offering exactly `groups`.
fn acceptor(
    pki: &TestPki,
    groups: Vec<&'static dyn rustls::crypto::SupportedKxGroup>,
) -> TlsAcceptor {
    let mut provider = default_provider();
    provider.kx_groups = groups;
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("versions")
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(pki.cert_der.clone())],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(pki.key_der.clone())),
        )
        .expect("server cert");
    TlsAcceptor::from(Arc::new(config))
}

async fn https_server(acceptor: TlsAcceptor, body: &'static str) -> SocketAddr {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(tls) = acceptor.accept(tcp).await else {
                    return;
                };
                let service = service_fn(move |request: hyper::Request<_>| async move {
                    let host = request
                        .headers()
                        .get("host")
                        .and_then(|value| value.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    Ok::<_, std::convert::Infallible>(
                        Response::builder()
                            .header("x-seen-host", host)
                            .body(Full::new(Bytes::from(body)))
                            .expect("response"),
                    )
                });
                let _ = http1::Builder::new()
                    .serve_connection(TokioIo::new(tls), service)
                    .await;
            });
        }
    });
    addr
}

async fn tls_echo_server(acceptor: TlsAcceptor) -> SocketAddr {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(mut tls) = acceptor.accept(tcp).await else {
                    return;
                };
                let mut buffer = [0u8; 4096];
                if let Ok(read) = tls.read(&mut buffer).await {
                    let mut reply = b"echo:".to_vec();
                    reply.extend_from_slice(&buffer[..read]);
                    let _ = tls.write_all(&reply).await;
                    let _ = tls.flush().await;
                }
            });
        }
    });
    addr
}

/// A plain TCP listener that counts connections.
async fn canary() -> (u16, Arc<AtomicUsize>) {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let accepts = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&accepts);
    tokio::spawn(async move {
        while listener.accept().await.is_ok() {
            counter.fetch_add(1, Ordering::SeqCst);
        }
    });
    (port, accepts)
}

fn get(url: String) -> HttpsRequest {
    HttpsRequest {
        method: "GET".into(),
        url,
        headers: Vec::new(),
        body: None,
        timeout_ms: Some(5_000),
    }
}

fn temp_dir(name: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "archimancy-satellite-{name}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("temp dir");
    dir
}

/// A component exporting `handle` whose core function body is `body`. The
/// function returns a pointer to `result<string, string>`; memory at 1024
/// holds `ok` (2 bytes). `module_extra` is added to the core module.
fn wat_component(body: &str, module_extra: &str, imports: &str) -> Vec<u8> {
    wat::parse_str(format!(
        r#"(component
          {imports}
          (core module $m
            (memory (export "memory") 1)
            (data (i32.const 1024) "ok")
            (func (export "realloc") (param i32 i32 i32 i32) (result i32) i32.const 2048)
            (func (export "handle") (param i32 i32) (result i32)
              {body}
              (i32.store (i32.const 4096) (i32.const 0))
              (i32.store (i32.const 4100) (i32.const 1024))
              (i32.store (i32.const 4104) (i32.const 2))
              (i32.const 4096))
            {module_extra})
          (core instance $i (instantiate $m))
          (func $handle (param "input-json" string) (result (result string (error string)))
            (canon lift (core func $i "handle") (memory $i "memory") (realloc (func $i "realloc"))))
          (export "handle" (func $handle)))"#
    ))
    .expect("valid WAT")
}

fn importing(interface: &str) -> Vec<u8> {
    wat_component("", "", &format!(r#"(import "{interface}" (instance))"#))
}

fn all_capabilities() -> BTreeSet<SatelliteCapability> {
    SatelliteCapability::ALL.into_iter().collect()
}

// ------------------------------------------------- (a) no ambient reach

#[tokio::test]
async fn guests_cannot_import_filesystem_sockets_http_or_ungranted_interfaces() {
    let ok = SatelliteHost::new(SatelliteHostConfig::default())
        .expect("host")
        .invoke_bytes(&wat_component("", "", ""), "{}")
        .await
        .expect("a guest without imports runs with nothing granted");
    assert_eq!(ok, "ok");

    let everything = SatelliteHost::new(SatelliteHostConfig {
        capabilities: all_capabilities(),
        ..SatelliteHostConfig::default()
    })
    .expect("host");
    for forbidden in [
        "wasi:sockets/tcp@0.2.6",
        "wasi:sockets/udp@0.2.6",
        "wasi:sockets/ip-name-lookup@0.2.6",
        "wasi:sockets/instance-network@0.2.6",
        "wasi:http/outgoing-handler@0.2.6",
        "wasi:http/types@0.2.6",
        "wasi:filesystem/other@0.2.6",
        "archimancy:handler/capabilities",
    ] {
        let error = everything
            .compile(&importing(forbidden))
            .err()
            .unwrap_or_else(|| panic!("{forbidden} must be refused"));
        assert!(
            matches!(&error, SatelliteHostError::ForbiddenImport(name) if name == forbidden),
            "{forbidden}: {error:?}"
        );
    }

    let nothing = SatelliteHost::new(SatelliteHostConfig::default()).expect("host");
    for capability in SatelliteCapability::ALL {
        let import = format!("archimancy:satellite/{}", capability.name());
        let error = nothing.compile(&importing(&import)).err().expect("refused");
        assert!(
            matches!(&error, SatelliteHostError::CapabilityNotGranted(name) if *name == import),
            "{import}: {error:?}"
        );
    }
}

// ------------------------------------------- (b) post-quantum TLS, roots

#[tokio::test]
async fn pq_only_refuses_classical_peers_and_certificates_are_verified() {
    let name = "hub.test";
    let pki = test_pki(name);
    let pq = https_server(acceptor(&pki, vec![kx_group::X25519MLKEM768]), "pq").await;
    let classical = https_server(acceptor(&pki, vec![kx_group::X25519]), "classical").await;
    let client = |port: u16, pq_only: bool, roots: Vec<Vec<u8>>| {
        HostTlsClient::new(TlsPolicy {
            pq_only,
            extra_root_certs_der: roots,
            egress: policy(
                name,
                port,
                vec![LOOPBACK],
                ScriptedResolver::new(name, vec![vec![LOOPBACK]]),
            ),
            ..TlsPolicy::default()
        })
        .expect("client")
    };
    let url = |addr: SocketAddr| format!("https://{name}:{}/", addr.port());

    let response = client(pq.port(), true, vec![pki.ca_der.clone()])
        .https_request(get(url(pq)))
        .await
        .expect("pq_only reaches a PQ peer");
    assert_eq!(response.body, b"pq");
    assert_eq!(response.tls.key_exchange_group, "X25519MLKEM768");
    assert_eq!(response.tls.protocol_version, "TLSv1_3");
    let seen_host = response.headers.iter().find(|h| h.name == "x-seen-host");
    assert_eq!(
        seen_host.map(|h| h.value.clone()),
        Some(format!("{name}:{}", pq.port()))
    );

    let refused = client(classical.port(), true, vec![pki.ca_der.clone()])
        .https_request(get(url(classical)))
        .await
        .expect_err("pq_only must refuse a classical-only peer");
    assert!(
        matches!(refused, SatelliteHostError::TlsHandshakeFailed(_)),
        "{refused:?}"
    );

    let fallback = client(classical.port(), false, vec![pki.ca_der.clone()])
        .https_request(get(url(classical)))
        .await
        .expect("without pq_only a classical peer is reached");
    assert_eq!(fallback.tls.key_exchange_group, "X25519");

    // Only the public roots: the test CA is not trusted.
    let untrusted = client(pq.port(), true, Vec::new())
        .https_request(get(url(pq)))
        .await
        .expect_err("a certificate from an unknown CA must be refused");
    assert!(
        matches!(&untrusted, SatelliteHostError::TlsHandshakeFailed(m) if m.contains("UnknownIssuer")),
        "{untrusted:?}"
    );

    // A trusted certificate for another name.
    let other = test_pki("other.test");
    let wrong = https_server(acceptor(&other, vec![kx_group::X25519MLKEM768]), "wrong").await;
    let mismatch = client(wrong.port(), true, vec![other.ca_der.clone()])
        .https_request(get(url(wrong)))
        .await
        .expect_err("a certificate for another name must be refused");
    assert!(
        matches!(&mismatch, SatelliteHostError::TlsHandshakeFailed(m) if m.contains("not valid for name")),
        "{mismatch:?}"
    );

    let mut spoofed = get(url(pq));
    spoofed.headers.push(HttpsHeader {
        name: "Host".into(),
        value: "elsewhere.test".into(),
    });
    let spoof = client(pq.port(), true, vec![pki.ca_der.clone()])
        .https_request(spoofed)
        .await
        .expect_err("the guest cannot override Host");
    assert!(matches!(spoof, SatelliteHostError::EgressDenied(_)));
}

// ---------------------------------- (c) the dialed address is the checked one

#[tokio::test]
async fn egress_checks_every_dns_answer_and_dials_only_the_checked_address() {
    let (port, accepts) = canary().await;
    let name = "app.test";

    // An allowlisted name whose DNS answer is private or special is refused
    // before any connection, unless the rule pins that exact address.
    for ip in [
        "127.0.0.1",
        "10.0.0.1",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "0.0.0.1",
        "100.64.0.1",
        "::1",
        "fc00::1",
        "fe80::1",
        "::ffff:127.0.0.1",
        "::ffff:10.0.0.1",
        "64:ff9b::a00:1",
    ] {
        let ip: IpAddr = ip.parse().expect("ip");
        let resolver = ScriptedResolver::new(name, vec![vec![ip]]);
        let error = resolve_and_connect_tcp(
            name,
            port,
            &policy(name, port, vec![], resolver),
            Duration::from_secs(1),
        )
        .await
        .expect_err("private answer must be refused");
        assert!(
            matches!(&error, SatelliteHostError::EgressDenied(m) if m.contains("NETWORK_EGRESS_ADDRESS_DENIED")),
            "{ip}: {error:?}"
        );
    }

    // A public address cannot carry a private one in the same answer.
    let mixed = ScriptedResolver::new(
        name,
        vec![vec!["93.184.216.34".parse().expect("ip"), LOOPBACK]],
    );
    let error = resolve_and_connect_tcp(
        name,
        port,
        &policy(name, port, vec![], mixed),
        Duration::from_secs(1),
    )
    .await
    .expect_err("mixed answer must be refused");
    assert!(matches!(&error, SatelliteHostError::EgressDenied(m) if m.contains("ADDRESS_DENIED")));

    // A name that is not allowlisted is refused without being resolved.
    let unlisted = ScriptedResolver::new("elsewhere.test", vec![vec![LOOPBACK]]);
    let error = resolve_and_connect_tcp(
        "elsewhere.test",
        port,
        &policy(name, port, vec![LOOPBACK], unlisted.clone()),
        Duration::from_secs(1),
    )
    .await
    .expect_err("unlisted host must be refused");
    assert!(matches!(&error, SatelliteHostError::EgressDenied(m) if m.contains("HOST_DENIED")));
    assert_eq!(unlisted.calls(), 0);
    assert_eq!(
        accepts.load(Ordering::SeqCst),
        0,
        "nothing may connect before this point"
    );

    // Rebinding: the first answer is the pinned address, later answers are
    // not. One connect resolves once and reaches the checked address (the
    // name exists only in this resolver, so the socket was opened by IP);
    // the next connect sees the new answer and is refused.
    let rebinding = ScriptedResolver::new(
        name,
        vec![vec![LOOPBACK], vec!["10.0.0.7".parse().expect("ip")]],
    );
    let pinned = policy(name, port, vec![LOOPBACK], rebinding.clone());
    let (_stream, dialed) = resolve_and_connect_tcp(name, port, &pinned, Duration::from_secs(2))
        .await
        .expect("pinned loopback is reachable");
    assert_eq!(dialed, SocketAddr::new(LOOPBACK, port));
    assert_eq!(rebinding.calls(), 1);
    let error = resolve_and_connect_tcp(name, port, &pinned, Duration::from_secs(1))
        .await
        .expect_err("rebound answer must be refused");
    assert!(
        matches!(&error, SatelliteHostError::EgressDenied(m) if m.contains("DNS_REBIND_DENIED"))
    );
    assert_eq!(rebinding.calls(), 2);

    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(
        accepts.load(Ordering::SeqCst),
        1,
        "only the checked connection arrived"
    );
}

// ------------------------------------------------ (d) runaway guests stop

#[tokio::test]
async fn runaway_guests_are_stopped_by_the_deadline_and_the_memory_cap() {
    let engine = satellite_engine().expect("engine");
    let host = |timeout_ms: u64, max_memory_bytes: usize| {
        SatelliteHost::with_engine(
            engine.clone(),
            SatelliteHostConfig {
                timeout: Duration::from_millis(timeout_ms),
                max_memory_bytes,
                ..SatelliteHostConfig::default()
            },
        )
        .expect("host")
    };

    let spin_in_call = wat_component("(loop $forever (br $forever))", "", "");
    let started = Instant::now();
    let error = host(200, 1 << 20)
        .invoke_bytes(&spin_in_call, "{}")
        .await
        .expect_err("a guest that never returns is stopped");
    assert!(
        matches!(error, SatelliteHostError::GuestTimedOut { timeout_ms: 200 }),
        "{error:?}"
    );
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );

    // The deadline also covers instantiation (a start function that loops).
    let spin_in_start = wat_component(
        "",
        "(func $spin (loop $forever (br $forever))) (start $spin)",
        "",
    );
    let started = Instant::now();
    let error = host(200, 1 << 20)
        .invoke_bytes(&spin_in_start, "{}")
        .await
        .expect_err("a start function that never returns is stopped");
    assert!(
        matches!(error, SatelliteHostError::GuestTimedOut { .. }),
        "{error:?}"
    );
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );

    // Growing memory past the cap fails (and this guest traps when it does).
    let grow = wat_component(
        "(if (i32.eq (memory.grow (i32.const 64)) (i32.const -1)) (then unreachable))",
        "",
        "",
    );
    let error = host(5_000, 1 << 20)
        .invoke_bytes(&grow, "{}")
        .await
        .expect_err("growing past 1 MiB must fail");
    assert!(
        matches!(error, SatelliteHostError::GuestTrap(_)),
        "{error:?}"
    );
    assert_eq!(
        host(5_000, 8 << 20)
            .invoke_bytes(&grow, "{}")
            .await
            .expect("8 MiB is enough"),
        "ok"
    );
}

// ----------------------------------------------------------- durable host state

#[test]
fn file_keyring_and_file_storage_persist() {
    let dir = temp_dir("durable");
    let keyring = FileKeyring::new(dir.join("keyring"), false);
    keyring
        .set("satellite/install-key", "value-1")
        .expect("set");
    assert_eq!(
        keyring.get("satellite/install-key").expect("get"),
        Some("value-1".into())
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode =
            |path: PathBuf| fs::metadata(path).expect("metadata").permissions().mode() & 0o777;
        assert_eq!(mode(dir.join("keyring")), 0o700);
        // The file is named by the reference's base64url, as the TypeScript store names it.
        assert_eq!(
            mode(dir.join("keyring/c2F0ZWxsaXRlL2luc3RhbGwta2V5")),
            0o600
        );
    }
    assert!(
        FileKeyring::new(dir.join("keyring"), true)
            .set("satellite/install-key", "x")
            .is_err()
    );
    assert!(keyring.delete("satellite/install-key").expect("delete"));
    assert_eq!(keyring.get("satellite/install-key").expect("get"), None);

    let path = dir.join("storage.json");
    let storage = FileStorage::open(&path).expect("open");
    storage.set("queue/2", b"b").expect("set");
    storage.set("queue/1", b"a").expect("set");
    storage.set("other", b"c").expect("set");
    assert!(storage.delete("other").expect("delete"));
    drop(storage);
    let reopened = FileStorage::open(&path).expect("reopen");
    assert_eq!(reopened.get("queue/1").expect("get"), Some(b"a".to_vec()));
    assert_eq!(
        reopened.list("queue/").expect("list"),
        vec!["queue/1", "queue/2"]
    );
    assert_eq!(reopened.get("other").expect("get"), None);
    let _ = fs::remove_dir_all(&dir);
}

// --------------------------------- a ComponentizeJS guest, end to end (a, d, e)

#[derive(Default)]
struct CapturedLogs(Mutex<Vec<(LogLevel, String, Value)>>);

impl RuntimeBackend for CapturedLogs {
    fn log(&self, level: LogLevel, message: &str, fields: &Value) {
        self.0
            .lock()
            .expect("logs")
            .push((level, message.to_string(), fields.clone()));
    }
}

/// One bound device, `receipt`, that answers every read with `status:ok`.
#[derive(Default)]
struct ReceiptDevice {
    written: Arc<Mutex<Vec<u8>>>,
}

impl DeviceBackend for ReceiptDevice {
    fn open(&self, device: String) -> DeviceFuture<u64> {
        Box::pin(async move {
            if device == "receipt" {
                Ok(7)
            } else {
                Err(format!("DEVICE_UNBOUND: {device}"))
            }
        })
    }

    fn write(&self, _handle: u64, data: Vec<u8>) -> DeviceFuture<u64> {
        let written = Arc::clone(&self.written);
        Box::pin(async move {
            written.lock().expect("written").extend_from_slice(&data);
            Ok(data.len() as u64)
        })
    }

    fn read(
        &self,
        _handle: u64,
        _max_bytes: u32,
        _timeout_ms: u32,
    ) -> DeviceFuture<Option<Vec<u8>>> {
        Box::pin(async { Ok(Some(b"status:ok".to_vec())) })
    }

    fn close(&self, _handle: u64) -> DeviceFuture<()> {
        Box::pin(async { Ok(()) })
    }
}

const GUEST_JS: &str = r#"
import { get as keyringGet, set as keyringSet, delete as keyringDelete } from 'archimancy:satellite/host-keyring';
import { kvGet, kvSet, kvList, kvDelete } from 'archimancy:satellite/host-storage';
import { open as openDevice, write as writeDevice, read as readDevice, close as closeDevice } from 'archimancy:satellite/host-devices';
import { request } from 'archimancy:satellite/host-tls';
import { open as openTunnel, write as writeTunnel, read as readTunnel, close as closeTunnel } from 'archimancy:satellite/host-tunnel';
import { log } from 'archimancy:satellite/host-runtime';

function failure(call) {
  try { call(); return null; } catch (error) { return String(error && error.payload ? error.payload : error); }
}

export function handle(inputJson) {
  const input = JSON.parse(inputJson);
  if (input.mode === 'spin') { for (;;) {} }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const installKey = keyringGet('satellite/install-key');
  keyringSet('satellite/session', 'session-value-0042');
  log('info', `using ${installKey} and Bearer abc.def`, JSON.stringify({
    note: `key=${installKey}`,
    session: keyringGet('satellite/session'),
    password: 'literal-password',
    install: 'install-1',
  }));
  const sessionDeleted = keyringDelete('satellite/session');

  kvSet('state/checkpoint', encoder.encode('seq-7'));
  const checkpoint = decoder.decode(kvGet('state/checkpoint'));
  const keys = kvList('state/');
  const removed = kvDelete('state/checkpoint');

  const device = openDevice('receipt');
  const deviceWritten = Number(writeDevice(device, encoder.encode('line\n')));
  const deviceReply = decoder.decode(readDevice(device, 32, 500));
  closeDevice(device);
  const unboundDevice = failure(() => openDevice('drawer'));

  const response = request({ method: 'GET', url: input.httpsUrl, headers: [] });
  const tunnel = openTunnel({ host: input.tunnelHost, port: input.tunnelPort });
  writeTunnel(tunnel.id, encoder.encode('bytes'));
  const tunnelEcho = decoder.decode(readTunnel(tunnel.id, 64, 2000));
  closeTunnel(tunnel.id);

  return JSON.stringify({
    installKeyLength: installKey.length,
    sessionDeleted,
    checkpoint,
    keys,
    removed,
    deviceWritten,
    deviceReply,
    unboundDevice,
    httpsStatus: response.status,
    httpsBody: decoder.decode(response.body),
    httpsGroup: response.tlsKeyExchangeGroup,
    tunnelGroup: tunnel.tlsKeyExchangeGroup,
    tunnelEcho,
    metadataEndpoint: failure(() => request({ method: 'GET', url: 'https://169.254.169.254/latest/meta-data/', headers: [] })),
    privateAnswer: failure(() => request({ method: 'GET', url: input.privateUrl, headers: [] })),
  });
}
"#;

fn componentize_guest() -> Vec<u8> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let componentize = root.join("node_modules/.bin/componentize-js");
    assert!(
        componentize.exists(),
        "run `bun install` first: {} is missing",
        componentize.display()
    );
    let dir = temp_dir("componentize");
    fs::write(dir.join("guest.js"), GUEST_JS).expect("write js");
    fs::write(dir.join("satellite.wit"), SATELLITE_WIT_SOURCE).expect("write wit");
    // The same options as the compiler's satellite target.
    let output = Command::new(componentize)
        .arg(dir.join("guest.js"))
        .args(["--wit"])
        .arg(dir.join("satellite.wit"))
        .args([
            "--world-name",
            "satellite",
            "--disable",
            "http",
            "--disable",
            "fetch-event",
            "--out",
        ])
        .arg(dir.join("guest.wasm"))
        .current_dir(&root)
        .output()
        .expect("run componentize-js");
    assert!(
        output.status.success(),
        "componentize-js failed: {}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let bytes = fs::read(dir.join("guest.wasm")).expect("read wasm");
    let _ = fs::remove_dir_all(&dir);
    bytes
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn componentize_js_guest_uses_every_granted_interface_and_nothing_else() {
    let bytes = componentize_guest();
    let name = "hub.test";
    let pki = test_pki(name);
    let pq = acceptor(&pki, vec![kx_group::X25519MLKEM768]);
    let https = https_server(pq.clone(), "acknowledged").await;
    let echo = tls_echo_server(pq).await;

    let install_key = "install-key-value-7f3a9c";
    let keyring = Arc::new(InMemoryKeyring::default());
    keyring
        .set("satellite/install-key", install_key)
        .expect("seed");
    let storage = Arc::new(InMemoryStorage::default());
    let device = ReceiptDevice::default();
    let device_written = Arc::clone(&device.written);
    let logs = Arc::new(CapturedLogs::default());
    let resolver: Arc<dyn DnsResolver> = Arc::new(ScriptedHosts(
        [
            (name, LOOPBACK),
            ("internal.test", "10.0.0.5".parse().expect("ip")),
        ]
        .into_iter()
        .collect(),
    ));
    let egress = EgressPolicy::default()
        .allow(AllowedEgressRule::new(name, https.port()).with_pinned_ips(vec![LOOPBACK]))
        .allow(AllowedEgressRule::new(name, echo.port()).with_pinned_ips(vec![LOOPBACK]))
        .allow(AllowedEgressRule::new("internal.test", 443))
        .with_resolver(resolver);

    let engine = satellite_engine().expect("engine");
    let host = SatelliteHost::with_engine(
        engine.clone(),
        SatelliteHostConfig {
            capabilities: all_capabilities(),
            tls: TlsPolicy {
                pq_only: true,
                extra_root_certs_der: vec![pki.ca_der.clone()],
                egress,
                ..TlsPolicy::default()
            },
            keyring: keyring.clone(),
            storage: storage.clone(),
            devices: Arc::new(device),
            runtime: logs.clone(),
            ..SatelliteHostConfig::default()
        },
    )
    .expect("host");

    // (a) What the JS runtime imports, beyond the satellite interfaces, is
    // the empty WASI runtime: no sockets and no HTTP.
    let compiled = host
        .compile(&bytes)
        .expect("the guest's imports are allowed");
    eprintln!("ComponentizeJS guest imports: {:?}", compiled.imports());
    for import in compiled.imports() {
        assert!(
            !import.starts_with("wasi:sockets/") && !import.starts_with("wasi:http/"),
            "{import}"
        );
    }
    let restricted = SatelliteHost::with_engine(
        engine.clone(),
        SatelliteHostConfig {
            capabilities: [SatelliteCapability::HostRuntime].into_iter().collect(),
            ..SatelliteHostConfig::default()
        },
    )
    .expect("host");
    let refused = restricted
        .invoke(&compiled, "{}")
        .await
        .expect_err("not granted");
    assert!(
        matches!(refused, SatelliteHostError::CapabilityNotGranted(_)),
        "{refused:?}"
    );

    let input = json!({
        "httpsUrl": format!("https://{name}:{}/", https.port()),
        "tunnelHost": name,
        "tunnelPort": echo.port(),
        "privateUrl": "https://internal.test/",
    });
    let output = host
        .invoke(&compiled, &input.to_string())
        .await
        .expect("guest runs");
    let result: Value = serde_json::from_str(&output).expect("JSON output");
    assert_eq!(result["installKeyLength"], install_key.len());
    assert_eq!(result["sessionDeleted"], true);
    assert_eq!(result["checkpoint"], "seq-7");
    assert_eq!(result["keys"], json!(["state/checkpoint"]));
    assert_eq!(result["removed"], true);
    assert_eq!(result["deviceWritten"], 5);
    assert_eq!(result["deviceReply"], "status:ok");
    assert_eq!(*device_written.lock().expect("written"), b"line\n");
    assert!(
        result["unboundDevice"]
            .as_str()
            .is_some_and(|m| m.contains("DEVICE_UNBOUND"))
    );
    assert_eq!(result["httpsStatus"], 200);
    assert_eq!(result["httpsBody"], "acknowledged");
    assert_eq!(result["httpsGroup"], "X25519MLKEM768");
    assert_eq!(result["tunnelGroup"], "X25519MLKEM768");
    assert_eq!(result["tunnelEcho"], "echo:bytes");
    assert!(
        result["metadataEndpoint"]
            .as_str()
            .is_some_and(|m| m.contains("NETWORK_EGRESS_HOST_DENIED")),
        "{result}"
    );
    assert!(
        result["privateAnswer"]
            .as_str()
            .is_some_and(|m| m.contains("NETWORK_EGRESS_ADDRESS_DENIED")),
        "{result}"
    );
    assert_eq!(storage.list("").expect("list"), Vec::<String>::new());
    assert_eq!(keyring.get("satellite/session").expect("get"), None);

    // (e) The log carries no keyring value, under any key, and no bearer token.
    let logs = logs.0.lock().expect("logs").clone();
    assert_eq!(logs.len(), 1);
    let (level, message, fields) = &logs[0];
    let text = format!("{message} {fields}");
    assert_eq!(*level, LogLevel::Info);
    assert!(!text.contains(install_key), "{text}");
    assert!(!text.contains("session-value-0042"), "{text}");
    assert!(!text.contains("abc.def"), "{text}");
    assert!(!text.contains("literal-password"), "{text}");
    assert_eq!(message, "using [REDACTED] and Bearer [REDACTED]");
    assert_eq!(fields["note"], "key=[REDACTED]");
    assert_eq!(fields["install"], "install-1");

    // (d) A JS guest stuck in a loop is stopped by the deadline.
    let deadline = SatelliteHost::with_engine(
        engine,
        SatelliteHostConfig {
            capabilities: all_capabilities(),
            timeout: Duration::from_millis(500),
            ..SatelliteHostConfig::default()
        },
    )
    .expect("host");
    let started = Instant::now();
    let error = deadline
        .invoke(&compiled, r#"{"mode":"spin"}"#)
        .await
        .expect_err("a spinning guest is stopped");
    assert!(
        matches!(error, SatelliteHostError::GuestTimedOut { .. }),
        "{error:?}"
    );
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "{:?}",
        started.elapsed()
    );
}

/// Resolves a fixed set of names, one address each.
struct ScriptedHosts(BTreeMap<&'static str, IpAddr>);

impl DnsResolver for ScriptedHosts {
    fn resolve(&self, host: String, _port: u16) -> DnsResolveFuture {
        let answer = self.0.get(host.as_str()).copied();
        Box::pin(async move {
            answer.map(|ip| vec![ip]).ok_or_else(|| {
                SatelliteHostError::EgressDenied(format!("unknown test host {host}"))
            })
        })
    }
}
