# Unselected outer-build integration Source

This directory is compiler-owned implementation work outside the publishable
`src` tree. It is not an application Source alias or an installed import route.
Nothing here is exported or selected by normal, installed or warm compilation.
The frozen 74a9 compiler Source/build/artifact identities do not include it.

`application-build-input-loader.ts` fills one concrete missing producer seam:
it supplies descriptor-bound bytes to the parser and records those same bytes
through the existing ArtifactWitnessSession transformed/plugin-byte contract.
It deliberately does not call session.file: that passive API rereads a resolved
pathname and absorbs its own reproof/close failures. No second body read is
authorized by this loader. Its virtual digest labels are not file witnesses;
actual fresh guarded replay is mandatory before publication/commit AND on
EVERY prospective cache hit. The existing cache publish method revalidates
file witnesses only; it does not perform that virtual replay for its caller.
This producer therefore supplies no complete-witness/closed flag or hit. The existing cache requires more
than a post-build file hash: native file reads otherwise are not witnessed.
The plugin must be last and single-build. Setup verifies its exact last-plugin
identity before registering any interception, preserving later load policy. A final metafile screen marks earlier
plugin/virtual/unknown inputs unclosed; unsupported loads fall through and
cannot qualify reuse. Its private read budget includes its one descriptor stream
and growth probe. Parser success and transformed-byte registration follow close
and a final metadata-only name check; a known replacement fails the callback. This bounds its extra witness I/O, not native build I/O.

Remaining concrete adapter work: actual resolver replay and complete plugin /
configuration / toolchain identities, stable output placement across generations,
persistent last-good graph/baseline storage, surgical emission integration, and
outer Alchemy/normal CLI wiring. Existing byte-cache and output-publisher
contracts are reused where they fit; neither is a graph/authority store.
Real esbuild semantic equivalence, native behavior, independent-process reuse
and customer performance are unqualified. No CompleteArtifactBuildWitness,
configurationClosed/resolutionsClosed/pluginLoadsClosed flag or hit is issued.

The byte producer and callback observer share the exact supported empty-attribute
DATA predicate. Plain/null-prototype empty maps are accepted; inherited fields,
proxies and absent maps stay unclosed before byte reads. Current SDK callbacks
supply an explicit map; absence does not imply a supported older/default shape.
No observation hook is invoked to decide this predicate.
