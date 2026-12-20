# Local runtime generation custody

Status: first slice. A creation record is written (advisory) by `createLocalRuntimeGenerationRetention().complete()`;
the lifecycle operations are library functions with no scheduled or automatic caller.

Compiled runtime generations (`<private root>/runtime/<64-hex>-<uuid>/`) are recorded
by the process-local inventory and retention modules. Nothing remains after the run
exits that says what a directory is, whether its roles are closed, or whether it can be
removed. `local-runtime-generation-custody.ts` adds that durable record and a conservative
lifecycle, reusing the existing bounded inventory visitor. It adds no new artifact platform.

## Contract

- A record is **data about one generation directory**. It never authorizes an operation.
  Every transition re-observes the directory and requires the recorded exact members.
- Records live outside the generation, in `<private root>/runtime-custody/<name>.json`
  (0600, atomic write), because a file inside would change that generation's inventory digest.
- `origin: created` is recorded from the owner's completed-generation inventory.
  `origin: legacy-observed` is an older directory observed after the fact: it proves current
  content, not provenance.
- Lifecycle: `recorded` -> `retired` -> `quarantined` -> `deleting` -> `deleted`.
  - **retire**: a named owner declares the current, fallback and recovery roles closed. Never by age.
  - **quarantine**: one atomic rename into `runtime-quarantine/`. `restore` reverses it.
  - **delete**: after an explicit grace period, unlink exactly the recorded files and remove
    exactly the recorded directories. No recursive removal. An unrecorded member stops it with
    nothing removed. Interrupted removal is held unresolved rather than resumed from absent members.
- Every step also requires a live-use check. The default probe combines `lsof +D` with the
  process command lines, because a process that already loaded its modules holds no open file.
  An undecidable probe throws; it never answers "free". The result is a point observation, not a lease.
- **Fail closed.** Membership hashes do not prove privacy or reproducibility. No original
  producer role classifier is wired here, so **every nonempty generation is held**, including
  ordinary generated code, source/maps, retained debug capsules, compiler memory and configuration.
  Only a completely empty generation can reach quarantine, restore or deletion. Recognized root names and absence of
  sensitive words grant nothing. No nonempty artifact recovery is qualified by this slice.
- **Role closure needs an authority decision.** `retire` requires an injected `authorizeRoleClosure(by, record)`
  that returns true. No real owner implementation is wired to that callback in this slice.
  There is no default, so without a caller that can establish who owns the run, retirement refuses.
  Quarantine, restore and deletion require that same original named authority again, after awaited
  input/probe checks, before mutations, and before successful publication/return. Held nonempty
  material refuses all three moving/removing operations. The actual caller must retain its original
  operational lease throughout; callback rechecks do not create a lease or wire a production owner.
  A point-in-time process probe does not establish pin, lease, fallback or recovery closure; that is
  the actual owner's responsibility, recorded by name as DATA only.
- **Minimum grace.** Deletion requires `graceMs >= 7 days` (`MINIMUM_DELETE_GRACE_MS`) since quarantine.
- **Timestamps.** All record timestamps must be finite canonical ISO values with ordered history.
  Invalid clocks, future quarantine and backwards time cannot satisfy the grace test. No special
  reproducible-cache exception is inferred for runtime generations.
- **Reconciliation.** Interrupted quarantine/restore only reconcile verified exact locations/content.
  A `deleting` record remains unresolved, even if neither expected location exists. Absence is not proof
  of owning removal. Preserve its full inventory/history; no successful deletion or reclaimed-byte credit.
- **Records stay small.** After deletion the per-member lists are dropped; digest, totals and recovery remain.
- **Ordinary write failure is advisory; partial publication is unresolved.** Ordinary failed
  metadata writes emit a code-only warning (`ARCHIMANCY_RUNTIME_GENERATION_CUSTODY_WRITE_FAILED`,
  no paths or causes). The warning says publication state was not established; it never asserts
  that a record is absent. A successful final hard link followed by failed temp-name retirement
  instead throws `RECORD_PUBLICATION_UNRESOLVED` unchanged and does not publish a retained token.
  That failure is retained against the original allocation; another completion call cannot erase it
  or turn a later `RECORD_EXISTS` into advisory success.
  The original error/cause and nonenumerable owner-private context retain the exact issued names,
  original writer descriptor identity and content digest. Those are issued facts, **not current
  reproof of either name**. Original owner/open-phase checks still govern successful completion.
  A separate 4 MiB serialized-record ceiling and capped single-link owner-0600 descriptor read
  bound individual control records independently of generation-body bounds.
- Recovery is recorded as allocated bytes removed plus volume free bytes before and after.
  Free space is descriptive only: APFS clones share blocks, so removing a clone frees nothing.

## Not covered

