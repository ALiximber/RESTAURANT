$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$version = (Get-Content -Raw -Encoding UTF8 (Join-Path $workspace 'package.json') | ConvertFrom-Json).version
$installer = Join-Path $workspace "release/MesaCloud-Local-$version-Setup.exe"
$installDirectory = [IO.Path]::GetFullPath((Join-Path $workspace 'artifacts/installed-smoke'))
$profile = Join-Path $env:APPDATA 'MesaCloud Local'
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'MesaCloud Local.lnk'
$existing = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object DisplayName -EQ 'MesaCloud Local'
if ($existing -or (Test-Path -LiteralPath $profile) -or (Test-Path -LiteralPath $desktopShortcut) -or (Test-Path -LiteralPath $installDirectory)) {
  throw 'La prueba requiere un perfil sin MesaCloud instalado, sin datos existentes y sin carpeta de instalación previa. No se modificó nada.'
}
if (-not $installDirectory.StartsWith($workspace + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Ruta de instalación fuera del workspace.' }
$installed = $false
$marker = Join-Path $profile 'data/installer-smoke-marker.txt'
try {
  # NSIS requires /D last, with the remainder as the directory (without inner quotes).
  $setup = Start-Process -FilePath $installer -ArgumentList "/S /D=$installDirectory" -WindowStyle Hidden -Wait -PassThru
  if ($setup.ExitCode -ne 0) { throw "Instalación fallida: $($setup.ExitCode)" }
  $installed = $true
  $exe = Join-Path $installDirectory 'MesaCloud Local.exe'
  if (-not (Test-Path -LiteralPath $exe)) { throw 'No se encontró el ejecutable instalado.' }
  if (-not (Test-Path -LiteralPath $desktopShortcut)) { throw 'No se creó el acceso directo del escritorio.' }
  Write-Output 'PASS: instalación NSIS y acceso directo.'
  $env:MESACLOUD_PACKAGED_EXE = $exe
  & npm.cmd run test:packaged
  if ($LASTEXITCODE -ne 0) { throw 'Fallaron las pruebas del ejecutable instalado.' }
  New-Item -ItemType Directory -Path (Split-Path $marker) -Force | Out-Null
  Set-Content -LiteralPath $marker -Value 'MesaCloud installer test: retain app data' -Encoding UTF8
  $uninstaller = Join-Path $installDirectory 'Uninstall MesaCloud Local.exe'
  $uninstall = Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
  if ($uninstall.ExitCode -ne 0) { throw "Desinstalación fallida: $($uninstall.ExitCode)" }
  if (Test-Path -LiteralPath $exe) { throw 'El ejecutable sigue instalado.' }
  if (Test-Path -LiteralPath $desktopShortcut) { throw 'El acceso directo sigue presente.' }
  if (-not (Test-Path -LiteralPath $marker)) { throw 'La desinstalación eliminó el marcador de datos.' }
  Write-Output 'PASS: desinstalación, retiro de acceso directo y conservación del directorio de datos.'
  # Remove only our marker and empty test-created folders. Never recursively delete AppData.
  Remove-Item -LiteralPath $marker
  if (@(Get-ChildItem -LiteralPath (Split-Path $marker) -Force).Count -eq 0) { Remove-Item -LiteralPath (Split-Path $marker) }
  if (@(Get-ChildItem -LiteralPath $profile -Force).Count -eq 0) { Remove-Item -LiteralPath $profile }
} finally {
  Remove-Item Env:MESACLOUD_PACKAGED_EXE -ErrorAction SilentlyContinue
  if ($installed -and (Test-Path -LiteralPath (Join-Path $installDirectory 'MesaCloud Local.exe'))) {
    Write-Warning "La prueba no terminó. Se conserva la instalación de prueba en $installDirectory para diagnóstico."
  }
}
