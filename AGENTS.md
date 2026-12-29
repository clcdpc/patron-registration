# Patron registration repository instructions

## Scope and implementation

Read the request, linked issues, approved decisions and relevant code and tests.
Identify what must change, what must keep working and which outcomes to prevent.
Preserve unrelated work.

### Design and proportionality

Choose the simplest complete solution. Distinguish required outcomes and
explicit constraints from examples, defaults and suggested approaches. Use
engineering judgment for open choices. Justify new restrictions, dependencies
or abstractions with a concrete need or credible failure. Prefer existing
platform capabilities. Avoid speculative compatibility layers and historical
state models.

Give each piece of mutable state one owner. Derive displayed values, controls
and feedback from it. Trace shared callers and correct the cause across affected
paths. When successive fixes expose related failures, trace where state diverges
before adding another exception. For example, follow a setting from its loaded
value through editing, submission and recovery. Simplify the affected path when
that removes a shared cause. Preserve meaningful distinctions and defer unrelated
redesign.

## Branches, batches and delivery

- Start new work from current `origin/master` on `codex/i<number>-<description>`
  for issue work or `codex/<description>` otherwise. Continue follow-ups on the
  existing PR branch.
- Handle related issues sequentially in one checkout and PR unless directed
  otherwise. Check each issue as you go. Review the full diff and verify the
  combined behavior before delivery.
- Inspect staged and unstaged changes. For PR work, make logical commits, push
  the branch and open or update the PR against `master`. Leave it unmerged.
  Direct pushes to `master`, merges, release tags, publishing and deployment
  each require explicit authorization.

## C# formatting

Use braces for control flow. Keep straightforward declarations, calls, logging,
conditions and constructor expressions on one line when easy to scan, including
named arguments and `ConfigureAwait(false)`. Lines around 180 characters or
occasionally longer are fine. Wrap for comprehension. Keep multi-entry
initializers, switch expressions, multi-step LINQ and complex conditions
vertical. Keep each LINQ operation compact. Separate logical operations with
blank lines.

## Patron registration

- Trace changes through MVC binding, selected-branch validation, transformation
  and the final PAPI request. Recheck branch eligibility on the server. Use the
  selected branch's settings and credentials. Preserve binding errors when
  revalidating and check affected standard, school, e-card, student and teacher
  paths.
- Keep `PrepareSubmission` non-mutating. Reject binding and validation errors
  before `ExecutePreparedSubmission`. Check the captured request and verify
  that rejected submissions cause no patron creation, email or success history
  writes. If a create call returns no response, the patron may already exist.
  Never retry blindly.
- Use synthetic data. Keep credentials, preview tokens, sensitive values, real
  patron details, barcodes and raw PAPI responses out of logs, test artifacts,
  commits and PRs.

## Settings administration

Follow [ADMINISTRATION.md](ADMINISTRATION.md) for the detailed contracts.

- Enforce role, organization, form and sensitive-setting permissions on every
  administration read and write. Treat selectors and hidden inputs as untrusted.
  Use the catalog as the write allowlist. Check restricted drafts and audit
  visibility for both global and library administrators.
- Share resolution across registration, administration and previews. Resolve
  branch, library, then system, checking the named form before the default at
  each level. Distinguish an explicit blank, removal of an override and no
  change. Verify the effective value at the operational branch.
- Preserve scope version checks, atomic saves, audit records and cache generation
  updates. Draft-only edits leave live settings unchanged. A failed cache refresh
  after commit must preserve the successful write result.
- Revalidate preview links and branch eligibility. Invalid previews must fail
  closed. Safe preview validates without creating patrons, sending email or
  writing success history. Live preview requires explicit link permission and
  successful admission against the current generation before using the
  captured snapshot.
- Follow [database/AGENTS.md](database/AGENTS.md) for database changes. Keep
  [the SQL update](database/settings-administration.sql) rerunnable and atomic.
  Keep deployment separate from application startup.

## Browser behavior and accessibility

Use native controls, Razor encoding and safe DOM APIs. Preserve server-side
validation and HTML sanitization. Keep labels, errors, status announcements
and focus consistent with visible state. Exercise keyboard navigation in both
directions, dismissal and focus restoration, pointer input, narrow layouts
and zoom where affected.

Distinguish temporary edits, changes pending in the browser, shared drafts
and live values. Check what review and save actually submit. Exercise cancel,
discard, navigation and failed saves. Verify that stale responses cannot undo
a newer branch selection or edit.

