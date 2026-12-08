---
name: release
description: Publier une version de Hubkeep (installeurs signés, release GitHub, latest.json pour la mise à jour automatique). À utiliser pour « faire une release », « publier », « sortir la version X ».
---

# Publier une version de Hubkeep

## Étapes

1. Monter la version dans `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` et `package.json`. Proposer le commit (`Chore: Bump version to X.Y.Z`), attendre l'accord, pousser.
2. Le dépôt `romainlabed/Hubkeep` doit rester public, sinon l'updater des apps installées ne peut pas télécharger `latest.json`.
3. `powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'E:\ProjectDev\Hubkeep\scripts\release.ps1' X.Y.Z "Notes"`.
   Il vérifie que tout est commité et poussé, appelle `scripts\build.ps1` (NSIS + MSI signés), puis crée la release avec l'installeur, son `.sig`, `latest.json` et le MSI.

## Pièges

- Clé de signature : `%USERPROFILE%\.tauri\hubkeep.key` (mot de passe vide). Ne jamais la commiter ni la régénérer : la clé publique est dans `tauri.conf.json`, en changer casse la mise à jour des installations existantes.
- Générer une clé (nouveau projet uniquement) depuis PowerShell, sans `-p` : `npx.cmd tauri signer generate --ci -w $env:USERPROFILE\.tauri\<app>.key`. Via `cmd.exe /c "... -p \"\""`, les guillemets deviennent le mot de passe et le build échoue avec « Wrong password for that key ».
- `gh` : celui de Windows s'il existe, sinon celui de WSL (déjà connecté), avec conversion des chemins via `wslpath`.
- La release se fait en local (pas de GitHub Actions) pour que la clé privée ne quitte jamais le PC. La CI (`.github/workflows/ci.yml`) ne fait que typer, builder le front et lancer les tests Rust.
