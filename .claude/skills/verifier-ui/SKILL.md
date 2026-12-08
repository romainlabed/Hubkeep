---
name: verifier-ui
description: Vérifier visuellement l'interface Hubkeep (captures de toutes les pages en clair et sombre, ou parcours interactif : fiche projet, ticket, capture). À utiliser pour « vérifier l'UI », « faire des captures », « screenshot », « voir si le design est cassé », après une modif du front.
---

# Vérifier l'UI de Hubkeep par captures

## Étapes

1. Construire l'app de debug (skill `build-test`, étape 3).
2. Toutes les pages, clair + sombre : `powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'E:\ProjectDev\Hubkeep\scripts\dev-shots.ps1'` (instance isolée `%TEMP%\hubkeep-test`, port CDP 9224). PNG dans `/mnt/c/Users/romai/AppData/Local/Temp/hubkeep-shots/`. Options de `shots.mjs` : `SHOTS_ONLY`, `SHOTS_THEMES`, `SHOTS_WAIT`, `SHOTS_SCROLL`.
3. Parcours interactif : un script Node qui se connecte au port 9224 (`/json` → `webSocketDebuggerUrl`), lance `Runtime.evaluate` puis `Page.captureScreenshot`. Passer le JS dans un **fichier** lu par le script : en argument via `cmd.exe /c`, les guillemets et espaces cassent l'expression (« SyntaxError: Invalid or unexpected token »). Sélecteurs utiles : `.sidebar .nav`, `.project-card`, `.tabs button`, `.item-card`. Les commandes Tauri s'appellent depuis la page avec `window.__TAURI_INTERNALS__.invoke('<commande>', {...})`.
4. Lire chaque PNG : débordements, retours à la ligne, textes non traduits, contraste du mode clair.

## Règles de design voulues par l'utilisateur

App moderne, mode clair et mode sombre (thème Système par défaut), couleur d'accent réglable, tout paramétrable dans Paramètres. Les états (travaille, en attente, inactif) ont toujours une icône et un libellé, jamais la couleur seule.
