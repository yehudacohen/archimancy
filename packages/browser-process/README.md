# Local browser process providers

`localMoliBrowserEngine` and `localChromiumBrowserEngine` launch pinned browser executables through the configured `ProcessActorRuntime`. `createLocalBrowserFixtureEgress` maps explicit HTTP `.test` origins to fixture-owned loopback ports and checks each request against the current grant. Its protocol surface is HTTP GET, HEAD and bounded POST.

The browser subprocess is a development plain process. Its CDP gateway is single-use, expires with the actor lease and admits a limited command set. The fixture proxy denies HTTPS tunnels and protocol upgrades. Use an isolated qualified process provider for public or principal-bearing sources.
