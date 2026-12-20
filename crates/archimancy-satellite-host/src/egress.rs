//! Default-deny outbound egress: an exact host-and-port allowlist, and a
//! private/special address guard applied to the address that is dialed.
//!
//! A host name is resolved once, every answer is checked, and the socket is
//! opened to the checked IP. Nothing resolves the name again between the check
//! and the connect, so a DNS answer that changes (rebinding) cannot redirect
//! the connection.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpStream;

use crate::error::SatelliteHostError;

pub type DnsResolveFuture =
    Pin<Box<dyn Future<Output = Result<Vec<IpAddr>, SatelliteHostError>> + Send>>;

/// Resolves host names for egress. Shells may inject their platform resolver.
pub trait DnsResolver: Send + Sync {
    fn resolve(&self, host: String, port: u16) -> DnsResolveFuture;
}

/// The operating system resolver (`getaddrinfo` through Tokio).
#[derive(Debug, Default)]
pub struct SystemDnsResolver;

impl DnsResolver for SystemDnsResolver {
    fn resolve(&self, host: String, port: u16) -> DnsResolveFuture {
        Box::pin(async move {
            let addrs = tokio::net::lookup_host((host.as_str(), port))
                .await
                .map_err(|error| {
                    denied(format!(
                        "NETWORK_EGRESS_ADDRESS_DENIED: DNS resolution failed for {host}: {error}"
                    ))
                })?;
            Ok(addrs.map(|addr| addr.ip()).collect())
        })
    }
}

/// One approved destination. Private and special addresses are refused unless
/// this rule pins them explicitly; when `pinned_ips` is not empty, every
/// resolved address must be one of them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllowedEgressRule {
    pub host: String,
    pub port: u16,
    pub pinned_ips: Vec<IpAddr>,
}

impl AllowedEgressRule {
    pub fn new(host: impl AsRef<str>, port: u16) -> Self {
        Self {
            host: normalize_host(host.as_ref()),
            port,
            pinned_ips: Vec::new(),
        }
    }

    pub fn with_pinned_ips(mut self, ips: Vec<IpAddr>) -> Self {
        self.pinned_ips = ips;
        self
    }
}

#[derive(Clone)]
pub struct EgressPolicy {
    pub allowed: Vec<AllowedEgressRule>,
    pub resolver: Arc<dyn DnsResolver>,
}

impl std::fmt::Debug for EgressPolicy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EgressPolicy")
            .field("allowed", &self.allowed)
            .finish_non_exhaustive()
    }
}

impl Default for EgressPolicy {
    fn default() -> Self {
        Self {
            allowed: Vec::new(),
            resolver: Arc::new(SystemDnsResolver),
        }
    }
}

impl EgressPolicy {
    pub fn allow(mut self, rule: AllowedEgressRule) -> Self {
        self.allowed.push(rule);
        self
    }

    pub fn with_resolver(mut self, resolver: Arc<dyn DnsResolver>) -> Self {
        self.resolver = resolver;
        self
    }
}

pub fn normalize_host(host: &str) -> String {
    let trimmed = host.trim().trim_end_matches('.').to_ascii_lowercase();
    trimmed
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .map(str::to_string)
        .unwrap_or(trimmed)
}

