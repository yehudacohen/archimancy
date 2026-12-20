# Agent Substrate process host

The process host uses the v1.0.0 `substrate.ateapi.v1.Control` client for a selected atespace. Its application provides a private router binding and immutable actor template registrations. The provider stores the physical actor UID and fence in its selected private object store. It registers the exact per-actor TLS destinations before calling ResumeActor. Replacements and cleanup use the observed UID and version.

This branch's binding covers start, observation, a scoped endpoint and destroy. Native process snapshots, credential injection and exec require separate provider qualification. The TypeKro installation and its Kubernetes resources have a separate lifecycle.
