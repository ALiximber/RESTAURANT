# Requires the existing Microsoft Print To PDF driver and permission to create a temporary queue.
param([string]$Executable,[switch]$FullSuite)
$ErrorActionPreference='Stop'
$project=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tag=[guid]::NewGuid().ToString()
$device="MesaCloud review $tag"
$destination=Join-Path $project "artifacts\thermal-review-$tag.pdf"
$out=Join-Path $project "artifacts\print-check-$tag"
$oldQueue=$env:MESACLOUD_TEST_PDF_QUEUE
$oldFile=$env:MESACLOUD_TEST_PDF_FILE
$oldExe=$env:MESACLOUD_PACKAGED_EXE
Push-Location $project
try {
  New-Item -ItemType Directory -Path (Join-Path $project 'artifacts') -Force | Out-Null
  Add-PrinterPort -Name $destination
  try {
    Add-Printer -Name $device -PortName $destination -DriverName 'Microsoft Print To PDF'
    try {
      $env:MESACLOUD_TEST_PDF_QUEUE=$device
      $env:MESACLOUD_TEST_PDF_FILE=$destination
      if ($Executable) {$env:MESACLOUD_PACKAGED_EXE=(Resolve-Path -LiteralPath $Executable).Path}
      $options=@('test','--output',$out,'--reporter=list')
      if (-not $FullSuite) {$options+=@('-g','cajero offline')}
      & .\node_modules\.bin\playwright.cmd @options
      if ($LASTEXITCODE -ne 0) {throw "Playwright exit $LASTEXITCODE"}
      Write-Output "Evidencia: $out"
    } finally {Remove-Printer -Name $device}
  } finally {
    # Windows can acknowledge queue deletion before the spooler releases its port.
    for ($attempt=1; $attempt -le 20; $attempt++) {
      try {Remove-PrinterPort -Name $destination -ErrorAction Stop; break}
      catch {
        if ($_.FullyQualifiedErrorId -notmatch '0x800700aa' -or $attempt -eq 20) {throw}
        Start-Sleep -Milliseconds 500
      }
    }
  }
} finally {
  $env:MESACLOUD_TEST_PDF_QUEUE=$oldQueue
  $env:MESACLOUD_TEST_PDF_FILE=$oldFile
  $env:MESACLOUD_PACKAGED_EXE=$oldExe
  Pop-Location
}
