---
name: readme-media
description: Régénérer les GIF animés et captures du README de Hubkeep (motion design de l'app, démo, visuels GitHub) à partir d'un espace de démo fictif. À utiliser pour « refaire les GIF du README », « mettre à jour les captures », « rendre le README joli », après un changement visible de l'UI.
---

# Médias du README (GIF + captures)

Consigne de l'utilisateur : README joli, en anglais, avec des animations de l'app et une explication claire du fonctionnement. Jamais de données réelles : uniquement l'espace de démo fictif (Orbitly, Ledgerline, Pixelforge, Tidepool, Nimbus CLI, Atlas Docs).

## Étapes (depuis WSL, worktree)

1. Build debug : `cmd.exe /c "cd /d E:\ProjectDev\Hubkeep.worktrees\<slug> && npx tauri build --debug --no-bundle"`.
2. Dossier de données isolé `%TEMP%\hubkeep-demo` avec `settings.json` :
   `{"port":40823,"language":"en","theme":"dark","autostart":false,"notify_waiting":false,"notify_done":false,"notify_conflict":false,"recap":"off","health_interval_min":0,"auto_update":false,"capture_shortcut":"","close_to_tray":false,"hooks_enabled":false,"mcp_enabled":true,"auto_summarize":false}`
   (port libre pour avoir « Live » dans la barre ; 47899 est bloqué sur ce PC).
3. Lancer une fois l'app avec `HUBKEEP_DATA_DIR=%TEMP%\hubkeep-demo` et `WEBVIEW2_USER_DATA_FOLDER=%TEMP%\hubkeep-demo\webview` (8 s), l'arrêter : la base est créée.
4. `python3 scripts/readme-media/seed-demo.py /mnt/c/Users/<user>/AppData/Local/Temp/hubkeep-demo/hubkeep.db <scratchpad>/demo/ProjectDev`. Les dates sont relatives à maintenant : reseeder juste avant chaque enregistrement. Le dossier des projets de démo doit être côté WSL (le README d'Orbitly y est écrit et lu via `\\wsl.localhost`).
5. Copier `scripts/readme-media/record.mjs` dans `%TEMP%`, relancer l'instance avec en plus `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9224`, attendre 10 s, puis depuis PowerShell : `node hk-record.mjs "$env:TEMP\hk-readme" <chemin WSL du dossier de démo>` (le 2e argument est remplacé par `~/ProjectDev` à l'écran). Arrêter l'instance par son PID.
6. `scripts/readme-media/make-gifs.sh /mnt/c/Users/<user>/AppData/Local/Temp/hk-readme` (ffmpeg WSL) → `docs/media/*.gif` (960 px, 14 fps, palette) et `*.png` (1280 px). ~7–8 Mo au total, tour.gif ~3 Mo.
7. Vérifier des images extraites (`ffmpeg -ss <s> -i x.gif -frames:v 1 out.png`) avant de commiter.

## Pièges

- `record.mjs` fixe la fenêtre à 1440×900 (`Emulation.setDeviceMetricsOverride`), active le focus émulé (sinon presse-papiers et saisie échouent), masque le bandeau `.callout` (hooks désactivés en démo) et ajoute un faux curseur animé + onde de clic.
- La saisie (`Input.insertText`) va dans l'élément focalisé : `el.click()` en JS ne focalise pas, le helper `click()` appelle `focus()` sur les champs. Sans ça, le texte part dans le mauvais champ.
- Un élément proche du bas est caché par le bouton assistant : `click()` recentre l'élément s'il est à moins de 130 px du bas.
- Les sélecteurs utilisent les libellés anglais (`language: "en"`) : un libellé i18n renommé casse le script.
