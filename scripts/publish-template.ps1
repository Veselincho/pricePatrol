<#
.SYNOPSIS
  Publishes CODE ONLY from this (personal) working copy into the sibling
  template working copy. It never copies data/, never commits and never pushes.

.DESCRIPTION
  Workflow ("variant B"): day-to-day development and use happen in the
  personal copy. The public template copy is updated rarely, on purpose,
  and only with code. This script mirrors the allow-listed code paths
  (extension/, backend/, .github/, scripts/, .gitignore, .gitattributes)
  into the template copy and resets the template copy's data/ to the empty
  template state (empty prices.json, only .gitkeep in screenshots/).

  README.md is intentionally NOT copied: each repository keeps its own
  README (different audiences).

  Safety stops (the script refuses to continue when):
    * source and target are the same folder
    * the target looks like the personal copy (has a "personal" git remote)
    * an .env-style file is found inside the code paths being copied
    * a token / private-key / credentialed-proxy pattern is found in the
      code being copied (this script itself is excluded: it contains the
      detection patterns as text)
    * after the copy, the template data/ is not in the empty state

  The script NEVER runs git commit or git push. After a successful run it
  prints the manual review/commit/push commands.

.PARAMETER Source
  Personal working copy. Default: the repository containing this script.

.PARAMETER Target
  Template working copy. Default: sibling folder "pricepatrol-final"
  next to Source.

.PARAMETER DryRun
  Only report what would be copied. Changes nothing.

.PARAMETER ValidateOnly
  Only run the safety checks (source scans + template data state).
  Changes nothing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\publish-template.ps1 -DryRun

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\publish-template.ps1
#>
param(
    [string]$Source = "",
    [string]$Target = "",
    [switch]$DryRun,
    [switch]$ValidateOnly
)

$ErrorActionPreference = "Stop"

function Fail {
    param([string]$Message)
    Write-Host ""
    Write-Host "STOP: $Message" -ForegroundColor Red
    Write-Host "Nothing was committed or pushed." -ForegroundColor Red
    exit 1
}

function Resolve-FullPath {
    param([string]$Path)
    return [System.IO.Path]::GetFullPath($Path)
}

# --- Resolve source / target -------------------------------------------------
if ([string]::IsNullOrWhiteSpace($Source)) {
    if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) {
        $Source = Split-Path -Parent $PSScriptRoot
    } else {
        $Source = (Get-Location).Path
    }
}
$Source = Resolve-FullPath $Source

if ([string]::IsNullOrWhiteSpace($Target)) {
    $Target = Join-Path (Split-Path -Parent $Source) "pricepatrol-final"
}
$Target = Resolve-FullPath $Target

Write-Host "pricePatrol publish-template (code only, no commit, no push)"
Write-Host "  Source (personal, read): $Source"
Write-Host "  Target (template, write): $Target"
if ($DryRun)       { Write-Host "  Mode: DryRun - nothing will be changed." }
if ($ValidateOnly) { Write-Host "  Mode: ValidateOnly - nothing will be changed." }

if ($Source.Equals($Target, [System.StringComparison]::OrdinalIgnoreCase)) {
    Fail "Source and target are the same folder. Refusing to continue."
}
if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
    Fail "Source folder does not exist: $Source"
}

$codeDirs  = @("extension", "backend", ".github", "scripts")
$codeFiles = @(".gitignore", ".gitattributes")
$selfName  = "publish-template.ps1"

foreach ($dir in $codeDirs) {
    if (-not (Test-Path -LiteralPath (Join-Path $Source $dir) -PathType Container)) {
        Fail "Expected code folder is missing in source: $dir"
    }
}
foreach ($file in $codeFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $Source $file) -PathType Leaf)) {
        Fail "Expected code file is missing in source: $file"
    }
}

