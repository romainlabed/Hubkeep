---
name: release
description: Publier une version de Hubkeep (installeurs signés, release GitHub, latest.json pour la mise à jour automatique). À utiliser pour « faire une release », « publier », « sortir la version X ».
---

# Publier une version de Hubkeep

## Avant la release : la branche `integration`

Voulu par l'utilisateur (2026-12-23) : il teste toutes les features ensemble avant qu'elles aillent sur `main`.

- Les PR des tickets visent `integration` (`gh pr create --base integration --assignee @me`), fusionnées par l'agent quand les tests et la CI sont verts.
- `integration` → `main`, puis la release : seulement après sa validation explicite. Une seule release à la fin du plan, pas une par vague.
- Plusieurs lots prêts en même temps : fusionner chaque branche dans la suivante en local, ouvrir toutes les PR (la CI tourne en parallèle), tester la dernière branche, puis fusionner les PR dans l'ordre. `git diff origin/integration <dernière branche>` doit être vide.
- `workspace-smoke.mjs` sur d'autres ports : remplacer 9226 **et** 51234 dans une copie, sinon le contrôle d'isolation du réseau vise la mauvaise instance.

## Étapes

1. Monter la version dans `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` et `package.json`. Proposer le commit (`Chore: Bump version to X.Y.Z`), attendre l'accord, pousser.
2. Le dépôt `romainlabed/Hubkeep` doit rester public, sinon l'updater des apps installées ne peut pas télécharger `latest.json`.
3. `powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'E:\ProjectDev\Hubkeep\scripts\release.ps1' X.Y.Z "Notes"`.
   Il vérifie que tout est commité et poussé, appelle `scripts\build.ps1` (NSIS + MSI signés), puis crée la release avec l'installeur, son `.sig`, `latest.json` et le MSI.

## Pièges

- `main` est protégée (activé le 2026-12-15) : PR obligatoire (0 approbation), CI `app` verte avant merge, pas de force push ni de suppression ; l'admin peut contourner. Donc le bump de version passe par une PR. Release ensuite depuis le worktree sur une branche qui suit `origin/main` à jour (`git switch -c release-X.Y.Z --track origin/main`), pas depuis le checkout principal.

- Clé de signature : `%USERPROFILE%\.tauri\hubkeep.key` (mot de passe vide). Ne jamais la commiter ni la régénérer : la clé publique est dans `tauri.conf.json`, en changer casse la mise à jour des installations existantes.
- Générer une clé (nouveau projet uniquement) depuis PowerShell, sans `-p` : `npx.cmd tauri signer generate --ci -w $env:USERPROFILE\.tauri\<app>.key`. Via `cmd.exe /c "... -p \"\""`, les guillemets deviennent le mot de passe et le build échoue avec « Wrong password for that key ».
- `gh` : celui de Windows s'il existe, sinon celui de WSL (déjà connecté), avec conversion des chemins via `wslpath`.
- La release se fait en local (pas de GitHub Actions) pour que la clé privée ne quitte jamais le PC. La CI (`.github/workflows/ci.yml`) ne fait que typer, builder le front et lancer les tests Rust.
- PR empilées : fusionner dans l'ordre, et vérifier `baseRefName` = `main` avant chaque fusion. `gh pr edit --base` (gh de WSL) échoue avec « Projects (classic) is being deprecated » sans changer la cible : utiliser `gh api -X PATCH repos/romainlabed/Hubkeep/pulls/<n> -f base=main`.
- La release peut se lancer depuis un worktree propre et poussé, si `git diff origin/main` est vide : le tag est posé sur `main`. Notes sur plusieurs lignes : petit script PowerShell avec un here-string qui appelle `release.ps1`.
- Avant de publier, essayer `target\release\hubkeep.exe` avec `HUBKEEP_DATA_DIR` sur une copie d'une ancienne base (ports et réglages de test : skill `verifier-ui`). Après, comparer l'installeur en ligne au local et lire `latest.json`.
- Worktree créé avec le git de WSL : son fichier `.git` contient un chemin `/mnt/e/...` que le git de Windows (utilisé par `release.ps1`) ne lit pas (« not a git repository »). Avant la release, dans le worktree : `echo "gitdir: ../../Hubkeep/.git/worktrees/<nom>" > .git`.