- Nothing calls retire, quarantine or delete automatically. A named owner or an explicit
  operator action must, and the host cleanup tool never does.
- Only generations that pass through `retention.complete()` get a creation record. A
  generation allocated without retention storage, and every older directory, has none; older
  ones can be recorded with `observeLegacyLocalRuntimeGenerationCustody`.
- Retiring the private-material part of a generation, and reuse of identical bundles across runs.

## Record compatibility and qualification limits

New records use `v1alpha2`. Existing `v1alpha1` records with either `privateMaterial` or
`heldMaterial` are read conservatively as held DATA, preserving their on-disk bytes and history.
An old false marker grants no nonprivate, reproducibility or role-closure proof. Only an explicit
subsequent transition writes the new version; unknown or malformed records refuse. No scan has
established whether actual old-version records exist.

Lifecycle functions have no scheduled/production caller. The source and neutral tests do not select
real retire/quarantine/restore/delete, enroll historical artifacts, establish original owner authority,
or qualify customer serving/performance. Restoring capacity must follow the existing host policy and
actual owning custody; no other owner's active claim or files are changed by this source slice.

The 4 MiB ceiling is per serialized control record/read, not a cumulative metadata-store
quota or physical reclaim guarantee. Retention reservations still account for the existing
generation bytes only. Failed temporary records and historical metadata remain retained;
no metadata eviction or automatic cleanup is introduced. Long-term aggregate control-store
lifetime/accounting and a genuine original role-closure owner remain future unselected work.

## Probe and descriptor refusals

The default probe calls lsof a no-match only on ordinary completed exit 1 with both stdout
and stderr empty. Permission errors, missing/odd output, timeout, signals or unexpected exit
shapes are undecided. Any positive PID observation remains held even on a partial scan.
Process-list warnings and empty output also refuse; no point observation supplies an owner lease.
The pure output classifier permits inert regression coverage without a process scan.

Custody record opens include `O_NONBLOCK` as well as `O_NOFOLLOW` before descriptor type checks,
so a FIFO can be refused without waiting for a writer. A bounded neutral FIFO regression is
prepared using the fixed OS mkfifo helper; it has not been executed or used as a runtime grant.

## Unresolved initial-publication disposition

If the final hard link succeeded but retiring the temporary name failed, preserve the issued names,
any remaining bytes, original error and writer-private context. Current link counts and existence
are not inferred from the error. An actually observed two-link record stays refused by the strict reader;
`RECORD_EXISTS` on fresh observation does not repair it. Do not call it absent, retry publication,
automatically unlink either name, replace the final record, or relax the single-link safeguard.
The issuing owner must retain it as an unresolved failed publication. A future separately selected
repair needs the original issued operation, current descriptor/content equality of both exact names,
actual current owning lease and applicable evidence/role holds; no such repair action is wired or
authorized by this slice. No recovery or successful accounting is inferred from the error metadata.

The default probe retains a caught original lsof error as its Error cause for owner-private
inspection (including the original stack). Its public message remains the fixed undecided code;
no stderr, paths, original error or private publication context is emitted by code-only warnings.
The inert command seam exercises the same production probe body without a subprocess; the maintained
default always binds real execFile. Existing failed ambient mock attempts are not repeated or credited.

## Private owner handoff and ordinary rendering

The currently unselected native workflow continuation still returns the same closed
`check=storage` / `check=storage-budget` public message. Its Error cause now retains the original
storage failure, including the original unresolved-publication context, after the prospective
allocation leaves the local stack. This private error chain is diagnostic data, not an allocation,
role, lease, runtime or recovery token. No private context is added to IPC or a passive DTO.

The inspected server issuer `compilerFailed` rethrows that exact owning error, without copying or
replacing its private chain. The inspected CLI `runCli` and Node-build failure catch render
`Error.message`, not the error object
or cause. No actual public logging sink/leak was established for these unselected lifecycle errors.
String and JSON checks alone nevertheless do not establish safe Node object rendering. Issued custody
and native-workflow errors now use a fixed `util.inspect.custom` hook, captured from their closed code.
Ordinary `util.inspect`, `%O` formatting and default Node Console output therefore omit cause, stack
and private publication fields; the private Error.cause, stack and context remain available to the
owning caller explicitly. Inert ordinary-Console and real-pipeline/child-seam controls are authored.

This is a rendering contract, **not a confidentiality barrier against code that holds the Error**.
Explicit cause/property traversal, custom serializers, structured-cloned Errors and inspection with
`customInspect:false` are outside the public rendering contract and must stay private. Callers must
emit only the fixed message or existing closed DATA projection across public/IPC boundaries. Do not
log those raw private properties, infer that nonenumerability hides Error.cause, or send the private
chain to user interfaces. No standard public formatter, new logging platform or alternate diagnostic
registry is introduced by this slice. No live workflow, compiler or recovery action is selected.
