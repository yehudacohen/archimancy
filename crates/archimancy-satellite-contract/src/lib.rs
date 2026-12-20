//! The `archimancy:satellite` WIT world and its capability names.
//!
//! `wit/archimancy-satellite.wit` is generated from `@archimancy/runtime-contract`
//! (`bun run generate:runtime-contract`); `check:runtime-contract` fails when
//! it is stale. This crate has no dependencies so a guest toolchain can use it
//! without pulling in a host runtime.

pub const SATELLITE_CONTRACT_VERSION: &str = "archimancy.satellite-contract/v1alpha1";
pub const SATELLITE_WIT_SOURCE: &str = include_str!("../wit/archimancy-satellite.wit");

/// One host interface a satellite guest may import. A host links only the
/// interfaces its policy grants; a guest importing any other is refused
/// before it is instantiated.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SatelliteCapability {
    HostTls,
    HostTunnel,
    HostKeyring,
    HostStorage,
    HostDevices,
    HostRuntime,
}

impl SatelliteCapability {
    pub const ALL: [Self; 6] = [
        Self::HostTls,
        Self::HostTunnel,
        Self::HostKeyring,
        Self::HostStorage,
        Self::HostDevices,
        Self::HostRuntime,
    ];

    /// The interface name inside the `archimancy:satellite` package, as `--allow` takes it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::HostTls => "host-tls",
            Self::HostTunnel => "host-tunnel",
            Self::HostKeyring => "host-keyring",
            Self::HostStorage => "host-storage",
            Self::HostDevices => "host-devices",
            Self::HostRuntime => "host-runtime",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|capability| capability.name() == name)
    }

    /// Resolves a component import such as `archimancy:satellite/host-tls` (an
    /// optional `@version` suffix is ignored).
    pub fn from_wit_import(import: &str) -> Option<Self> {
        let unversioned = import.split('@').next().unwrap_or(import);
        unversioned
            .strip_prefix("archimancy:satellite/")
            .and_then(Self::from_name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_capability_is_an_interface_imported_by_the_world() {
        for capability in SatelliteCapability::ALL {
            assert!(
                SATELLITE_WIT_SOURCE.contains(&format!("interface {} {{", capability.name())),
                "{} is not declared",
                capability.name()
            );
            assert!(
                SATELLITE_WIT_SOURCE.contains(&format!("  import {};", capability.name())),
                "{} is not imported by the world",
                capability.name()
            );
            assert_eq!(
                SatelliteCapability::from_wit_import(&format!(
                    "archimancy:satellite/{}",
                    capability.name()
                )),
                Some(capability)
            );
        }
        assert_eq!(
            SATELLITE_WIT_SOURCE.matches("  import ").count(),
            SatelliteCapability::ALL.len()
        );
        assert_eq!(
            SatelliteCapability::from_wit_import("wasi:filesystem/types"),
            None
        );
        assert_eq!(
            SatelliteCapability::from_wit_import("other:satellite/host-tls"),
            None
        );
    }
}