# --- Secret / .env scan over the code being copied ---------------------------
# Patterns are deliberately simple. This is a safety net, not a substitute
# for reviewing `git diff` before pushing.
$secretPatterns = @(
    'gh[pousr]_[A-Za-z0-9]{20,}',
    'github_pat_[A-Za-z0-9_]{20,}',
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',
    '(?i)PROXY_URL\s*=\s*https?://[^/\s:@]+:[^/\s:@]+@'
)

function Test-CodeTree {
    param([string]$Root, [string]$Label)
    foreach ($dir in $codeDirs) {
        $dirPath = Join-Path $Root $dir
        if (-not (Test-Path -LiteralPath $dirPath)) { continue }
        $files = Get-ChildItem -LiteralPath $dirPath -Recurse -File |
            Where-Object {
                $_.FullName -notmatch '\\node_modules\\' -and
                $_.Name -ne $selfName -and
                $_.Name -notlike '*.log'
            }
        foreach ($f in $files) {
            if ($f.Name -like '.env*') {
                Fail "Env-style file found in $Label code tree: $($f.FullName). Remove it and retry."
            }
            $ext = $f.Extension.ToLowerInvariant()
            if (@('.js', '.json', '.yml', '.yaml', '.html', '.md', '.ps1', '.gitignore', '.gitattributes', '') -contains $ext -or $f.Name -eq '.gitignore') {
                $text = Get-Content -LiteralPath $f.FullName -Raw -ErrorAction SilentlyContinue
                if ($null -eq $text) { continue }
                foreach ($pat in $secretPatterns) {
                    if ($text -match $pat) {
                        Fail "Possible secret pattern found in $Label file: $($f.FullName). Remove the secret and retry."
                    }
                }
            }
        }
    }
}

Test-CodeTree -Root $Source -Label "source"

# --- Target checks ------------------------------------------------------------
$targetIsGit = $false
if (Test-Path -LiteralPath $Target -PathType Container) {
    # git writes expected errors (e.g. "not a git repo") to stderr;
    # $ErrorActionPreference=Stop must not turn those into a hard failure.
    $savedPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $probe = & git -C $Target rev-parse --is-inside-work-tree 2>$null
    $probeExit = $LASTEXITCODE
    $ErrorActionPreference = $savedPref
    $targetIsGit = ($probeExit -eq 0 -and "$probe".Trim() -eq 'true')
}

if ($DryRun -or $ValidateOnly) {
    if (-not $targetIsGit) {
        Write-Host ""
        Write-Host "Note: target is not a git working copy (or does not exist yet): $Target"
        Write-Host "DryRun/ValidateOnly can continue, but a real publish needs a cloned template copy there."
    }
} else {
    if (-not $targetIsGit) {
        Fail "Target is not a git working copy: $Target. Clone the template repository there first."
    }
    # The template copy must not look like the personal copy.
    $savedPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & git -C $Target remote get-url personal *> $null
    $remoteExit = $LASTEXITCODE
    $ErrorActionPreference = $savedPref
    if ($remoteExit -eq 0) {
        Fail "Target has a 'personal' git remote - it looks like the personal copy, not the template. Refusing to continue."
    }
    Test-CodeTree -Root $Target -Label "target"
}

function Assert-EmptyTemplateData {
    param([string]$Root)
    $pricesPath = Join-Path $Root "data\prices.json"
    $shotsPath  = Join-Path $Root "data\screenshots"
    if (-not (Test-Path -LiteralPath $pricesPath -PathType Leaf)) {
        Fail "Template prices.json is missing: $pricesPath"
    }
    try {
        $state = Get-Content -LiteralPath $pricesPath -Raw | ConvertFrom-Json
    } catch {
        Fail "Template prices.json is not valid JSON: $pricesPath"
    }
    $targets   = @($state.watchTargets).Count
    $snapshots = @($state.snapshots).Count
    if ($targets -ne 0 -or $snapshots -ne 0) {
        Fail "Template data is NOT empty ($targets targets, $snapshots snapshots). A real publish would have reset it - check before pushing."
    }
    if (Test-Path -LiteralPath $shotsPath -PathType Container) {
        $pngs = Get-ChildItem -LiteralPath $shotsPath -Recurse -File |
            Where-Object { $_.Name -ne '.gitkeep' }
        if (@($pngs).Count -gt 0) {
            Fail "Template screenshots folder contains files. A real publish would have removed them - check before pushing."
        }
    }
}

