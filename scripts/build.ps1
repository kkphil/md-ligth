$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$buildArgs = $args
$architecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
switch ($architecture) {
    'X64' { $nodeArch = 'x64'; $rustHost = 'x86_64-pc-windows-msvc'; $vcTools = 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64' }
    'Arm64' { $nodeArch = 'arm64'; $rustHost = 'aarch64-pc-windows-msvc'; $vcTools = 'Microsoft.VisualStudio.Component.VC.Tools.ARM64' }
    default { throw 'The Windows build requires an x64 or ARM64 system.' }
}

function Test-Node {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -or
        -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { return $false }
    & node.exe -e 'const [major, minor] = process.versions.node.split(/[.]/).map(Number); process.exit(major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22 ? 0 : 1);'
    return ($LASTEXITCODE -eq 0)
}

function Test-Rust {
    if (-not (Get-Command cargo.exe -ErrorAction SilentlyContinue) -or
        -not (Get-Command rustc.exe -ErrorAction SilentlyContinue)) { return $false }
    $version = & rustc.exe --version
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^rustc (\d+\.\d+\.\d+)') { return $false }
    if ([version]$Matches[1] -lt [version]'1.90.0') { return $false }
    & cargo.exe --version | Out-Null
    return ($LASTEXITCODE -eq 0)
}

function Test-WebView2 {
    $client = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($root in 'HKLM:\SOFTWARE\WOW6432Node', 'HKLM:\SOFTWARE', 'HKCU:\SOFTWARE') {
        $value = Get-ItemPropertyValue -Path "$root\$client" -Name pv -ErrorAction SilentlyContinue
        if ($value -and $value -ne '0.0.0.0') { return $true }
    }
    return $false
}

function Install-MicrosoftTool($url, $name, [string[]]$options) {
    $installer = Join-Path $tempDir $name
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $installer
    $signature = Get-AuthenticodeSignature -FilePath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|, )O=Microsoft Corporation(?:,|$)') {
        throw "Could not verify Microsoft's signature on $name."
    }
    $process = Start-Process -FilePath $installer -ArgumentList $options -Wait -PassThru
    if ($process.ExitCode -eq 3010) { throw 'Restart Windows to finish installing the build tools, then run this build again.' }
    if ($process.ExitCode -ne 0) { throw "$name failed with exit code $($process.ExitCode)." }
}

$tempDir = Join-Path ([IO.Path]::GetTempPath()) ('md-light-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempDir | Out-Null
try {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    $vsInstall = if (Test-Path $vswhere) { & $vswhere -latest -products '*' -requires $vcTools -property installationPath }
    if (-not $vsInstall) {
        Write-Host 'Installing Microsoft C++ Build Tools. Confirm the Windows installer to continue.'
        Install-MicrosoftTool 'https://aka.ms/vs/17/release/vs_buildtools.exe' 'vs_buildtools.exe' @(
            '--wait', '--passive', '--norestart', '--add', 'Microsoft.VisualStudio.Workload.VCTools',
            '--includeRecommended', '--add', $vcTools
        )
    }
    if (-not (Test-WebView2)) {
        Write-Host 'Installing the Microsoft WebView2 Runtime.'
        Install-MicrosoftTool 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' 'MicrosoftEdgeWebview2Setup.exe' @('/silent', '/install')
    }
    if (-not (Test-Node)) {
        $toolsDir = Join-Path $PWD '.build-tools'
        $nodeDir = Join-Path $toolsDir "node-win-$nodeArch"
        if (-not (Test-Path (Join-Path $nodeDir 'node.exe'))) {
            $baseUrl = 'https://nodejs.org/dist/latest-v22.x'
            $checksumPath = Join-Path $tempDir 'SHASUMS256.txt'
            Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHASUMS256.txt" -OutFile $checksumPath
            $checksums = Get-Content -LiteralPath $checksumPath -Raw
            $entry = [regex]::Match($checksums, "(?m)^([a-f0-9]{64})\s+(node-v22\.\d+\.\d+-win-$nodeArch\.zip)\s*$")
            if (-not $entry.Success) { throw 'Could not find a Node.js release for this platform.' }
            $archive = $entry.Groups[2].Value
            $zipPath = Join-Path $tempDir $archive
            Write-Host "Installing $archive in the checkout."
            Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$archive" -OutFile $zipPath
            if ((Get-FileHash -Algorithm SHA256 $zipPath).Hash -ne $entry.Groups[1].Value) { throw 'Node.js download checksum mismatch.' }
            Expand-Archive -LiteralPath $zipPath -DestinationPath $tempDir
            New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
            Move-Item -LiteralPath (Join-Path $tempDir ([IO.Path]::GetFileNameWithoutExtension($archive))) -Destination $nodeDir
        }
        $env:Path = "$nodeDir;$env:Path"
        if (-not (Test-Node)) { throw 'The downloaded Node.js could not run on this system.' }
    }
    if (-not (Test-Rust)) {
        $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
        $env:Path = "$(Join-Path $cargoHome 'bin');$env:Path"
        if (-not (Test-Rust)) {
            Write-Host 'Installing the stable Rust toolchain.'
            if (Get-Command rustup.exe -ErrorAction SilentlyContinue) {
                & rustup.exe toolchain install stable --profile minimal
            } else {
                $url = "https://static.rust-lang.org/rustup/dist/$rustHost/rustup-init.exe"
                $installer = Join-Path $tempDir 'rustup-init.exe'
                Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $installer
                $checksumPath = Join-Path $tempDir 'rustup-init.exe.sha256'
                Invoke-WebRequest -UseBasicParsing -Uri "$url.sha256" -OutFile $checksumPath
                $hash = ((Get-Content -LiteralPath $checksumPath -Raw) -split '\s+')[0]
                if ((Get-FileHash -Algorithm SHA256 $installer).Hash -ne $hash) { throw 'Rust installer checksum mismatch.' }
                & $installer -y --profile minimal --default-host $rustHost --default-toolchain stable --no-modify-path
            }
            if ($LASTEXITCODE -ne 0) { throw "Rust installation failed with exit code $LASTEXITCODE." }
            $env:RUSTUP_TOOLCHAIN = 'stable'
            if (-not (Test-Rust)) { throw 'Rust and Cargo could not be started after installation.' }
        }
    }

    & npm.cmd ci --include=dev --include=optional --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($buildArgs.Count -eq 0) { $buildArgs = @('--bundles', 'nsis', '--', '--locked') }
    & node.exe 'node_modules/@tauri-apps/cli/tauri.js' build @buildArgs
    exit $LASTEXITCODE
} finally {
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
}