/// True for loopback, private, link-local (including cloud metadata),
/// carrier-grade NAT, unspecified, documentation, benchmarking, multicast and
/// reserved addresses, and for IPv6 forms that embed an IPv4 address
/// (IPv4-mapped, IPv4-compatible, NAT64).
pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    a == 0 // 0.0.0.0/8
        || a == 10 // 10.0.0.0/8
        || (a == 100 && (64..=127).contains(&b)) // 100.64.0.0/10
        || a == 127 // 127.0.0.0/8
        || (a == 169 && b == 254) // 169.254.0.0/16
        || (a == 172 && (16..=31).contains(&b)) // 172.16.0.0/12
        || (a == 192 && b == 0 && (c == 0 || c == 2)) // 192.0.0.0/24, 192.0.2.0/24
        || (a == 192 && b == 168) // 192.168.0.0/16
        || (a == 198 && (b == 18 || b == 19)) // 198.18.0.0/15
        || (a == 198 && b == 51 && c == 100) // 198.51.100.0/24
        || (a == 203 && b == 0 && c == 113) // 203.0.113.0/24
        || a >= 224 // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved and broadcast
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4); // ::ffff:0:0/96
    }
    let segments = ip.segments();
    segments[0..6] == [0, 0, 0, 0, 0, 0] // ::/96 (unspecified, loopback, IPv4-compatible)
        || (segments[0] == 0x0064 && segments[1] == 0xff9b) // 64:ff9b::/96 and 64:ff9b:1::/48 NAT64
        || (segments[0] & 0xfe00) == 0xfc00 // fc00::/7 unique local
        || (segments[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
        || (segments[0] & 0xff00) == 0xff00 // ff00::/8 multicast
        || (segments[0] == 0x2001 && segments[1] == 0x0db8) // 2001:db8::/32 documentation
}

/// Checks `host:port` against the allowlist, resolves it once and checks
/// every answer. Returns the one address the caller must dial.
pub async fn resolve_and_validate_target(
    host: &str,
    port: u16,
    policy: &EgressPolicy,
) -> Result<SocketAddr, SatelliteHostError> {
    let host = normalize_host(host);
    if host.is_empty() || port == 0 {
        return Err(denied(format!(
            "NETWORK_EGRESS_URL_INVALID: {host}:{port} is not a valid destination"
        )));
    }
    let rule = policy
        .allowed
        .iter()
        .find(|rule| rule.host == host && rule.port == port)
        .ok_or_else(|| {
            denied(format!(
                "NETWORK_EGRESS_HOST_DENIED: {host}:{port} is not in the egress allowlist"
            ))
        })?;

    let candidates = match host.parse::<IpAddr>() {
        Ok(literal) => vec![literal],
        Err(_) => policy.resolver.resolve(host.clone(), port).await?,
    };
    let Some(first) = candidates.first().copied() else {
        return Err(denied(format!(
            "NETWORK_EGRESS_ADDRESS_DENIED: no addresses for {host}"
        )));
    };

    // Every answer is checked, so a public address cannot carry a private one
    // in the same response.
    for ip in &candidates {
        let pinned = rule.pinned_ips.contains(ip);
        if !rule.pinned_ips.is_empty() && !pinned {
            return Err(denied(format!(
                "NETWORK_EGRESS_DNS_REBIND_DENIED: {host} resolved to {ip}, which is not pinned"
            )));
        }
        if is_blocked_ip(*ip) && !pinned {
            return Err(denied(format!(
                "NETWORK_EGRESS_ADDRESS_DENIED: {host} resolved to private or special address {ip}"
            )));
        }
    }

    Ok(SocketAddr::new(first, port))
}

/// Validates the destination and connects to exactly the validated address.
pub async fn resolve_and_connect_tcp(
    host: &str,
    port: u16,
    policy: &EgressPolicy,
    timeout: Duration,
) -> Result<(TcpStream, SocketAddr), SatelliteHostError> {
    let target = resolve_and_validate_target(host, port, policy).await?;
    let stream = tokio::time::timeout(timeout, TcpStream::connect(target))
        .await
        .map_err(|_| {
            denied(format!(
                "NETWORK_EGRESS_TIMEOUT: connecting to {target} took over {} ms",
                timeout.as_millis()
            ))
        })?
        .map_err(|error| {
            denied(format!(
                "NETWORK_EGRESS_CONNECT_FAILED: connecting to {target} failed: {error}"
            ))
        })?;
    Ok((stream, target))
}

fn denied(message: String) -> SatelliteHostError {
    SatelliteHostError::EgressDenied(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_special_ranges_and_allows_public_ones() {
        let blocked = [
            "0.0.0.0",
            "0.12.34.56",
            "10.0.0.1",
            "10.255.255.254",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.0.0.53",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.0.0.8",
            "192.0.2.1",
            "192.168.0.1",
            "198.18.0.1",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::10.0.0.1",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "febf::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:172.16.0.5",
            "::ffff:192.168.1.10",
            "::ffff:169.254.169.254",
            "::ffff:0.0.0.1",
            "64:ff9b::127.0.0.1",
            "64:ff9b::10.0.0.1",
            "64:ff9b::93.184.216.34",
            "64:ff9b:1::1",
        ];
        for addr in blocked {
            let ip: IpAddr = addr.parse().expect("valid IP literal");
            assert!(is_blocked_ip(ip), "expected {addr} to be blocked");
        }

        let allowed = [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "100.63.255.255",
            "100.128.0.1",
            "172.15.255.255",
            "172.32.0.1",
            "::ffff:93.184.216.34",
            "2606:2800:220:1:248:1893:25c8:1946",
        ];
        for addr in allowed {
            let ip: IpAddr = addr.parse().expect("valid IP literal");
            assert!(
                !is_blocked_ip(ip),
                "expected public IP {addr} to be allowed"
            );
        }
    }
}