if ($ValidateOnly) {
    if ($targetIsGit) { Assert-EmptyTemplateData -Root $Target }
    Write-Host ""
    Write-Host "Validation OK. No changes were made."
    exit 0
}

# --- Copy (or report, in DryRun) ---------------------------------------------
foreach ($dir in $codeDirs) {
    $srcDir = Join-Path $Source $dir
    $dstDir = Join-Path $Target $dir
    $count  = @(Get-ChildItem -LiteralPath $srcDir -Recurse -File |
        Where-Object { $_.FullName -notmatch '\\node_modules\\' -and $_.Name -notlike '.env*' }).Count
    if ($DryRun) {
        Write-Host "  DryRun: would mirror  $dir/  ($count files, excluding node_modules and .env*)"
    } else {
        New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
        & robocopy $srcDir $dstDir /MIR /XD node_modules .git /XF '.env*' '*.log' /NFL /NDL /NJH /NJS | Out-Null
        if ($LASTEXITCODE -ge 8) {
            Fail "robocopy failed for $dir (exit code $LASTEXITCODE)."
        }
        Write-Host "  Mirrored $dir/ ($count files)"
    }
}
foreach ($file in $codeFiles) {
    if ($DryRun) {
        Write-Host "  DryRun: would copy     $file"
    } else {
        Copy-Item -LiteralPath (Join-Path $Source $file) -Destination (Join-Path $Target $file) -Force
        Write-Host "  Copied $file"
    }
}
Write-Host "  README.md is NOT copied (each repository keeps its own README)."
Write-Host "  data/ from the source is NEVER copied."

if ($DryRun) {
    Write-Host ""
    Write-Host "DryRun complete. Nothing was changed."
    Write-Host "Re-run without -DryRun to perform the copy into the template folder above."
    exit 0
}

# --- Reset template data to the empty state -----------------------------------
$dataDir  = Join-Path $Target "data"
$shotsDir = Join-Path $dataDir "screenshots"
New-Item -ItemType Directory -Force -Path $shotsDir | Out-Null

$emptyState = "{`n  `"watchTargets`": [],`n  `"snapshots`": []`n}`n"
# UTF-8 without BOM, so an already-empty template file shows no git diff.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $dataDir "prices.json"), $emptyState, $utf8NoBom)

Get-ChildItem -LiteralPath $shotsDir -Recurse -File |
    Where-Object { $_.Name -ne '.gitkeep' } |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
$gitkeep = Join-Path $shotsDir ".gitkeep"
if (-not (Test-Path -LiteralPath $gitkeep)) {
    New-Item -ItemType File -Path $gitkeep | Out-Null
}

Assert-EmptyTemplateData -Root $Target
Write-Host "  Template data reset to the empty state (prices.json empty, screenshots only .gitkeep)."

# --- Report next manual steps ---------------------------------------------------
Write-Host ""
Write-Host "Copy finished. Nothing was committed or pushed."
Write-Host "Review in the template copy:"
Write-Host "  git -C `"$Target`" status"
Write-Host "  git -C `"$Target`" diff"
Write-Host "  (Open data\prices.json too - it must be the empty template.)"
Write-Host "If it looks right, publish manually:"
Write-Host "  git -C `"$Target`" add extension backend .github scripts .gitignore .gitattributes data"
Write-Host "  git -C `"$Target`" add README.md   (only if you edited the template README on purpose)"
Write-Host "  git -C `"$Target`" commit -m `"Publish template update`""
Write-Host "  git -C `"$Target`" push origin main"
