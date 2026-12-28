<#
.SYNOPSIS
    Recompila la extensión en home-server (Docker) y deja dist/ listo para Chrome.

.DESCRIPTION
    El repo vive en un share SMB de home-server (Ubuntu). NO ejecutes
    `npm install` / `npm run build` desde Windows sobre la ruta UNC o la unidad
    mapeada: los bindings nativos (rolldown, vitest) fallan con
    "Access is denied" en rutas de red.

    Este script ejecuta la compilación (o los tests) en home-server con un
    contenedor Node oficial, así que no hace falta Node instalado en el servidor
    ni en Windows. Usa el acceso SSH sin contraseña ya configurado
    (usuario@home-server) y `sudo -n docker` (sin contraseña).

    El script remoto se envía por stdin a `bash -s` para evitar los problemas
    de comillas de PowerShell 5.1 al pasar argumentos a ssh.exe.

.PARAMETER Test
    Ejecuta la suite de tests (`npm ci && npm test`) en lugar del build.
    No genera dist/.

.EXAMPLE
    .\rebuild.ps1          # compila y genera dist/
    .\rebuild.ps1 -Test    # ejecuta vitest en el servidor
#>
param(
    [string]$Server = 'home-server',
    [string]$RemotePath = '/home/usuario/docker/music/yt-music-plus',
    [string]$NodeImage = 'node:22-bookworm',
    [switch]$Test
)

$inner = if ($Test) { 'npm ci && npm test' } else { 'npm ci && npm run build' }

# Here-string con expansión controlada: `$ deja literal $(...) / $PWD para bash.
$remoteScript = @"
set -e
cd '$RemotePath'
sudo docker run --rm --user "`$(id -u):`$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm -v "`$PWD":/app -w /app $NodeImage sh -c '$inner'
exit 0
"@
# PowerShell 5.1 anade CR al final del stdin; acabar en LF lo deja en linea vacia.
$remoteScript = $remoteScript.Replace("`r`n", "`n") + "`n"

Write-Host "Ejecutando en ${Server}: $inner" -ForegroundColor Cyan
$remoteScript | ssh $Server 'bash -s'

if ($LASTEXITCODE -ne 0) {
    Write-Error "La operación remota falló (código de salida $LASTEXITCODE)."
    exit $LASTEXITCODE
}

if (-not $Test) {
    Write-Host 'dist/ generado en \\home-server\Usuario\docker\music\yt-music-plus\dist'
    Write-Host 'Recarga la extensión en chrome://extensions (botón Recargar) y la pestaña de YouTube Music.' -ForegroundColor Green
}
