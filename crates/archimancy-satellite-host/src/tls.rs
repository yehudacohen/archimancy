//! Host-owned TLS egress (`host-tls` and `host-tunnel`): rustls with aws-lc-rs,
//! the Mozilla root set plus any configured extra roots, and the
//! X25519MLKEM768 hybrid post-quantum key exchange.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::Request;
use hyper_util::rt::TokioIo;
use rustls::NamedGroup;
use rustls::crypto::aws_lc_rs::{default_provider, kx_group};
use rustls::pki_types::{CertificateDer, ServerName};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use url::Url;

use crate::egress::{EgressPolicy, normalize_host, resolve_and_connect_tcp};
use crate::error::SatelliteHostError;

pub const DEFAULT_TLS_TIMEOUT: Duration = Duration::from_secs(30);
pub const DEFAULT_MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
pub const DEFAULT_MAX_OPEN_TUNNELS: usize = 32;
const MAX_TUNNEL_READ_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone)]
pub struct TlsPolicy {
    /// Offer only X25519MLKEM768 over TLS 1.3, so a peer without it fails the
    /// handshake. When false, X25519MLKEM768 is offered first and classical
    /// groups (and TLS 1.2) remain as fallback.
    pub pq_only: bool,
    /// DER root certificates trusted in addition to the Mozilla root set.
    pub extra_root_certs_der: Vec<Vec<u8>>,
    pub egress: EgressPolicy,
    pub default_timeout: Duration,
    pub max_response_bytes: usize,
    /// Open tunnels per invocation.
    pub max_open_tunnels: usize,
}