For accessibility findings, identify the affected task, the barrier and the
applicable requirement or established interaction. Separate demonstrated
barriers from preferences about layout, wording or interaction design.

## Regression evidence

Reproduce defects before editing where practical. Test the corrected behavior,
a working control and relevant failure or recovery paths. Prefer representative
transitions and observable outcomes. Combine cases where controls or states
interact or a known regression warrants it. Avoid exhaustive combinations
of unrelated settings.

Prefer rendered output, browser interaction and captured requests over checks
for private function names, exact expressions, incidental markup or CSS formatting.
Use source checks when they protect a specific contract. A static browser fixture
alone cannot establish what Razor renders or MVC binds. Verify the relevant
boundary when it affects the outcome. Investigate failures before changing
assertions. Replace redundant checks only with equivalent or stronger coverage.
For documentation changes, check links and claims against the target tree.

- Build with `dotnet build src/Clc.PatronRegistration.sln`. Run [`./test.sh`](test.sh)
  from the root for JavaScript and deterministic .NET tests. For full SQL
  coverage, set `PATRON_REGISTRATION_TEST_SQL_CONNECTION_STRING` to a disposable
  SQL Server as in [deterministic CI](.github/workflows/deterministic.yml).
  The fixtures create and drop databases. Check for skipped tests.
- For settings UI changes, check [the Playwright scripts](src/playwright/package.json).
  If `test:settings` is available, run `npm ci`, `npx playwright install chromium firefox`
  and `npm run test:settings` in `src/playwright`. The registration spec submits
  a form. Verify isolation before running it. Report manual visual and assistive
  technology checks separately from automated coverage.
- Follow [REGISTRATION_TESTING.md](REGISTRATION_TESTING.md) for release validation.
  Never run live registration or contact live providers without explicit
  authorization. The protected DEVELOPMENT smoke test can create one patron.
  Preserve the opt-in and host checks. Never rerun a possibly successful create.

## Independent review and PR closure audits

For a closure audit or merge-readiness review, a PR number is sufficient.
Keep the review read-only unless directed otherwise. Preserve the checkout,
isolate probes and leave published feedback and PR state untouched.

1. Fetch the published head and target. Record both SHAs, the merge base and
   the revision actually tested. Read the PR, issues, decisions, discussion
   and earlier findings. Map each approved requirement to evidence.
2. Inspect every changed file and reassess the full contract on every pass.
   Check shared callers, failure paths, fixture fidelity and weakened assertions.
   On follow-ups, check fixes together and recheck previously passing behavior.
   Reproduce material findings and compare with the base.
3. Reuse evidence while its inputs and assumptions hold. Run missing or
   invalidated checks and investigate credible concerns. Preserve required gates.
   Distinguish fresh results, prior evidence, skips and unverified claims.
   Recheck both remote tips and reconcile changes before the verdict.
4. Report one verdict covering the candidate, requirements, evidence,
   limitations and each assessment below.

| Assessment | Ratings |
| --- | --- |
| Functional approval | GRANTED / WITHHELD |
| Deterministic CI | PASS / FAIL / NOT REQUIRED / UNVERIFIED |
| SQL integration | PASS / FAIL / NOT REQUIRED / UNVERIFIED |
| Browser tests | PASS / FAIL / NOT REQUIRED / UNVERIFIED |
| Manual accessibility | PASS / FAIL / NOT REQUIRED / PENDING |
| Live DEVELOPMENT validation | PASS / FAIL / NOT REQUIRED / PENDING |
| Merge readiness | READY / NOT READY |

Use NOT REQUIRED only for inapplicable checks. Live release validation is
outside ordinary PR review. Withhold readiness for unmet requirements,
material introduced or worsened regressions, or missing required evidence.
Separate unrelated baseline defects, optional hardening, design preferences
and proposed scope changes from blockers. Escalate material privacy,
authorization or data integrity risks for an explicit decision. Conclude the
review when the agreed criteria are met and material issues are resolved.

Tie each substantive finding to a requirement, supported behavior or material
risk. Give the location, expected and actual behavior, reproduction, baseline
comparison, practical impact, cause and smallest credible fix. Check whether
the change or proposed fix adds needless complexity or excludes valid uses.
Consolidate required corrections into one fenced `text` task with regression
checks for the existing PR branch. Leave the PR open and unmerged unless
explicitly authorized to merge.
