# Checked documentation examples

Every complete code example shown in the docs lives here, in a folder that mirrors the page's path, for example
`building-blocks/behavior/workflows/application.ts`. Pages import examples with `?raw` and render them with
Starlight's `Code` component; see `../GUIDELINES.md`.

`bun run --cwd docs-site check:examples` typechecks every file here against the public packages' source and
fails if an example imports a package outside the public contract (`docs/v0.9-public-contract.json`).
