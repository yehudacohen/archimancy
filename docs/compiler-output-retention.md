# Compiler output retention

New, compiler-owned run directories immediately below `.archimancy/check`,
`.archimancy/generated`, or `.archimancy/web-artifacts` keep the last **three completed
runs** by default. Programmatic compilation can set
`artifactStorage.maxCompletedRuns` to an integer from 1 through 50.

Both successful and failed completed runs count toward the limit. The current
run is preserved. Active runs, unowned or malformed-marker directories, symlinked
trees, and trees containing `state`, `local`, `runtime`, or `deploy` are preserved.
These protected paths are never retention roots, including nested lookalikes.
Directory identity and completion ownership are checked again after the awaited
quarantine scan; replacements are preserved. These pathname checks are not a
kernel-atomic sandbox against arbitrary later writes by another same-UID process.

To pin a completed run for review or another consumer, create
`.archimancy-output-pin` inside it. Remove that pin only when those references have
been retired. Retention is a generated-output policy, not a deployment or runtime
teardown mechanism.

This policy is prospective: existing directories without compiler ownership and
completion markers are not adopted or deleted. Use a fresh unique run path for
checks; reopening a managed run is refused. Output outside these three categories
retains its existing lifecycle. Explicit ephemeral output is unchanged.

Vite's current generated files and browser/server web manifests use stable paths
and overwrite their prior compiler-owned contents; they are not historical run
directories and are not pruned by this policy. `.archimancy/state`, `local`, `runtime`,
and `deploy` remain separate and untouched.
