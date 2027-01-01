param([ValidateSet('Setup', 'Run')][string]$Mode)

# Windows PowerShell 5.1 needs a UTF-8 BOM for the menu text.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$env:ELECTRON_RUN_AS_NODE = $null

if ($Mode -eq 'Run') {
    Write-Host @'
启动 Gludens

  1) Gludens Lite（默认，试玩与录像）
  2) 完整桌面端
  3) Web 控制台
  q) 退出
'@
    $dataDir = if ($env:LUDENS_HOME) { $env:LUDENS_HOME } else { Join-Path $HOME '.gludens-dev' }
    $port = if ($env:PORT) { $env:PORT } else { '3016' }
    do {
        Write-Host -NoNewline '请选择 [1] > '
        $choice = [Console]::ReadLine()
        if ($null -eq $choice -or $choice -eq 'q') { exit 0 }
        switch ($choice.Trim()) {
            ''  { $launch = @('desktop', '--lite') }
            '1' { $launch = @('desktop', '--lite') }
            '2' { $launch = @('desktop') }
            '3' { $launch = @('web', '--open', '/'); $dataDir = Join-Path $dataDir 'web' }
            default { Write-Host '请输入 1、2、3 或 q。' }
        }
    } until ($launch)
}

# Add known installation locations to this process only. WinGet may update
# the user's PATH without updating the terminal used to launch setup.cmd.
$env:PATH += ";$HOME\.bun\bin;$HOME\.local\bin;$env:LOCALAPPDATA\Programs\Cua\cua-driver\bin"
$env:PATH += ";$env:LOCALAPPDATA\Microsoft\WinGet\Links;$env:ProgramFiles\WinGet\Links;$env:ProgramFiles\nodejs"
function Find-CompatibleBun {
    $name = if ($env:LUDENS_BUN) { [System.Management.Automation.WildcardPattern]::Escape($env:LUDENS_BUN) } else { 'bun.exe' }
    foreach ($command in Get-Command -Name $name -CommandType Application -All -ErrorAction SilentlyContinue) {
        $version = & $command.Source --version
        if ($LASTEXITCODE -eq 0 -and $version -match '^(\d+\.\d+\.\d+)' -and [version]$Matches[1] -ge [version]'1.4.0') {
            return $command.Source
        }
    }
}

$bun = Find-CompatibleBun
if (!$bun -and $Mode -eq 'Setup') {
    Write-Host '初始化需要 Bun 1.4 或更高版本。'
    Write-Host '  winget install --id Oven-sh.Bun --exact --source winget'
    Write-Host '  https://bun.sh/docs/installation'
    if ($env:LUDENS_BUN) {
        Write-Host '请检查 LUDENS_BUN 指定的路径和版本，然后重新运行 setup.cmd。'
        exit 1
    }
    if (Get-Command winget.exe -CommandType Application -ErrorAction SilentlyContinue) {
        Write-Host -NoNewline '使用 WinGet 安装或更新 Bun？[y/N] '
        if ([Console]::ReadLine() -match '^(y|yes)$') {
            & winget.exe install --id Oven-sh.Bun --exact --source winget
            $bun = Find-CompatibleBun
        }
    }
}
if (!$bun) {
    Write-Host '未找到 Bun 1.4 或更高版本。请在新终端中运行 setup.cmd。'
    exit 1
}
$env:PATH = "$(Split-Path -Parent $bun);$env:PATH"
$env:LUDENS_BUN = $bun
if ($Mode -eq 'Setup') {
    & $bun scripts/setup/index.mjs
    exit $LASTEXITCODE
}

if ($launch[0] -eq 'desktop' -and
    !(Test-Path -LiteralPath 'desktop\node_modules\electron\dist\electron.exe') -and
    !(Test-Path -LiteralPath 'node_modules\electron\dist\electron.exe')) {
    Write-Host '缺少 Electron，请先运行 setup.cmd。'
    exit 1
}
& $bun scripts/dev.mjs @launch --home $dataDir --port $port
exit $LASTEXITCODE
