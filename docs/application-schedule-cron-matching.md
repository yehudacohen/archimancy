# Numeric five-field cron matching

Application schedules accept five numeric fields: minute (0–59), hour (0–23),
day of month (1–31), month (1–12), and day of week (0–6, Sunday zero). Existing
validation admits lists, ranges, wildcards and positive steps; names, seconds,
descriptors and provider-specific extensions are outside this surface.
Lists require nonempty members, ranges require both numeric endpoints, and
steps must be positive integers. Missing endpoints never become numeric zero.

The deterministic runtime must preserve these calendar meanings:

- Minute, hour and month must all match.
- When both day fields are restricted, either day of month or day of week
  matching is sufficient. An expression such as 0 9 1 * 1 means 09:00 on the
  first of each month and every Monday; Monday on the first emits once.
- An unstepped wildcard day field, including */1 or a list containing one,
  leaves the other day field in control. A wildcard with step greater than one
  is restricted; an explicit full numeric range is also restricted.
- N/step expands from N through the field maximum without wrapping. For example,
  5/10 in the minute field selects 5, 15, 25, 35, 45 and 55. Explicit ranges such
  as 5-25/10 remain bounded by their end.
- Both day tests use the selected IANA timezone, not the UTC calendar date.
  Existing occurrence identity, admission, misfire, overlap and retry handling
  still apply after calendar selection.

The source correction changes the deterministic matcher only. Existing
Kubernetes and Hatchet adapters forward explicit expressions unchanged; their
provider qualification and timezone restrictions remain separate. This is not
a live provider, DST-transition, exact packed consumer or performance result.

The compatibility comparison uses the actual
[Kubernetes v1.34 CronJob parser call](https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/cronjob/cronjob_controllerv2.go)
and its pinned robfig/cron v3.0.1
[day matching](https://github.com/robfig/cron/blob/v3.0.1/spec.go) and
[field parser](https://github.com/robfig/cron/blob/v3.0.1/parser.go).
These establish the day-union, wildcard and single-start step behavior for the
already accepted numeric subset; they do not widen Archimancy grammar.

Neutral regressions register fixed schedules through the public API and tick
one injected minute. They check actual succeeded receipts, handler timestamps,
non-matches, duplicate suppression and timezone calendar boundaries without
timers, provider clients, network or external resources.


## Source qualification boundary

Source regression profiles reuse the maintained workspaceAliases resolver from
vitest.workspace-aliases.ts, as the normal Vitest profile does. Package exports
otherwise resolve to dist, which may predate the source correction. The public
schedule API binding control compares the actual exported functions with their
maintained source definitions; it fails when that source resolution is removed.
This checks the test boundary without replacing calendar assertions or claiming
that old built artifacts contain the correction. Exact artifact adoption still
requires its own evidence.
