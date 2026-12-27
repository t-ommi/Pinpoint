# Creates a sibling folder (git worktree) for a branch, installs dependencies,
# and opens it in a new Kiro window.
#
# Usage:
#   .\scripts\new-worktree.ps1 <branch> [-Base main] [-SkipInstall] [-NoOpen]
#
# Examples:
#   .\scripts\new-worktree.ps1 fix/login-timeout       # new branch from main -> ..\Pinpoint-login-timeout
#   .\scripts\new-worktree.ps1 spec/annotation-tools   # existing local or remote branch
#
# Remove when done:
#   git worktree remove ..\Pinpoint-<name>
param(
    [Parameter(Mandatory)] [string]$Branch,
    [string]$Base = "main",
    [switch]$SkipInstall,
    [switch]$NoOpen
)
$ErrorActionPreference = "Stop"

$repoRoot = git rev-parse --show-toplevel
if ($LASTEXITCODE -ne 0) { throw "Not inside a git repository" }
$repoName = Split-Path $repoRoot -Leaf
$suffix   = ($Branch -split "/")[-1]
$target   = Join-Path (Split-Path $repoRoot -Parent) "$repoName-$suffix"

if (Test-Path $target) { throw "Folder already exists: $target" }

git -C $repoRoot fetch origin --quiet

if (git -C $repoRoot branch --list $Branch) {
    git -C $repoRoot worktree add $target $Branch
} elseif (git -C $repoRoot branch -r --list "origin/$Branch") {
    git -C $repoRoot worktree add --track -b $Branch $target "origin/$Branch"
} else {
    git -C $repoRoot worktree add -b $Branch $target $Base
}
if ($LASTEXITCODE -ne 0) { throw "git worktree add failed" }

if (-not $SkipInstall) {
    Push-Location $target
    try {
        if     (Test-Path pnpm-lock.yaml)    { pnpm install }
        elseif (Test-Path yarn.lock)         { yarn install }
        elseif (Test-Path package-lock.json) { npm ci }
        if ($LASTEXITCODE -ne 0) { Write-Warning "Dependency install failed; run it manually in $target" }
    } finally { Pop-Location }
}

if ($NoOpen) {
    Write-Host "Created $target"
} elseif (Get-Command kiro -ErrorAction SilentlyContinue) {
    kiro -n $target
} else {
    Write-Host "Created $target. Open it in Kiro with File > Open Folder."
}
