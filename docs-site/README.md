# Archimancy documentation site

This private workspace contains the versioned Archimancy documentation website.
It uses Astro and Starlight, emits static HTML, and builds a same-origin
Pagefind index.

```sh
bun run --cwd docs-site dev
bun run check:v09:docs
```

The v0.9 documentation site is served at the root of `https://archimancy.com/`
with Arc branding and public indexing enabled.

The Markdown RFPs in `../docs` remain design records. Pages under
`src/content/docs` are the ordinary product documentation and must not redefine
public contracts, maturity, or provider evidence.
