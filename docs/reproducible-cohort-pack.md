# Reproducible source cohort packs

`scripts/pack-source-cohort.mjs` is the owner-local, non-publishing receipt
path for the 66 publishable packages. It requires the repository-pinned Bun
version, a source-clean tree, and an explicit fresh output directory whose
name contains `cohort-pack`. Every pinned Bun invocation disables automatic
`.env` loading; package prepack provenance checks remain enabled. The script
validates the catalog-to-filename mapping, packs in maintained dependency order
twice, compares archive bytes, sizes,
SHA-256 values and `tar -tvzf` member metadata, and emits a filename-sorted
`hash  filename` manifest (the standard `shasum -a 256` line order). The output is disposable and must not be
used as a product lock or publication authority.


Public archive regular files use `0644`; only CLI/create-archimancy `bin.js`
entries use `0755`. Canonical and focused builders copy public output into
exclusive new file descriptors and apply that mode to the SAME descriptor
before close. Existing paths refuse. There is no directory-based chmod grant,
permission walk, installed/archive repair or ambient umask change. Producer
directories can remain private `0700`; package archives contain regular members.

The source/asset selection is the existing build copy selection. The copier
forwards bytes opaquely with bounded buffers; it never evaluates, inspects or
logs them. Unknown private names, symlinks/hardlinks, writable/foreign sources and
path/descriptor drift refuse. The two exact public `.env.example` scaffolds are
copied in their existing public-template role. Permission/pre-pack checks are
metadata-only. Failed focused public-copy custody preserves its owned build
scratch instead of removing uncertain state.

Fixed bootstrap and portable manifest files also get `0644` only on their
exclusive new descriptors. New build provenance uses the same constructor;
refreshing already-public provenance keeps the existing write path without a
mode change. The canonical packer checks regular-file modes read-only before
each pack. New canonical builds/archives and normal-installer mode correspondence
remain required. Do not rewrite released6222 archives or chmod installed packages.
The rejected directory-token implementation never ran and remains in Git/report
history; replacement regressions cover both reviewed awaited windows, including
a genuine EXCL-removal control on owned neutral scratch.