impl Default for TlsPolicy {
    fn default() -> Self {
        Self {
            pq_only: false,
            extra_root_certs_der: Vec::new(),
            egress: EgressPolicy::default(),
            default_timeout: DEFAULT_TLS_TIMEOUT,
            max_response_bytes: DEFAULT_MAX_RESPONSE_BYTES,
            max_open_tunnels: DEFAULT_MAX_OPEN_TUNNELS,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsSessionInfo {
    pub key_exchange_group: String,
    pub protocol_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpsHeader {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone)]
pub struct HttpsRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<HttpsHeader>,
    pub body: Option<Vec<u8>>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpsResponse {
    pub status: u16,
    pub headers: Vec<HttpsHeader>,
    pub body: Vec<u8>,
    pub tls: TlsSessionInfo,
}

fn client_config(policy: &TlsPolicy) -> Result<Arc<rustls::ClientConfig>, SatelliteHostError> {
    let mut provider = default_provider();
    provider.kx_groups = if policy.pq_only {
        vec![kx_group::X25519MLKEM768]
    } else {
        vec![
            kx_group::X25519MLKEM768,
            kx_group::X25519,
            kx_group::SECP256R1,
            kx_group::SECP384R1,
        ]
    };
    let versions: &[&'static rustls::SupportedProtocolVersion] = if policy.pq_only {
        &[&rustls::version::TLS13]
    } else {
        &[&rustls::version::TLS13, &rustls::version::TLS12]
    };

    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    for der in &policy.extra_root_certs_der {
        roots
            .add(CertificateDer::from(der.clone()))
            .map_err(|error| {
                SatelliteHostError::InvalidConfig(format!("extra root certificate: {error}"))
            })?;
    }

    let config = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(versions)
        .map_err(|error| SatelliteHostError::InvalidConfig(format!("TLS versions: {error}")))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

#[derive(Clone)]
pub struct HostTlsClient {
    policy: TlsPolicy,
    connector: TlsConnector,
}

impl HostTlsClient {
    pub fn new(policy: TlsPolicy) -> Result<Self, SatelliteHostError> {
        let connector = TlsConnector::from(client_config(&policy)?);
        Ok(Self { policy, connector })
    }

    pub fn policy(&self) -> &TlsPolicy {
        &self.policy
    }

    /// Opens TCP to the validated address of an allowlisted `host:port`, then
    /// completes a certificate-verified TLS handshake for `server_name` (the
    /// host by default).
    pub async fn connect_tls(
        &self,
        host: &str,
        port: u16,
        server_name: Option<&str>,
        timeout_ms: Option<u64>,
    ) -> Result<(TlsStream<TcpStream>, TlsSessionInfo), SatelliteHostError> {
        let timeout = timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(self.policy.default_timeout);
        let (tcp, _) = resolve_and_connect_tcp(host, port, &self.policy.egress, timeout).await?;

        let sni = normalize_host(server_name.unwrap_or(host));
        let server_name = ServerName::try_from(sni.clone()).map_err(|_| {
            SatelliteHostError::TlsHandshakeFailed(format!("invalid TLS server name {sni}"))
        })?;
        let stream = tokio::time::timeout(timeout, self.connector.connect(server_name, tcp))
            .await
            .map_err(|_| {
                SatelliteHostError::TlsHandshakeFailed(format!(
                    "handshake with {host}:{port} took over {} ms",
                    timeout.as_millis()
                ))
            })?
            .map_err(|error| {
                SatelliteHostError::TlsHandshakeFailed(format!(
                    "handshake with {host}:{port} failed: {error}"
                ))
            })?;

        let (_, connection) = stream.get_ref();
        let group = connection
            .negotiated_key_exchange_group()
            .map(|group| group.name());
        // The handshake cannot agree on a group the client did not offer; this
        // keeps pq_only true even if the offered groups are changed later.
        if self.policy.pq_only && group != Some(NamedGroup::X25519MLKEM768) {
            return Err(SatelliteHostError::TlsHandshakeFailed(format!(
                "pq_only refused key exchange group {group:?}"
            )));
        }
        let info = TlsSessionInfo {
            key_exchange_group: group.map_or_else(|| "unknown".into(), |g| format!("{g:?}")),
            protocol_version: connection
                .protocol_version()
                .map_or_else(|| "unknown".into(), |v| format!("{v:?}")),
        };
        Ok((stream, info))
    }

    /// One HTTP/1.1 request over host TLS. Only `https` URLs; redirects are
    /// returned to the guest, not followed; the `Host` header always names the
    /// URL's host.
    pub async fn https_request(
        &self,
        request: HttpsRequest,
    ) -> Result<HttpsResponse, SatelliteHostError> {
        let url = Url::parse(&request.url)
            .map_err(|error| invalid(format!("invalid URL {}: {error}", request.url)))?;
        if url.scheme() != "https" {
            return Err(invalid(format!("{} is not an https URL", request.url)));
        }
        let host = url
            .host_str()
            .ok_or_else(|| invalid(format!("{} has no host", request.url)))?;
        let port = url.port_or_known_default().unwrap_or(443);
        let timeout = request
            .timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(self.policy.default_timeout);
        let method = http::Method::from_bytes(request.method.as_bytes())
            .map_err(|_| invalid(format!("invalid HTTP method {}", request.method)))?;

        let mut builder = Request::builder()
            .method(method)
            .uri(&url[url::Position::BeforePath..url::Position::AfterQuery])
            .header(
                http::header::HOST,
                if url.port().is_some() {
                    format!("{host}:{port}")
                } else {
                    host.to_string()
                },
            );
        for header in &request.headers {
            if header.name.eq_ignore_ascii_case("host") {
                return Err(invalid(
                    "the Host header is set from the URL and cannot be overridden".into(),
                ));
            }
            builder = builder.header(header.name.as_str(), header.value.as_str());
        }
        let http_request = builder
            .body(Full::new(Bytes::from(request.body.unwrap_or_default())))
            .map_err(|error| invalid(format!("invalid request: {error}")))?;

        let millis = u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX);
        let (stream, tls) = self.connect_tls(host, port, None, Some(millis)).await?;
        let exchange = async {
            let (mut sender, connection) =
                hyper::client::conn::http1::handshake(TokioIo::new(stream))
                    .await
                    .map_err(|error| failed(format!("HTTP handshake failed: {error}")))?;
            let driver = tokio::spawn(connection);
            let response = sender
                .send_request(http_request)
                .await
                .map_err(|error| failed(format!("request failed: {error}")));
            let result = match response {
                Ok(response) => {
                    let status = response.status().as_u16();
                    let headers = response
                        .headers()
                        .iter()
                        .map(|(name, value)| HttpsHeader {
                            name: name.as_str().to_string(),
                            value: String::from_utf8_lossy(value.as_bytes()).into_owned(),
                        })
                        .collect();
                    Limited::new(response.into_body(), self.policy.max_response_bytes)
                        .collect()
                        .await
                        .map(|body| (status, headers, body.to_bytes().to_vec()))
                        .map_err(|error| {
                            failed(format!(
                                "response body failed or exceeded {} bytes: {error}",
                                self.policy.max_response_bytes
                            ))
                        })
                }
                Err(error) => Err(error),
            };
            driver.abort();
            result
        };
        let (status, headers, body) = tokio::time::timeout(timeout, exchange)
            .await
            .map_err(|_| failed(format!("request took over {} ms", timeout.as_millis())))??;
        Ok(HttpsResponse {
            status,
            headers,
            body,
            tls,
        })
    }
}

fn invalid(message: String) -> SatelliteHostError {
    SatelliteHostError::EgressDenied(format!("NETWORK_EGRESS_URL_INVALID: {message}"))
}

fn failed(message: String) -> SatelliteHostError {
    SatelliteHostError::EgressDenied(format!("NETWORK_EGRESS_REQUEST_FAILED: {message}"))
}

/// Opaque TLS byte streams a guest opened during one invocation. Dropped,
/// and so closed, with the invocation's store.
pub(crate) struct TunnelRegistry {
    next_id: u64,
    tunnels: HashMap<u64, TlsStream<TcpStream>>,
    max_open: usize,
}

impl TunnelRegistry {
    pub(crate) fn new(max_open: usize) -> Self {
        Self {
            next_id: 1,
            tunnels: HashMap::new(),
            max_open,
        }
    }

    pub(crate) fn has_capacity(&self) -> Result<(), String> {
        if self.tunnels.len() >= self.max_open {
            return Err(format!(
                "TUNNEL_LIMIT_EXCEEDED: at most {} tunnels may be open",
                self.max_open
            ));
        }
        Ok(())
    }

    pub(crate) fn insert(&mut self, stream: TlsStream<TcpStream>) -> Result<u64, String> {
        self.has_capacity()?;
        let id = self.next_id;
        self.next_id += 1;
        self.tunnels.insert(id, stream);
        Ok(id)
    }

    fn stream(&mut self, id: u64) -> Result<&mut TlsStream<TcpStream>, String> {
        self.tunnels
            .get_mut(&id)
            .ok_or_else(|| format!("TUNNEL_NOT_FOUND: no open tunnel {id}"))
    }

    pub(crate) async fn write(&mut self, id: u64, data: &[u8]) -> Result<u64, String> {
        let stream = self.stream(id)?;
        stream
            .write_all(data)
            .await
            .map_err(|error| format!("TUNNEL_WRITE_FAILED: {error}"))?;
        stream
            .flush()
            .await
            .map_err(|error| format!("TUNNEL_WRITE_FAILED: {error}"))?;
        Ok(data.len() as u64)
    }

    pub(crate) async fn read(
        &mut self,
        id: u64,
        max_bytes: u32,
        timeout_ms: u32,
    ) -> Result<Vec<u8>, String> {
        let stream = self.stream(id)?;
        let mut buffer = vec![0u8; (max_bytes as usize).min(MAX_TUNNEL_READ_BYTES)];
        let read = tokio::time::timeout(
            Duration::from_millis(u64::from(timeout_ms)),
            stream.read(&mut buffer),
        )
        .await
        .map_err(|_| format!("TUNNEL_READ_TIMEOUT: nothing arrived within {timeout_ms} ms"))?
        .map_err(|error| format!("TUNNEL_READ_FAILED: {error}"))?;
        buffer.truncate(read);
        Ok(buffer)
    }

    pub(crate) async fn close(&mut self, id: u64) -> Result<(), String> {
        let mut stream = self
            .tunnels
            .remove(&id)
            .ok_or_else(|| format!("TUNNEL_NOT_FOUND: no open tunnel {id}"))?;
        let _ = stream.shutdown().await;
        Ok(())
    }
}
