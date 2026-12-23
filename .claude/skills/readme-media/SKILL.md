---
name: readme-media
description: Régénérer les GIF animés et captures du README de Hubkeep (motion design de l'app, démo, visuels GitHub) à partir d'un espace de démo fictif. À utiliser pour « refaire les GIF du README », « mettre à jour les captures », « rendre le README joli », après un changement visible de l'UI.
---

# Médias du README (GIF + captures)

Consigne de l'utilisateur : README joli, en anglais, avec des animations de l'app et une explication claire du fonctionnement. Jamais de données réelles : uniquement l'espace de démo fictif (Orbitly, Ledgerline, Pixelforge, Tidepool, Nimbus CLI, Atlas Docs).

## Étapes (depuis WSL, worktree)

1. Build debug : `cmd.exe /c "cd /d E:\ProjectDev\Hubkeep.worktrees\<slug> && npx tauri build --debug --no-bundle"`.
2. Dossier de données isolé `%TEMP%\hubkeep-demo` avec `settings.json` :
   `{"port":40823,"language":"en","theme":"dark","autostart":false,"notify_waiting":false,"notify_done":false,"notify_conflict":false,"recap":"off","health_interval_min":0,"auto_update":false,"capture_shortcut":"","close_to_tray":false,"hooks_enabled":false,"mcp_enabled":true,"auto_summarize":false,"auto_triage":false,"triage_interval_min":0,"quota_refresh_min":60,"top_bar":{"shape":"logo","quota_style":"fill","quota_name":false,"quota_rotate":false}}` (`quota_refresh_min` à 60 : sinon l'app lirait les vrais quotas)
   (port libre pour avoir « Live » dans la barre ; 47899 est bloqué sur ce PC).
3. Lancer une fois l'app avec `HUBKEEP_DATA_DIR=%TEMP%\hubkeep-demo` et `WEBVIEW2_USER_DATA_FOLDER=%TEMP%\hubkeep-demo\webview` (8 s), l'arrêter : la base est créée.
4. `python3 scripts/readme-media/seed-demo.py /mnt/c/Users/<user>/AppData/Local/Temp/hubkeep-demo/hubkeep.db <scratchpad>/demo/ProjectDev`. Les dates sont relatives à maintenant : reseeder juste avant chaque enregistrement. Le dossier des projets de démo doit être côté WSL (le README d'Orbitly y est écrit et lu via `\\wsl.localhost`).
5. Copier `scripts/readme-media/record.mjs` dans `%TEMP%`, relancer l'instance avec en plus `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9224`, attendre 10 s, puis depuis PowerShell : `node hk-record.mjs "$env:TEMP\hk-readme" <chemin WSL du dossier de démo>` (le 2e argument est remplacé par `~/ProjectDev` à l'écran). Arrêter l'instance par son PID.
6. `scripts/readme-media/make-gifs.sh /mnt/c/Users/<user>/AppData/Local/Temp/hk-readme` (ffmpeg WSL ; si le checkout est en CRLF, `pipefail: invalid option name` : lancer `bash <(tr -d "\r" < …)` depuis une copie LF) → `docs/media/*.gif` (960 px, 14 fps, palette) et `*.png` (1280 px). ~7–8 Mo au total, tour.gif ~3 Mo.
7. Vérifier des images extraites (`ffmpeg -ss <s> -i x.gif -frames:v 1 out.png`) avant de commiter.

## Pièges

- Refaire seulement certains médias : `ONLY=tour,workspace` (depuis WSL : `WSLENV=ONLY ONLY=… node.exe hk-record.mjs …`). Compter ~35 s par clip et autant pour la conversion.
- Un projet s'ouvre sur son espace (canvas) et la barre latérale n'y montre que des icônes : chercher ses boutons par `textContent`, pas `innerText`, et cliquer sur « Overview » avant de montrer la fiche.
- L'espace d'Orbitly et la conversation de son orchestrateur viennent de `seed-demo.py`. Pas de module Terminal dans la démo : il lancerait le vrai shell de l'utilisateur.

- Ports : 40823 peut être pris ; 51234 marche (vérifié le 2026-12-22). Prendre un dossier neuf (`%TEMP%\hubkeep-demo2`) si `hubkeep-demo` existe déjà.
- **Vérifier que les quotas affichés sont ceux de la démo** (Claude 34 % / 21 %) dans toutes les images, et que `limits` dans `agent_info` n'a pas changé après l'enregistrement : sans `defaults` dans `agent_info`, « Nouvelle conversation » lisait les vraies limites (arrivé le 2026-12-22, corrigé dans `seed-demo.py`).
- Enregistrer dans l'heure qui suit le seed : au-delà, l'écran « Nouvelle conversation » interroge les vraies IA et montrerait les vraies limites d'abonnement de l'utilisateur.
- `record.mjs` suit la navigation à deux modes : Paramètres par l'engrenage, thème par l'icône soleil/lune, clip `chat` par le sélecteur Hub / Chat. Le tableau en colonnes n'existe plus : la capture est `backlog.png`.
- Si `record.mjs` échoue en route, relancer l'app avant de recommencer : sinon un second curseur reste figé au milieu de tous les clips.
- `record.mjs` fixe la fenêtre à 1440×900 (`Emulation.setDeviceMetricsOverride`), active le focus émulé (sinon presse-papiers et saisie échouent), masque le bandeau `.callout` (hooks désactivés en démo) et ajoute un faux curseur animé + onde de clic.
- La saisie (`Input.insertText`) va dans l'élément focalisé : `el.click()` en JS ne focalise pas, le helper `click()` appelle `focus()` sur les champs. Sans ça, le texte part dans le mauvais champ.
- Les sélecteurs utilisent les libellés anglais (`language: "en"`) : un libellé i18n renommé casse le script.
