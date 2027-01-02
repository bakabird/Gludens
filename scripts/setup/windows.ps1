param([ValidateSet('Setup', 'Run')][string]$Mode)

# Windows PowerShell 5.1 needs a UTF-8 BOM for the menu text.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$env:ELECTRON_RUN_AS_NODE = $null

$localeDir = Join-Path $env:USERPROFILE '.gludens'
$localeFile = Join-Path $localeDir 'locale'
function Save-Language {
    [IO.Directory]::CreateDirectory($localeDir) | Out-Null
    $temp = Join-Path $localeDir ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temp, "$env:GLUDENS_SETUP_LANG`n")
        if ([IO.File]::Exists($localeFile)) {
            [IO.File]::Replace($temp, $localeFile, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($temp, $localeFile)
        }
    } finally {
        [IO.File]::Delete($temp)
    }
}

function Get-Text($zh, $en) {
    if ($env:GLUDENS_SETUP_LANG -eq 'zh') { return $zh }
    return $en
}

if ($args.Count) {
    if ($args.Count -ne 2 -or $args[0] -cne '--lang' -or $args[1] -cnotin 'zh','en') {
        Write-Host "Usage / 用法: $Mode.cmd [--lang zh|en]"
        exit 1
    }
    $env:GLUDENS_SETUP_LANG = $args[1]
    Save-Language
} else {
    $saved = if ([IO.File]::Exists($localeFile)) { [IO.File]::ReadAllText($localeFile).Trim() }
    $env:GLUDENS_SETUP_LANG = if ($saved -cin 'zh','en') { $saved }
        elseif ((Get-UICulture).TwoLetterISOLanguageName -eq 'zh') { 'zh' }
        else { 'en' }
}

if ($Mode -eq 'Run') {
    $dataDir = if ($env:LUDENS_HOME) { $env:LUDENS_HOME } else { Join-Path $HOME '.gludens-dev' }
    $port = if ($env:PORT) { $env:PORT } else { '3016' }
    do {
        Write-Host (Get-Text '启动 Gludens' 'Launch Gludens')
        Write-Host
        Write-Host (Get-Text '  1) Gludens Lite（默认，试玩与录像）' '  1) Gludens Lite (default, playtesting and recording)')
        Write-Host (Get-Text '  2) 完整桌面端' '  2) Full desktop app')
        Write-Host (Get-Text '  3) Web 控制台' '  3) Web console')
        Write-Host
        Write-Host (Get-Text '  L) 切换到英文（Switch to English）' '  L) Switch to Chinese (切换到中文)')
        Write-Host (Get-Text '  q) 退出' '  q) Quit')
        Write-Host
        Write-Host -NoNewline (Get-Text '请选择 [1] > ' 'Choose [1] > ')
        $choice = [Console]::ReadLine()
        if ($null -eq $choice -or $choice -eq 'q') { exit 0 }
        switch ($choice.Trim()) {
            ''  { $launch = @('desktop', '--lite') }
            '1' { $launch = @('desktop', '--lite') }
            '2' { $launch = @('desktop') }
            '3' { $launch = @('web', '--open', '/'); $dataDir = Join-Path $dataDir 'web' }
            'L' { $env:GLUDENS_SETUP_LANG = Get-Text 'en' 'zh'; Save-Language }
            default { Write-Host (Get-Text '请输入 1、2、3、L 或 q。' 'Enter 1, 2, 3, L or q.') }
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
    Write-Host (Get-Text '初始化需要 Bun 1.4 或更高版本。' 'Setup requires Bun 1.4 or later.')
    Write-Host '  winget install --id Oven-sh.Bun --exact --source winget'
    Write-Host '  https://bun.sh/docs/installation'
    if ($env:LUDENS_BUN) {
        Write-Host (Get-Text '请检查 LUDENS_BUN 指定的路径和版本，然后重新运行 setup.cmd。' 'Check the path and version specified by LUDENS_BUN, then run setup.cmd again.')
        exit 1
    }
    if (Get-Command winget.exe -CommandType Application -ErrorAction SilentlyContinue) {
        Write-Host -NoNewline (Get-Text '使用 WinGet 安装或更新 Bun？[y/N] ' 'Install or update Bun with WinGet? [y/N] ')
        if ([Console]::ReadLine() -match '^(y|yes)$') {
            & winget.exe install --id Oven-sh.Bun --exact --source winget
            $bun = Find-CompatibleBun
        }
    }
}
if (!$bun) {
    Write-Host (Get-Text '未找到 Bun 1.4 或更高版本。请在新终端中运行 setup.cmd。' 'Bun 1.4 or later was not found. Run setup.cmd in a new terminal.')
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
    Write-Host (Get-Text '缺少 Electron，请先运行 setup.cmd。' 'Electron is missing. Run setup.cmd first.')
    exit 1
}
& $bun scripts/dev.mjs @launch --home $dataDir --port $port
exit $LASTEXITCODE
