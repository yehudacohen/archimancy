# Supervised Vite listener

The local supervisor allocates a loopback port and probes its IPv4 HTTP endpoint.
Vite does not consume the process HOST variable automatically; on hosts where
localhost resolves to IPv6, its default listener can become unreachable to that
probe even after Vite reports ready.

During serve, the maintained Archimancy Vite adapter now consumes the supervisor's
ARCHIMANCY_LOCAL_URL, HOST and PORT as one validated binding. It configures
127.0.0.1, the exact allocated port and strictPort. Inconsistent or non-loopback
bindings fail without printing their values. A port collision fails startup rather
than moving the listener away from declared routing and health checks. Standalone
serve without a supervisor URL and production builds retain their own configuration.

Owner regressions exercise the plugin hook, actual Vite IPv4 HTTP reachability and
occupied-port rejection in a disposable directory with env/config loading disabled.
The empty fixture's HTTP 404 proves transport only. Application hydration, health,
authorization and browser acceptance require the installed consumer campaign.
