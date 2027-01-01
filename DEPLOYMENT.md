# Managed IIS deployment

[Contract 4](.clc/release.json) uses Clc.Deployment.AspNetCore `[0.1.0-beta.25]`
and [toolkit beta.27](https://github.com/clcdpc/clc-deployment/tree/ca6497abc793202513bf2df95e7b8b0b331ebaa1).
The toolkit supports this exact companion version without changing the dependency locks.
The site, pool and application ID are `patron-registration`. Both dedicated sites run ASP.NET Core **Production**. DEV uses its own
configuration, database, accounts and approved nonproduction providers.

## Prepare GitHub and the hosts

1. Enforce [registration release protections](REGISTRATION_TESTING.md#repository-and-github-policy)
   before enabling releases. Protect `master` and `v*`, restrict trusted tag
   creators, prohibit updates and deletion, require deterministic and integration
   checks, enable immutable releases and permit the pinned workflows/actions.
   Keep default contents access read-only. Only shared publication receives
   contents write, Actions read and OIDC. Keep Polaris DEVELOPMENT secrets and
   approval exclusively in `live-development-tests` on its isolated live runner.
2. Create `patron-registration-dev` and `patron-registration-production`
   environments. Select branch `master` for commissioning and tag `v*.*.*-dev.*`
   for DEV or `v*.*.*` for Production. The toolkit checks exact channel and tag
   independently of wildcard matching. Set `CLC_RUNTIME_ACCOUNT` and `CLC_HOSTNAME`
   at target scope. Keep the existing pool account name. For advanced bindings
   review `CLC_HTTPS_BINDINGS` and the dispatch override. Leave hostname mode
   unset if supplying a nonempty array. Remove repository and organization definitions,
   including empty ones. Restrict each elevated runner group to the approved
   deployment workflows. Check selected access for `clc-deployment-dev` and
   `clc-deployment-production` separately. Commissioning and deployment select
   the group by channel alone. Each server has one shared Windows x64 runner
   with default labels. Verify active actor restrictions across all workflows.
   Keep PR jobs on hosted runners and the live test runner outside both groups.
   [GitHub prerequisites](https://github.com/clcdpc/clc-deployment/blob/ca6497abc793202513bf2df95e7b8b0b331ebaa1/docs/github-setup.md)
3. Use Windows Server 2022 x64, Git, stable x64 PowerShell 7.6.6+ within 7.x,
   IIS and management tools, then the x64 .NET 10 Hosting Bundle with ANCM V2.
   Use a dedicated root application and dedicated pool. Keep the elevated
   deployment identity separate from the least-privilege pool account.
4. From protected `master` dispatch [Initialize Deployment Host](.github/workflows/initialize-deployment.yml).
   Preview the selected target and review paths, bindings and accounts. For
   fresh hosts use an unused namespace, site and pool, then Initialize.
   For adoption follow the [pinned setup guide](https://github.com/clcdpc/clc-deployment/blob/ca6497abc793202513bf2df95e7b8b0b331ebaa1/docs/setup-guide.md#adopt-an-existing-host)
   only with matching dedicated resources at the managed path and no existing
   records. Otherwise provision side by side. Preserve the old site and files.
   Reconcile partial initialization before retrying. Use Validate for existing
   managed hosts.
5. With site and pool stopped, configure credentials, logon rights and
   anonymous IIS access. Review hostname-specific HTTP 80 and SNI HTTPS 443.
   The toolkit selects an eligible certificate or defers assignment. If needed,
   an administrator may start the site for win-acme, then stop both and
   confirm worker exit. After Preview, use ConfigureHttps only on a stopped,
   undeployed managed target to complete the pair or assign an installed
   certificate. Keep HTTP, arrange external renewal and verify trusted HTTPS. Allow the
   toolkit to reach `/health/ready` over HTTPS without redirects or sign-in.
   Enforce [preview path redaction](ADMINISTRATION.md#preview-links) at IIS,
   proxies and monitoring before accepting traffic.

## Migrate configuration and data

Freeze retries and stop all writers. Resolve pending operations under the old
revision. Inventory the physical site, adjacent directory overrides, flat
`%ProgramData%\clc-patron-registration`, `clc_registration`, archived `-legacy`
trees and other active paths. Back up IIS, permissions, all files, key rings,
logs and SQL. Protect these copies and verify recovery. For confirmed
initialization only, archive the old resources outside active paths after
approval and recommission the site and pool. For useful deployment history,
follow the [same-ID move](https://github.com/clcdpc/clc-deployment/blob/ca6497abc793202513bf2df95e7b8b0b331ebaa1/docs/programdata-migration.md)
with an independent verified copy, Preview before Apply and the original
receipts intact. Never run flat-layout binaries against the moved namespace.
Use the move rollback only before new writes. Repair forward after that.

The new root is `%ProgramData%\clc\patron-registration`. Keep secure initial
provisioning. Add only directory traversal and metadata access on `clc` and
the root, read/execute on `Application`, read on `Config` and modify on
`Keys` and `Logs`. No ordinary runtime access to siblings, `Deployment` or
`Inbox`. Preserve owners, inheritance, existing grants and denies. Escalate
excessive access separately. Only `Application` is replaceable.

### Build one operational file

Use the [sanitized example](samples/application.example.json) as a checklist.
Replace all markers offline. Supply `Config\application.json` before startup
including for local development. Do not ship settings or commit credentials.

* For the previous Clc.Configuration snapshot, copy the selected flat
  `Config\application.json` with its section names, types, arrays and explicit
  blanks intact. No ambient application overrides. For older installations
  reconstruct the effective WebApplication defaults (including environment
  appsettings), then the old working directory's `Config\settings.json`,
  `Config\settings.<old ASPNETCORE_ENVIRONMENT>.json` and finally environment
  keys. Map `__` separators to nested JSON and preserve indexed elements.
  Verify which source is active before converting. Never merge unrelated backups.
* Preserve `db_hostname`, `db_name`, `Clc:Database:Hostname` (integrated
  membership SQL) and `Clc:ApplicationName` (membership lookup, independent
  of the deployment ID). Keep `AzureAd` intact including the actual credential
  mechanism and registered callbacks, `Papi` hostname, access ID/key and
  any `PolarisOverrideAccount` fields. Preserve `Melissa:CreditApiKey` if
  present. Keep operational Melissa and Postmark overrides **in SQL**.
  [Administration](ADMINISTRATION.md) resolves branch, library, then system,
  checking named form before default at each level.
* Copy `CorsAllowedOrigins`, `ForceKioskModeLocally`, `AllowedHosts`, `Logging`
  and `SettingsAdministration` unchanged except for obsolete
  `Logging:File:MaxFileSizeBytes` and `MaxArchiveFiles`. Keep detailed errors
  off and framework request logging at Warning or higher. Verify role, scopes
  and timings, including the 1–168 hour preview lifetime (default 24).
* Clc.Configuration 0.1.0-beta.8 replaces ambient application providers,
  retains host listener controls and reads once at startup. Restart to reload.
  The adjacent `appsettings.json` can select only a deployment-local
  `ClcConfiguration:ApplicationDirectoryName` under `clc`. Keep it absent in
  managed IIS. `--clc-appdata-directory` prints the effective root before setup.
  The deployment validator requires that root's exact file and checks binding,
  core identifiers and preview lifetime without initializing the host, keys,
  jobs, logging or external clients. Missing, unreadable or invalid files fail
  closed. Verify provider credentials and access separately.

### Preserve operational state

* Clc.Logging 0.3.0-beta.2 writes `Logs\yyyy-MM-dd.log` in local time with
  the pipe layout and safe registration trace diagnostics. Collect stderr
  during writer overlap or file failure. Plan disk space for an unbounded day
  and 30 prior days by default. Archive historical flat logs and
  `%ProgramData%\clc_registration\logs` separately under restricted access.
  They may contain sensitive scanner data. Do not import them into active rotation.
* Preserve the complete flat `Keys` ring on the same Windows host, verify
  machine DPAPI, runtime access and the discriminator `clc-patron-registration`.
  Check existing cookie and antiforgery round trips after recycle. Plan fresh
  sign-in and form reload after key loss or host changes. Preview hashes, drafts and uploaded
  header images live in SQL. Inventory legacy `wwwroot/custom/image` content
  separately and use the header editor for replacements.
* Before deploying files, use the separate deployment identity to back up
  and converge the database per [database deployment](ADMINISTRATION.md#database-deployment).
  Verify grants for registration, settings, membership and existing Polaris
  reads under the runtime identity. Neither startup nor the toolkit migrates SQL.
  Dispatch Validate with adoption and overrides cleared. Require
  `ReadyForFirstDeployment` or `ReadyForDeployment` before authorizing a tag.

## Release and recovery

Run [Verify deployment integration](.github/workflows/verify-deployment.yml)
on the reviewed revision. PRs exercise a local DEV package. Manual verification
also builds stable, beta and RC examples without tags, live validation or
publication. Use SDK 10.0.405 for the three selected locks. After dependency
changes restore the test project with `--use-lock-file --force-evaluate`
and the [producer properties](.github/scripts/Build-QualifiedApplication.ps1)
including Release and win-x64, omitting `RestoreLockedMode=true` only for
regeneration. Review all three locks and repeat locked verification.

Only an authorized operator should push one new protected tag on an exact
reviewed `master` commit. [Release validation](REGISTRATION_TESTING.md)
includes the mutating DEVELOPMENT gate on **every** supported channel.
The Windows producer then tests the compiled identity with synthetic services,
verifies the locked publish with toolkit beta.27 and checks the final archive's
application inventory against the verified bytes before upload.

| Example tag | After immutable publication |
| --- | --- |
| `v1.2.3-dev.1` | Deploy to `patron-registration-dev` |
| `v1.2.3` | Deploy to `patron-registration-production` after DEV acceptance |
| `v1.2.3-beta.1`, `v1.2.3-rc.1` | Artifact only. Startup rejects these identities. |

At DEV acceptance check the receipt in `Deployment\state.json`, source SHA,
archive digest, DNS and certificate. Anonymous `GET /health/ready`
must return 200, no-store, contract 2, matching application/release/commit and
Production. Synthetic builds return 503. Startup still loads organizations
and SQL settings. Probes never submit or call providers. Check sign-in, role
and organization boundaries, a representative branch form, CORS, branding,
safe preview, cache refresh, log and key persistence across recycle. Keep
live submissions out of acceptance. Require DEV sign-off before stable tagging.

* For a failed or uncertain live gate, stop and investigate using the safe
  breadcrumb and result. Never rerun a possible create.
* After successful validation, retry only a failed downstream job. For
  publication, retain the successful producer's run, attempt and unexpired
  artifact. For download or preparation failure, retry the deployment job
  against the same immutable release after fixing the cause.
* If replacement or readiness fails, keep IIS stopped. Preserve state,
  attempt records and verified backup. Check compatibility with current SQL
  and configuration before explicit `Restore-ClcIisDeployment` or authorized
  repair forward. A first-install restore leaves IIS stopped. Restore external
  configuration, keys and database separately from compatible backups under
  change control. Follow the [recovery runbook](https://github.com/clcdpc/clc-deployment/blob/ca6497abc793202513bf2df95e7b8b0b331ebaa1/docs/deployment.md).
