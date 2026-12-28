# AGENTS.md

## Referencia principal del proyecto

Antes de realizar cualquier tarea en este repositorio, **lee y aplica** las
instrucciones y el contexto definidos en `GEMINI.md` (ubicado en la raíz).
Ese archivo contiene la arquitectura, convenciones, scripts y contexto del
proyecto base.

Pasos obligatorios al iniciar una tarea:
1. Leer `GEMINI.md` completo antes de proponer cambios.
2. Consultar los archivos relevantes que se mencionen allí.
3. Solo entonces empezar a editar.

## Precedencia de instrucciones

- Para la **arquitectura base, convenciones y estilo** del proyecto:
  sigue `GEMINI.md`.
- Para **cambios específicos del fork** (nuevos módulos, comandos,
  decisiones locales): sigue lo indicado en este `AGENTS.md`.
- Si hay conflicto entre ambos, **este `AGENTS.md` tiene prioridad** para
  lo relacionado con el fork; `GEMINI.md` prevalece para el resto.

## Contexto específico del fork

Este fork añade la funcionalidad de importar cambios desde JSON
(`cambios_youtube.json`) a las playlists de YouTube Music.

Archivos nuevos o modificados respecto al proyecto original:
- `scripts/change-importer.js` — lógica pura de parseo, ejecución de acciones (con batching por playlist y opción `simulate`) y resumen.
- `scripts/yt-music-api.js` — extendido con `removeTracksByVideoIds` y `addTracks` (dedupe en cliente, ambos con `dryRun` para simulación).
- `html/in-site-popup.html` / `styles/in-site-popup.scss` — pantalla exclusiva "Importar JSON Cambios" dentro del popup in-page (botón en el footer de selección de playlists).
- `scripts/bridge.js` / `scripts/bridge-ui.js` — lógica y UI de esa pantalla: validación del JSON al cargarlo, modo simulación, progreso y resumen.
- `scripts/content.js` — persiste el último log de importación en `chrome.storage.local`.
- `utils/popup-manager.js` — oculta la pantalla de importación al cambiar de pantalla.

Convenciones a respetar en este fork:
- Primero bajas, después altas, dentro de cada playlist.
- Respetar el marcador `approved` de cada entrada del JSON.
- No repetir detecciones de conflicto: ya vienen en `warnings`.

## Compilación (rebuild) y tests

Este repo vive en un share SMB de `home-server` (Ubuntu, 192.168.0.10) en
`/home/usuario/docker/music/yt-music-plus`. **No ejecutes `npm install` /
`npm test` / `npm run build` desde Windows sobre la ruta UNC** (`\\home-server\...`
o la unidad `Z:`): los bindings nativos (`rolldown`, `vitest`) fallan con
`Access is denied` en rutas de red. Tampoco hay `node`/`npm` en el PATH de
Windows.

Compila y prueba siempre en `home-server` con el contenedor Node oficial
(no hace falta Node instalado en el servidor ni en Windows):

```powershell
.\rebuild.ps1          # npm ci && npm run build -> genera dist/
.\rebuild.ps1 -Test    # npm ci && npm test (suite completa)
```

Detalles:
- Usa SSH sin contraseña (`usuario@home-server`) y `sudo -n docker`.
- Envía el script remoto por stdin a `bash -s` para evitar los problemas de
  comillas de PowerShell 5.1 al pasar argumentos a `ssh.exe`.
- `dist/` está en `.gitignore`. Tras compilar, cargar en Chrome como extensión
  descomprimida (`chrome://extensions` -> Modo de desarrollador -> Cargar
  descomprimida -> `dist/`), o pulsar Recargar si ya estaba cargada, y recargar
  la pestaña de YouTube Music.
- Si `rebuild.ps1` no está disponible, el comando manual equivalente es:
  `ssh home-server` y dentro:
  `cd /home/usuario/docker/music/yt-music-plus && sudo docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm -v "$PWD":/app -w /app node:22-bookworm sh -c "npm ci && npm run build"`

## Flujo de trabajo esperado

1. Leer `GEMINI.md`.
2. Revisar los archivos del fork listados arriba si la tarea los toca.
3. Proponer cambios, mostrando el `git diff` antes de commitear.
4. No modificar `GEMINI.md` salvo petición explícita.
5. Si el cambio toca código de la extensión, ejecuta `.\rebuild.ps1`
   (ver "Compilación (rebuild) y tests") para regenerar `dist/`.