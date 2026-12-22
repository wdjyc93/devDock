param(
    [switch]$SkipWeb,
    [switch]$Test,
    [switch]$Installer,
    [switch]$Run,
    [string]$OutPath = "bin\devdock-windows-amd64.exe"
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

try {
    # Refresh PATH from Registry in case Go/Node/pnpm were just installed.
    $userPath = (Get-ItemProperty -Path 'HKCU:\Environment' -ErrorAction SilentlyContinue).Path
    $sysPath = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' -ErrorAction SilentlyContinue).Path
    $env:PATH = "$userPath;$sysPath;$env:PATH"

    if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
        throw "Go toolchain not found in PATH. Please install Go first."
    }

    if (-not $SkipWeb) {
        Write-Host "==> Building frontend (web/)..." -ForegroundColor Cyan
        Push-Location (Join-Path $RepoRoot "web")
        try {
            if (Get-Command pnpm.cmd -ErrorAction SilentlyContinue) {
                if (-not (Test-Path "node_modules")) {
                    pnpm.cmd install --frozen-lockfile
                    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }
                }
                pnpm.cmd build
                if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }
            } elseif (Get-Command npm.cmd -ErrorAction SilentlyContinue) {
                if (-not (Test-Path "node_modules")) {
                    npm.cmd install
                    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
                }
                npm.cmd run build
                if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
            } else {
                throw "Neither pnpm nor npm found in PATH."
            }
        } finally {
            Pop-Location
        }

        Write-Host "==> Syncing web/dist -> internal/webui/dist..." -ForegroundColor Cyan
        $embedDist = Join-Path $RepoRoot "internal\webui\dist"
        if (Test-Path $embedDist) {
            Remove-Item -LiteralPath $embedDist -Recurse -Force
        }
        Copy-Item -LiteralPath (Join-Path $RepoRoot "web\dist") -Destination $embedDist -Recurse -Force
        New-Item -ItemType File -Path (Join-Path $embedDist ".gitkeep") -Force | Out-Null
    }

    if ($Test) {
        Write-Host "==> Running Go tests..." -ForegroundColor Cyan
        go test ./...
        if ($LASTEXITCODE -ne 0) { throw "go test failed" }
    }

    $outDir = Split-Path -Parent $OutPath
    if ($outDir -and -not (Test-Path $outDir)) {
        New-Item -ItemType Directory -Path $outDir -Force | Out-Null
    }

    Write-Host "==> Building $OutPath..." -ForegroundColor Cyan
    $env:CGO_ENABLED = "0"
    $env:GOOS = "windows"
    $env:GOARCH = "amd64"
    go build -ldflags="-H=windowsgui -s -w" -o $OutPath ./cmd/devdock
    if ($LASTEXITCODE -ne 0) { throw "go build failed" }

    $item = Get-Item -LiteralPath $OutPath
    Write-Host ("==> Done: {0} ({1:N1} MB)" -f $item.FullName, ($item.Length / 1MB)) -ForegroundColor Green

    if ($Installer) {
        $makensis = (Get-Command makensis.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
        if (-not $makensis) {
            foreach ($cand in @(
                "C:\Program Files (x86)\NSIS\makensis.exe",
                "C:\Program Files\NSIS\makensis.exe",
                (Join-Path $env:LOCALAPPDATA "Programs\NSIS\makensis.exe")
            )) {
                if (Test-Path -LiteralPath $cand) {
                    $makensis = $cand
                    break
                }
            }
        }
        if (-not $makensis) {
            throw "makensis.exe not found. Please install NSIS (e.g. winget install NSIS.NSIS)."
        }
        $verMatch = Select-String -Path (Join-Path $RepoRoot "internal\config\config.go") -Pattern 'AppVersion\s*=\s*"([^"]+)"' | Select-Object -First 1
        $appVer = if ($verMatch) { $verMatch.Matches[0].Groups[1].Value } else { "0.2.6" }
        Write-Host "==> Building Windows NSIS Installer (v$appVer)..." -ForegroundColor Cyan
        & $makensis "/DAPP_VERSION=$appVer" (Join-Path $RepoRoot "scripts\windows\installer.nsi")
        if ($LASTEXITCODE -ne 0) { throw "makensis failed" }
        $setupItem = Get-Item -LiteralPath (Join-Path $RepoRoot "bin\setup-devdock-amd64.exe")
        Write-Host ("==> Installer ready: {0} ({1:N1} MB)" -f $setupItem.FullName, ($setupItem.Length / 1MB)) -ForegroundColor Green
    }

    if ($Run) {
        Start-Process -FilePath $item.FullName
    }
} finally {
    Pop-Location
}
