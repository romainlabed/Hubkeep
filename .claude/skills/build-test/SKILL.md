---
name: build-test
description: Compiler et tester Hubkeep (backend Rust Tauri, front React/TS), et tester le serveur local (hooks + MCP) de bout en bout. À utiliser pour « build », « lancer les tests », « vérifier que ça compile », ou après toute modif de src-tauri/ ou src/.
---

# Compiler et tester Hubkeep

Le projet est côté Windows (`E:\ProjectDev\Hubkeep`). Depuis WSL, tout se lance via `cmd.exe /c` sur le chemin E:, jamais de build Linux sur `/mnt/e`.

## Étapes

1. Front : `cd /mnt/e/ProjectDev/Hubkeep && cmd.exe /c "npx tsc --noEmit && npx vite build"`.
2. Backend : `cd src-tauri && cmd.exe /c "cargo test --lib"` (tests de `paths`, `db`, `health`, `integration`, `assistant`, `launcher`). `tauri::generate_context!` exige que `dist/` existe : lancer l'étape 1 avant.
3. App de debug : `cmd.exe /c "npx tauri build --debug --no-bundle"` → `src-tauri\target\debug\hubkeep.exe`.
4. Instance isolée (ne touche ni aux données ni au port de l'app installée) : dossier `%TEMP%\hubkeep-test` avec un `settings.json` qui met `"port": 47899` et coupe notifications/autostart/récap/maj (voir `scripts/dev-shots.ps1`), puis
   `powershell.exe -NoProfile -Command "\$env:HUBKEEP_DATA_DIR=\"\$env:TEMP\hubkeep-test\"; \$env:WEBVIEW2_USER_DATA_FOLDER=\"\$env:TEMP\hubkeep-test\webview\"; \$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9224'; Start-Process 'E:\ProjectDev\Hubkeep\src-tauri\target\debug\hubkeep.exe'"`.
   Avec `HUBKEEP_DATA_DIR`, l'app saute le verrou d'instance unique.
5. Serveur local depuis WSL (réseau WSL en mode mirrored, `127.0.0.1` atteint Windows) :
   ```bash
   p() { curl -s -m 5 -X POST -H 'Content-Type: application/json' --data-binary "$2" "http://127.0.0.1:47899$1"; }
   p /hooks '{"hook_event_name":"SessionStart","session_id":"test-1","cwd":"/mnt/e/ProjectDev/Hubkeep"}'
   p /mcp '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   p /mcp '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_project_context","arguments":{"project":"Hubkeep"}}}'
   ```

## Pièges

- zsh ne découpe pas une variable non quotée : `J='-H Content-Type:...'; curl $J` envoie un seul argument et le serveur répond 415. Écrire les en-têtes en clair (fonction `p` ci-dessus).
- Ne jamais tester « Installer les hooks » / « Enregistrer le MCP » depuis l'instance de test : ça modifie le vrai `~/.claude/settings.json` et la config MCP de l'utilisateur. La fusion est couverte par `integration::tests`.
- Tester la reprise ou le lancement d'agent : remplacer d'abord dans les paramètres de l'instance de test `resume_command` / `launch_command` par un `echo ... > /tmp/hk-...-test`, sinon un vrai `claude` s'ouvre dans Windows Terminal.
- `failed to build app` sans détail : l'exe de debug est encore ouvert. Ne fermer que l'instance de debug : `Get-Process hubkeep | ? { $_.Path -like 'E:\ProjectDev\*' } | Stop-Process -Force`.
- React : un `useEffect(() => expr, ...)` qui renvoie une valeur fait planter le démontage (« l is not a function »). Toujours un bloc `{ ... }`.
