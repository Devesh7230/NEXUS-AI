param(
    [Parameter(Mandatory = $true)]
    [string] $OutputPath
)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'DiagnosticWorker.cs'
if (Test-Path -LiteralPath $OutputPath) { throw 'Choose a new output path.' }
& $compiler /nologo /warnaserror /target:exe /platform:x64 "/out:$OutputPath" $source
if ($LASTEXITCODE -ne 0) { throw 'Diagnostic worker compilation failed.' }
(Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash.ToLowerInvariant()
