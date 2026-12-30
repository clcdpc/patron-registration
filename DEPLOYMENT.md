# Managed IIS deployment

[Contract 4](.clc/release.json) uses Clc.Deployment.AspNetCore `[0.1.0-beta.23]`
and [the matching toolkit](https://github.com/clcdpc/clc-deployment/tree/a981e65ca4c9791a372d33523b3138974541c8f6).
Both dedicated sites run ASP.NET Core **Production**. DEV uses its own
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
   independently of wildcard matching. Set `CLC_RUNTIME_ACCOUNT` and optional `CLC_HTTPS_BINDINGS`
   (HTTPS binding array with host, port, SNI and certificate thumbprint)
   only at target scope. Remove repository and organization definitions,
   including empty ones. Restrict each elevated runner group to the approved
   deployment workflows. Check selected access for `clc-deployment-dev` and
   `clc-deployment-production` separately. Commissioning and deployment select
   the group by channel alone. Each server has one shared Windows x64 runner
   with default labels. Verify active actor restrictions across all workflows.
   Keep PR jobs on hosted runners and the live test runner outside both groups.
   [GitHub prerequisites](https://github.com/clcdpc/clc-deployment/blob/a981e65ca4c9791a372d33523b3138974541c8f6/docs/github-setup.md)
3. Use Windows Server 2022 x64, Git, stable x64 PowerShell 7.6.6+ within 7.x,
   IIS and management tools, then the x64 .NET 10 Hosting Bundle with ANCM V2.
   Use a dedicated root application and one-worker pool. Keep the elevated
   deployment identity separate from the least-privilege pool account.
4. From protected `master` dispatch [Initialize Deployment Host](.github/workflows/initialize-deployment.yml).
   Preview the selected target and review paths, bindings and accounts. For
   fresh hosts use an unused namespace, site and pool, then Initialize.
   For adoption follow the [pinned setup guide](https://github.com/clcdpc/clc-deployment/blob/a981e65ca4c9791a372d33523b3138974541c8f6/docs/setup-guide.md#adopt-an-existing-host)
   only with matching dedicated resources at the managed path and no existing
   records. Otherwise provision side by side. Preserve the old site and files.
   Reconcile partial initialization before retrying. Use Validate for existing
   managed hosts.
5. With IIS stopped, set the pool credentials and logon rights, trusted
   local HTTPS certificate, host binding and anonymous IIS access. Allow the
   toolkit to reach `/health/ready` over HTTPS without redirects or sign-in.
   Enforce [preview path redaction](ADMINISTRATION.md#preview-links) at IIS,
   proxies and monitoring before accepting traffic.

## Migrate configuration and data

Back up the old site, effective settings, key ring, logs, any local custom files
and SQL data under restricted access. Do not move or delete the originals.
Under `%ProgramData%\clc-patron-registration` grant the worker traverse,
read/execute on `Application` and `Config`, modify on `Keys` and `Logs`, and
no access to `Deployment` or `Inbox`. Only `Application` is replaceable.

* Provision `Config\application.json` before startup. Build **one** reviewed
  JSON object per machine from the previous effective values. Start with
  `appsettings.json` and the old environment defaults, merge `Config\settings.json`
  and `Config\settings.<old environment>.json` in order, then apply the effective
  overrides including environment variables. Convert nested `__` paths into
  objects and preserve arrays, explicit blanks and the final values. Keep
  secrets off GitHub and out of recordings. Clc.Configuration replaces ambient
  application providers, retains host listener controls and reads once per
  startup. Restart after changes. Missing or malformed files stop startup.
  Local development uses the same OS common application data convention.
* Check `db_hostname`, `db_name`, `Clc` (including membership database and
  application name), `AzureAd` credentials and redirect registrations, `Papi`,
  `Melissa`, `CorsAllowedOrigins`, `ForceKioskModeLocally`, `AllowedHosts`,
  `Logging` and `SettingsAdministration` against the old effective snapshot.
  Keep framework request logging at Warning or higher and detailed errors off.
  Retain the operational branch's SQL settings, including sensitive Melissa
  and Postmark overrides. Do not flatten these into the machine file.
* NLog writes new files under `Logs`. Retain `%ProgramData%\clc_registration\logs`
  in place with its retention policy. Windows Data Protection uses `Keys`,
  the stable application name `clc-patron-registration` and machine DPAPI.
  Protect and back up that ring with the host. Plan for sign-in and form
  refresh at the first cutover or after changing machines. Do not assume an
  old ring or cookies are portable. Preview hashes, drafts and uploaded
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
changes run `dotnet restore src/Clc.PatronRegistration.sln --use-lock-file --force-evaluate`
with that SDK, review all locks and repeat verification.

Only an authorized operator should push one new protected tag on an exact
reviewed `master` commit. [Release validation](REGISTRATION_TESTING.md)
includes the mutating DEVELOPMENT gate on **every** supported channel.
The Windows producer then tests the compiled identity with synthetic services,
verifies the locked publish with beta.23 and checks the final archive's
application inventory against the verified bytes before upload.

| Example tag | After immutable publication |
| --- | --- |
| `v1.2.3-dev.1` | Deploy to `patron-registration-dev` |
| `v1.2.3` | Deploy to `patron-registration-production` after DEV acceptance |
| `v1.2.3-beta.1`, `v1.2.3-rc.1` | Artifact only. Startup rejects these identities. |

At DEV acceptance check the receipt in `Deployment\state.json`, source SHA,
archive digest, one worker, DNS and certificate. Anonymous `GET /health/ready`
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
  change control. Follow the [recovery runbook](https://github.com/clcdpc/clc-deployment/blob/a981e65ca4c9791a372d33523b3138974541c8f6/docs/deployment.md).
