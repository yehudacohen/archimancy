# Rust Runtime Crates

The Rust workspace owns deployable Kubernetes and satellite host runtime behavior for `archimancy`.

- `archimancy-operator-host` is the operator process entrypoint and host composition layer.
- `archimancy-runtime-bridge` owns the kube-rs/Wasmtime boundary for invoking handler components and applying operation plans.
- `archimancy-runtime-contract` consumes the generated ABI and payload schema contract emitted from TypeScript.
- `archimancy-satellite-contract` holds the `archimancy:satellite` WIT world (generated from `@archimancy/runtime-contract`) and its capability names.
- `archimancy-satellite-host` is the Wasmtime host library and headless CLI for satellite components: only granted host
  interfaces, host-owned TLS egress (X25519MLKEM768, exact allowlist, private-address guard on the dialed address), and
  keyring, storage, device and log backends a desktop or mobile shell injects.

The structural rule is that TypeScript packages define authoring APIs, compiler contracts, and generated
artifacts, while these Rust crates own Kubernetes watches, work queues, runtime validation, status
patching, server-side apply, retries, requeues, finalizers, events, metrics, logs, and handler execution.
