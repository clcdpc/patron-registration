[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Reference,
    [Parameter(Mandatory)][string] $SourceCommit,
    [Parameter(Mandatory)][string] $Repository,
    [Parameter(Mandatory)][string] $ToolkitRoot,
    [Parameter(Mandatory)][string] $ToolsRoot,
    [Parameter(Mandatory)][string] $DotnetPath,
    [Parameter(Mandatory)][string] $OutputDirectory
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$ToolkitRoot/tools/release/Workflow.Common.ps1"
. "$ToolkitRoot/tools/release/Restore.Common.ps1"
. "$ToolkitRoot/tools/Sdk.Common.ps1"

$root = $PWD.Path
$config = Read-ClcConsumerConfiguration .clc/release.json
if ($Repository -cne $config.repository -or (git rev-parse HEAD) -cne $SourceCommit -or
    (git -C $ToolkitRoot rev-parse HEAD) -cne $config.orchestration.sharedRevision) {
    throw 'Consumer or toolkit checkout does not match the release.'
}
$tag = Get-ClcApplicationTag $Reference
$route = Get-ClcDeploymentRoute $config @{identity=$tag}
$sdk = & $DotnetPath --version
Assert-ClcSdkVersion $sdk $LASTEXITCODE
$properties = @(
    '-p:Configuration=Release', '-p:RuntimeIdentifier=win-x64', '-p:SelfContained=false', '-p:UseAppHost=false',
    '-p:RestoreLockedMode=true', '-p:ClcIdentityKind=Release', "-p:ClcExpectedApplicationId=$($config.applicationId)",
    "-p:ClcReleaseId=$($tag.releaseId)", "-p:ClcSourceCommit=$SourceCommit", "-p:ClcReleaseTag=$Reference", "-p:ClcTargetId=$($route.targetId)"
)
$web = Join-Path $root $config.project
$tests = Join-Path $root $config.testProject
$null = New-Item -ItemType Directory -Path $OutputDirectory

# The test root references both the web app and its library. Resolve the complete graph before any restore.
$graph = Join-Path $OutputDirectory 'restore.dg.json'
$locks = Get-ClcRestoreLockPath $DotnetPath $sdk $tests $graph $properties -AllProjects
$capture = "$ToolkitRoot/tools/release/Get-ClcDependencyLockSha256.ps1"
$digests = @{}
foreach ($path in $locks.Values) {
    $relative = [IO.Path]::GetRelativePath($root, $path).Replace('\', '/')
    $digests.Add($relative, (& $capture $root $relative))
}
$lock = [IO.Path]::GetRelativePath($root, $locks[$web]).Replace('\', '/')
& $DotnetPath restore $tests --force @properties
if ($LASTEXITCODE) { throw 'Locked restore failed.' }
& $DotnetPath build $tests --no-restore @properties
if ($LASTEXITCODE) { throw 'Release build failed.' }

$publish = Join-Path $OutputDirectory 'publish'
& $DotnetPath publish $web --no-build --no-restore --output $publish @properties
if ($LASTEXITCODE) { throw 'Framework-dependent IIS publish failed.' }
$evaluation = & $DotnetPath msbuild $web -nologo -getProperty:TargetFileName,ProjectAssetsFile @properties
if ($LASTEXITCODE) { throw 'Cannot evaluate the application output.' }
$app = ($evaluation | ConvertFrom-Json).Properties
$testBin = & $DotnetPath msbuild $tests -nologo -getProperty:TargetDir @properties
if ($LASTEXITCODE -or (Get-FileHash (Join-Path $testBin $app.TargetFileName)).Hash -cne (Get-FileHash (Join-Path $publish $app.TargetFileName)).Hash) {
    throw 'The test host and publish must use the same application assembly.'
}
foreach ($file in Get-ChildItem -LiteralPath $publish -Recurse -Force -File) {
    $path = [IO.Path]::GetRelativePath($publish, $file.FullName).Replace('\', '/')
    if ($path -match '(^|/)(\.?config|logs|wwwroot/custom/image)/|(^|/)(application|appsettings[^/]*|settings(\.[^/]*)?|dotnet-tools)\.json$') {
        throw 'The publish contains operational or development files.'
    }
}

# Exercise the compiled startup path with isolated services only, including rejection of artifact-only identities.
$filter = 'FullyQualifiedName~DeploymentStartupTests.CompiledIdentityControlsAnonymousReadinessAndLeavesMvcProtected&TestCategory!=LiveDevelopment'
& $DotnetPath test $tests --no-build --no-restore --filter $filter --logger 'trx;LogFileName=startup.trx' --results-directory $OutputDirectory @properties
if ($LASTEXITCODE) { throw 'Deployment startup test failed.' }
$counters = ([xml](Get-Content "$OutputDirectory/startup.trx" -Raw)).TestRun.ResultSummary.Counters
if ($counters.total -ne 1 -or $counters.passed -ne 1) { throw 'Expected one passing deployment startup test.' }
foreach ($relative in $digests.Keys) {
    if ((& $capture $root $relative) -cne $digests[$relative]) { throw 'A selected lock changed during qualification.' }
}

$verification = Join-Path $OutputDirectory 'verification'
& "$ToolkitRoot/tools/release/Test-ClcApplicationIntegration.ps1" -SourceRoot $root -Repository $Repository `
    -OutputDirectory $verification -ToolsRoot $ToolsRoot -QualifiedPublishRoot $publish -Reference $Reference `
    -DotnetPath $DotnetPath -SdkVersion $sdk -ApplicationEntryPoint $app.TargetFileName `
    -DependencyLockPath $lock -DependencyLockSha256 $digests[$lock] -ProjectAssetsPath $app.ProjectAssetsFile

# The final package carries the actual run/attempt. Its application inventory must match this verified archive.
Import-Module "$ToolkitRoot/src/Clc.Deployment/Clc.Deployment.psd1" -Force
$verified = Test-ClcRelease -ArchivePath (Join-Path $verification "$Reference/qualified/release.zip")
if ($env:GITHUB_OUTPUT) {
    "publish=$publish" >> $env:GITHUB_OUTPUT
    "entry=$($app.TargetFileName)" >> $env:GITHUB_OUTPUT
    "sdk=$sdk" >> $env:GITHUB_OUTPUT
    "lock_sha256=$($digests[$lock])" >> $env:GITHUB_OUTPUT
    "inventory=$($verified.inventorySha256)" >> $env:GITHUB_OUTPUT
}
