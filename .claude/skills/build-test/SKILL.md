---
name: build-test
description: Compiler et tester Hubkeep (backend Rust Tauri, front React/TS), et tester le serveur local (hooks + MCP) de bout en bout. À utiliser pour « build », « lancer les tests », « vérifier que ça compile », ou après toute modif de src-tauri/ ou src/.
---

# Compiler et tester Hubkeep

Le projet est côté Windows (`E:\ProjectDev\Hubkeep`). Depuis WSL, tout se lance via `cmd.exe /c` sur le chemin E:, jamais de build Linux sur `/mnt/e`.

## Étapes

1. Front : `cd /mnt/e/ProjectDev/Hubkeep && cmd.exe /c "npx tsc --noEmit && npx vite build"`.
2. Backend : `cd src-tauri && cmd.exe /c "cargo test --lib"` (tests de `paths`, `db`, `health`, `integration`, `assistant`, `launcher`, `runs`, `settings`, `winctl`, `tools`, `workspace`). `tauri::generate_context!` exige que `dist/` existe : lancer l'étape 1 avant.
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

- Lancer l'instance de test par un `.ps1` depuis WSL avec `(timeout 60 powershell.exe … -File start.ps1 >/dev/null 2>&1 &)` et lui faire écrire le PID dans un fichier : au premier plan, la commande reste accrochée tant que l'app tourne.
- zsh ne découpe pas une variable non quotée : `J='-H Content-Type:...'; curl $J` envoie un seul argument et le serveur répond 415. Écrire les en-têtes en clair (fonction `p` ci-dessus).
- Hooks : l'app les installe seule au démarrage (réglage `hooks_enabled`, vrai par défaut) et les retire quand on décoche. `integration::sync_hooks` ne fait **rien** quand `HUBKEEP_DATA_DIR` est défini : une instance de test ne touche jamais le vrai `~/.claude/settings.json`. Ne pas lancer une instance de test sans `HUBKEEP_DATA_DIR`. La fusion est couverte par `integration::tests`.
- Port de l'instance de test : 47899 et 47913 sont **aussi** dans la plage bloquée (erreur 10048, cf. plus bas). Prendre **51234** (vérifié libre le 2026-12-15) ou tester le port avec `TcpListener` avant.
- L'assistant n'utilise plus de clé API : il lance l'IA choisie (`assistant_agent`) sur l'abonnement de l'utilisateur. Instance de test : `"auto_triage":false,"triage_interval_min":0,"auto_summarize":false,"recap":"off"`, et un modèle léger (`haiku`, `gpt-5.6-luna`, `gemini-helium`) pour les essais.
- Le Gestionnaire d'identifiants Windows est **partagé** entre l'app installée et l'instance de test (`HUBKEEP_DATA_DIR` ne l'isole pas) : tout code qui touche au keyring au démarrage agit sur les vraies clés de l'utilisateur. Ne jamais supprimer une entrée keyring existante dans une migration (copier, pas déplacer).
- MCP : jamais enregistré par l'app. `/mcp` répond 404 tant que `mcp_enabled` est faux (case « Activer le serveur MCP » dans Intégration). Pour tester `/mcp` sur l'instance de test, mettre `"mcp_enabled":true` dans son `settings.json`.
- Tester la reprise ou le lancement d'agent : remplacer d'abord dans les paramètres de l'instance de test `resume_command` / `launch_command` par un `echo ... > /tmp/hk-...-test`, sinon un vrai `claude` s'ouvre dans Windows Terminal.
- `failed to build app` sans détail : l'exe de debug est encore ouvert. Ne fermer que l'instance de debug : `Get-Process hubkeep | ? { $_.Path -like 'E:\ProjectDev\*' } | Stop-Process -Force`.
- Recompiler sans fermer l'app de debug que l'utilisateur utilise : renommer l'exe ouvert (`mv hubkeep.exe hubkeep-running.exe` dans `target/debug`, pareil dans `target/debug/deps`), Windows l'autorise ; supprimer la copie une fois l'app relancée.
- Tester sur de vraies données : copier `hubkeep.db*` (avec `-wal` et `-shm`) dans un dossier Linux, puis `VACUUM INTO` vers le dossier de test. Ouvrir la base en direct par `/mnt/c` donne « disk I/O error ».
- Raccourcis globaux : l'instance de test entre en conflit avec l'app installée. Mettre `capture_shortcut` **et** `capture_screenshot_shortcut` à `""` (sans le second champ, il prend `Ctrl+Shift+J`).
- Le build de debug ouvre une console, c'est voulu (logs). `windows_subsystem = "windows"` dans `main.rs` ne vaut que pour le build release : vérifier l'absence de console avec un build release.
- React : un `useEffect(() => expr, ...)` qui renvoie une valeur fait planter le démontage (« l is not a function »). Toujours un bloc `{ ... }`.

## Lancer l'app pour l'utilisateur (« lance l'appli en local »)

Rebuild de debug (étape 3), puis lancement avec le vrai profil (données dans `%APPDATA%\fr.romainlabed.hubkeep`, port lu dans son `settings.json`) :
`powershell.exe -NoProfile -Command "Start-Process 'E:\ProjectDev\Hubkeep\src-tauri\target\debug\hubkeep.exe'"`.
Vérifier ensuite `curl -s http://127.0.0.1:<port>/health` (répond `hubkeep`). Le port est dans `%APPDATA%\fr.romainlabed.hubkeep\settings.json` (passé de 47821 à **40821** le 2026-12-09, voir ci-dessous). Le build de debug met ~10 s à ouvrir son serveur : attendre avec `powershell.exe -NoProfile -Command "Start-Sleep 6"` (le `sleep` en premier plan est bloqué dans Claude Code) avant de conclure qu'il ne répond pas.

Si `/health` ne répond pas alors que la fenêtre est ouverte, lire l'erreur stockée par l'app : relancer avec `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9224'` puis évaluer via CDP (comme `scripts/shots.mjs`) `window.__TAURI_INTERNALS__.invoke('integration_status')` → champ `server_error`. Avec le WSL en `networkingMode=mirrored`, Windows bloque une plage de ports invisible dans `netstat`/`Get-NetTCPConnection`/`excludedportrange` (observé : ~45000–48715, dont 47821 → `os error 10048`). Tester un port avec `[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,<port>).Start()` en PowerShell, en choisir un libre, l'écrire dans `settings.json` app fermée, puis relancer. Le hook installé dans `~/.claude/settings.json` contient le port : le réinstaller depuis l'app après un changement. Si une version installée tourne déjà, l'instance unique ramène sa fenêtre au lieu de lancer le debug : la fermer depuis la zone de notification (Quit) d'abord. L'utilisateur ferme lui-même l'app (la croix la range dans la zone de notification).

## Glisser-déposer

- Le glisser-déposer HTML5 (`draggable`/`onDrop`) exige `"dragDropEnabled": false` sur la fenêtre (`tauri.conf.json`), sinon Tauri le garde pour lui sous Windows. Une zone ne prend que son type (`text/item`, `Files`) ; la garde de `main.tsx` refuse les fichiers et liens lâchés ailleurs.
- Par CDP : `Input.setInterceptDrags`, souris jusqu'à `Input.dragIntercepted`, puis `Input.dispatchDragEvent`. Cela ne prouve pas le glisser à la vraie souris. Un fichier lâché ainsi n'est **jamais** ouvert par la fenêtre, même sans garde : vérifier `defaultPrevented` d'un `DragEvent` fabriqué, pas l'URL.

## Mises à jour

Ne jamais cliquer « Installer » sur une instance de test (l'installeur écraserait l'app de l'utilisateur). Simuler une ancienne version avec `--config <fichier contenant {"version":"0.0.1"}>` au build ; hors ligne : `HTTPS_PROXY=http://127.0.0.1:9` au lancement.

## Tester les tools MCP de bout en bout

1. Instance de test fermée, écrire dans `%TEMP%\hubkeep-test\settings.json` : `port` libre (40822 a marché), `mcp_enabled: true`. Sans la clé `mcp_disabled_tools`, la valeur par défaut s'applique (`delete_item` désactivé).
2. Pour tester `claim_item`/`list_sessions`, insérer deux sessions factices dans `%TEMP%\hubkeep-test\hubkeep.db` (sqlite3 Python, `state` `working` et `idle`) et écrire `%TEMP%\hk-ids.json` = `{"pid": <projet>, "item": <ticket todo>}`.
3. Lancer l'instance (variables de `dev-shots.ps1`), puis `node scripts/mcp-tools-smoke.mjs` (copié dans `%TEMP%` et lancé depuis PowerShell). Attendu : 20 tools listés (21 définis, `delete_item` coupé par défaut), second claim refusé (« already claimed by live session »), statut de projet invalide refusé, `delete_item` refusé (« disabled in Hubkeep settings »).
4. Ensuite remettre le port, supprimer les sessions factices et `UPDATE items SET claimed_by = NULL`.

Chaque nouveau tool : l'ajouter à `tools::definitions()` et `tools::call`, à `MCP_TOOL_INFO` dans `Settings.tsx` (groupe + phrase fr/en), à `EVENT_META` (`src/lib/events.tsx`) s'il écrit un événement, au tableau « MCP tools » du `README.md`, et à ce test.

Un ticket sans projet (boîte de réception globale) a `project_id` NULL : le lire en `Option<Option<i64>>` (existe ? / projet ?), sinon il passe pour inexistant (« unknown item »).

## Tester les notifications et l'ouverture du terminal avec une vraie session

1. Instance isolée (étape 4 plus haut) avec `notify_*` actifs, `port` 51234 et un `resume_command` neutralisé. Elle prend sa propre identité : liens `hubkeep-test://` et AppUserModelId `fr.romainlabed.hubkeep.test`, jamais ceux de l'app installée.
2. Vraie session Claude sans les hooks de l'utilisateur : `claude --model haiku --setting-sources project --settings <fichier de hooks vers le port de test> --strict-mcp-config`, dans sa propre fenêtre : `cmd.exe /c "wt.exe -w hktest nt wsl.exe -d Ubuntu -- zsh -lic '...'"` (sans `zsh -lic`, `claude` n'est pas dans le PATH).
3. Notifications envoyées : PowerShell, `ToastNotificationManager.History.GetHistory('fr.romainlabed.hubkeep.test')`, puis `.Content.GetXml()`. Une notification absente est normale si l'onglet de l'agent est au premier plan.
4. Un clic prend le focus : ne le simuler que si l'utilisateur est inactif (`GetLastInputInfo`), sinon ses frappes partent dans la fenêtre de test.
5. Nettoyer ensuite : `reg.exe delete HKCU\Software\Classes\hubkeep-test /f` et `...\AppUserModelId\fr.romainlabed.hubkeep.test /f`, plus le dossier de test.

Statuts lus dans `~/.claude/sessions/<pid>.json` (observés sur Claude Code 2.1.355) : `busy`, `waiting`, `shell` (tour fini, shell de fond actif), `idle`. À la fin d'un shell de fond, Claude relance un tour, puis envoie un `Stop` avec `background_tasks` vide : c'est lui qui notifie.

## Tester la page Outils (MCP et skills)

Avec `HUBKEEP_DATA_DIR`, `homes.rs` remplace les dossiers personnels par `<données>/home-wsl` et `<données>/home-windows` : une instance de test n'écrit jamais dans les vrais réglages des agents. Y créer `.claude/`, `.codex/`, `.gemini/config/` (un agent sans dossier n'a pas d'interrupteur) et de faux skills, ajouter les projets avec la commande `create_project`, puis appeler `list_skills`, `copy_skill`, `switch_server`… par CDP et relire les fichiers écrits.

Comment chaque agent coupe un MCP (vérifié le 2026-12-22, Claude Code 2.1.356, Codex 0.179.0, `agy` 1.6.2) :
- **Claude** : `deniedMcpServers: [{"serverName": …}]`, dans `~/.claude/settings.json` (partout) ou `--settings` (une session) ; vaut pour les MCP globaux, d'un dossier et de `.mcp.json`, garde la définition et la connexion. Ne pas utiliser `projects[…].disabledMcpServers` ni `mcp_toggle` : une session ne peut plus réactiver le MCP. `--disallowedTools mcp__x` ne le coupe pas. `~/.claude.json` : prendre le verrou `~/.claude.json.lock` (dossier).
- **Codex** : `enabled = false` dans `config.toml`, ou `config.mcp_servers.<nom>.enabled` dans `thread/start` et `thread/resume`, seulement pour un nom qu'il connaît. Preuve sans se fier au modèle : événements `mcpServer/startupStatus/updated`.
- **Antigravity** : `disabled: true` dans `~/.gemini/config/mcp_config.json` (parfois vide, 0 octet). Aucun réglage par conversation trouvé : ses MCP globaux démarrent toujours.

Un MCP qui marche des deux côtés (`servers.rs`, vérifié le 2026-12-23 avec un vrai MCP dans chaque sens et `claude mcp list`) :
- Une adresse est copiée telle quelle. Un programme n'est pas réinstallé : l'autre système lance celui qui existe, par `wsl.exe` ou par le script `~/.hubkeep/mcp-run`. Les variables passent grâce à `WSLENV` ; `wsl.exe -e` n'a pas le PATH de nvm, et un shell de connexion écrit son message d'accueil sur stdout, d'où ce script.
- Même MCP sur les deux systèmes = une ligne ; même nom mais réglages différents = deux lignes.
- Preuve rapide : `HOME=<données>/home-wsl claude mcp list` depuis ce dossier affiche « Connected » sans toucher aux vrais réglages.
- Les agents lancés par Hubkeep tournent dans WSL : la case d'un projet reste grisée tant que le MCP n'est pas connecté à WSL.

Depuis le chat (`/mcp` et `/skills`, `components/slashTools.tsx`, vérifié le 2026-12-23) : Claude et Codex voient un skill ajouté dans le dossier du projet sans redémarrer ; Antigravity ne lit les siens qu'au démarrage, d'où `update_conversation` avec `restart: true`. Un MCP demande toujours un redémarrage du processus (la conversation est gardée). Dans un worktree, le skill va dans cette copie : propriétaire `c<id de la conversation>` dans `skills.rs`. Piège d'un test par CDP : la liste du chat se clique par `.chat-open` ; si rien n'est trouvé, on teste sans le voir l'écran « Nouvelle conversation ».

Avant d'ajouter une classe CSS, chercher son nom dans `styles.css` : `.pick` et `.count` existaient déjà et la nouvelle règle modifiait d'autres écrans.

## Supprimer un projet

- La suppression efface tout et mémorise le chemin (`removed_projects`) : hooks et import l'ignorent jusqu'à un ajout explicite (« Nouveau projet », `register_project`). La tester sur une instance isolée seulement, avec un dépôt Git jetable contenant `.claude/settings.json` = `{"disableAllHooks": true}`.
- Vérifier que les processus sont arrêtés avec un motif ancré (`pgrep -f '^sleep 543$'`) : sans ancre, `pgrep` lancé par `execSync` trouve son propre shell (faux « encore en cours » et faux « démarré »).

## Tester le Chat (Claude, Codex, Antigravity) en vrai

1. Instance isolée (port 51234, `HUBKEEP_DATA_DIR` neuf, `--remote-debugging-port=9226`), avec dans `projects` un projet dont le dossier est un petit dépôt git jetable dans WSL.
2. `node.exe scripts/chat-smoke.mjs <id du projet>` : pour chaque IA, fichier créé sans demander, commande validée, commande refusée, interruption, reprise après redémarrage du processus. Modèles les moins chers, mais cela consomme les abonnements de l'utilisateur.
3. Fermer avec la commande `quit_app` (et non `Stop-Process`), puis `pgrep -af 'claude -p|codex app-server|agy acp'` dans WSL : plus rien de l'instance de test ne doit tourner (un `codex … --managed-daemon` peut venir d'un terminal de l'utilisateur : ne pas l'arrêter).
4. Piège : ces conversations Claude chargent les vrais hooks de `~/.claude/settings.json`, donc l'app de l'utilisateur les enregistre aussi et crée un faux projet au nom du dossier jetable. Fermer son app avant (avec son accord), ou lui dire quels projets supprimer.

Architecture : `agents.rs` ne fait que traduire (testable avec des messages enregistrés), `convo.rs` lance les processus et décide des autorisations. Protocoles vérifiés avec Claude Code 2.1.355, Codex 0.166.0 et `agy` 1.6.2 :
- **Claude** : `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`. Autorisations, questions (`AskUserQuestion`) et plans (`ExitPlanMode`) arrivent en `control_request` / `can_use_tool` ; une réponse à une question = `updatedInput.answers`. Limites 5 h / 7 j : `rate_limit_event` pendant une conversation, et la demande `get_usage` (`skip_behaviors: true`) hors conversation, en 2 s et sans consommer (vérifié le 2026-12-22 ; compte aussi les agents des terminaux). Relues selon `quota_refresh_min` (5 min par défaut, `useFreshAgents`).
- **Assistant** (`assistant.rs`, mode `study` de `agents.rs`) : lecture seule, réponse en JSON appliquée par `runs.rs`. Claude `--tools Read,Grep,Glob` sans hooks, MCP ni session enregistrée ; Codex `sandbox: read-only`, `ephemeral`, et chaque serveur MCP de `config/read` coupé dans `thread/start` ; Antigravity mode `plan`. `may_read` refuse toute demande hors du projet. Essai réel : capturer une note puis `revise_item` sans consigne, `plan_item`, `generate_recap`, `summarize_session` par CDP.
- **Claude, commandes `/`** : la réponse à `initialize` (`commands`) et `system/commands_changed` donnent la liste, propre au dossier (table `agent_commands`, `''` = partout). Une commande que Claude Code exécute lui-même (`/context`, `/usage`) ne répond que dans `result.result`, avec `num_turns: 0`.
- **Claude, coût et tokens** : `result.modelUsage` et `total_cost_usd` sont **cumulés**, et `--resume` les restaure. Un tour = différence avec le total précédent ; à la reprise, le point de départ vient de `get_usage` → `session.model_usage`. Codex donne des tokens sans prix (`thread/tokenUsage/updated`), Antigravity seulement le contexte.
- **Droits en plein tour** : `set_permission_mode` (Claude) s'applique tout de suite ; Codex attend le tour suivant. « Tout autoriser » = `bypassPermissions` (Claude), `danger-full-access` + `never` (Codex), accord automatique de Hubkeep (Antigravity).
- **Codex** : `codex app-server`. Une demande sur un fichier ne donne que l'`itemId` : garder les changements de `item/started`. Ignorer les messages d'un autre `threadId`.
- **Antigravity** : `agy acp` (JSON-RPC). Il numérote ses messages depuis zéro à chaque lancement et réutilise parfois le même après une action : d'où `salt` et `part` dans les clés. Régler `mode` avant le premier message. Modèles et quota : `agy models`, `agy usage --json`.
- Modèle et réflexion par défaut (`Out::Defaults`, colonne `agent_info.defaults`) : Claude `get_settings` → `applied` (lancé avec `--setting-sources user` et `disableAllHooks`, sinon le modèle choisi par l'utilisateur est ignoré ou une session apparaît) ; Codex `config/read` ; Antigravity `session/new` → `configOptions` (ne crée pas de conversation, seulement un journal).
- Lancement caché depuis Windows : le PATH du shell de l'utilisateur est lu une fois avec `zsh -lic`, puis `wsl.exe -e env PATH=… sh -c 'echo $$ >&2; … exec'`. Code 127 = outil absent. PowerShell casse les guillemets de ces arguments : tester avec node.
- Une session ouverte dans un terminal n'est jamais reprise dans l'app (`session_live`), et une conversation « Sans projet » travaille dans `~/.hubkeep/chat`, jamais dans le dossier personnel entier.

## Espaces de travail (canvas, terminal, orchestrateur)

- Géométrie (zoom, aimantation) : `node scripts/canvas-test.mjs` (inclus dans `npm run check`).
- De bout en bout, sur l'instance isolée lancée avec `--remote-debugging-port=9226`, port 51234, et un petit dépôt Git jetable enregistré comme projet : copier `scripts/workspace-smoke.mjs` dans `%TEMP%`, puis `node.exe workspace-smoke.mjs <id projet> none` (~20 s : glisser, isolation d'un module HTML, terminal, templates) ou `… <id projet> claude,codex,antigravity` (~20 s de plus par agent, modèles économiques, sur les abonnements de l'utilisateur).
- L'app Hubkeep de l'utilisateur, si elle tourne, enregistre le dépôt jetable comme projet à cause des hooks de Claude : lui dire lequel supprimer.
- Ne jamais lancer le test pendant qu'une compilation a échoué : il tournerait sur l'ancien binaire.
- Plusieurs agents partagent `/tmp` : jamais de script sous un nom générique (`/tmp/hk-edit.py`). Un agent a exécuté le script d'un autre, qui a modifié le mauvais worktree (2026-12-23). Utiliser le scratchpad de sa session ou `mktemp`, et des chemins absolus dans les scripts d'édition.
- Souris dans les terminaux zoomés (`TerminalView.tsx`, `unzoom`) : le test ci-dessus vérifie une sélection dézoomée. Pièges d'un test CDP : xterm ajoute à une sélection d'une ligne un bloc `.xterm-selection > div` de hauteur nulle ; ne pas lire le presse-papiers (`navigator.clipboard.readText` bloque), remplacer `writeText` dans la page ; `printf '\e[?1000h\e[?1006h'; cat -v` montre la cellule reçue par une application qui capte la souris.
- Agent dans un terminal sur un dossier jetable : la demande de confiance de Claude Code propose « No » par défaut (flèche bas puis Entrée).

Pièges vérifiés :
- Bilan de l'orchestrateur (`workspace::report`, vérifié le 2026-12-23) : demander à l'orchestrateur (`haiku`) deux `start_agent` avec `sleep 5` et `sleep 60`, instance en `"chat_mode":"bypass"` (sinon l'agent attend une autorisation, et un agent qui attend n'a pas fini). Une seule entrée `data.auto` après le second ; aucune après `stop_orchestrator`, `delete_project` ou `quit_app` puis relance.
- **ConPTY demande la position du curseur (`ESC[6n`) et attend la réponse** avant de lancer le programme : `pty.rs` répond lui-même, sinon un terminal ouvert sans page affichée reste vide.
- **Tauri injecte son pont (`__TAURI_INTERNALS__`, `ipc`) dans toutes les iframes**, même sandboxées. L'isolation d'un module HTML tient à la CSP de son document (`default-src 'none'`) et au `frame-src 'none'` d'`index.html` (sinon il ferait sortir des données en changeant d'adresse) : ne retirer ni l'un ni l'autre.
- Antigravity présente un outil MCP comme une commande (`call_mcp_tool`, avec `ServerName`/`ToolName`) : `agents.rs` le renomme `mcp__<serveur>__<outil>`.
- Deux instances sur le même port : la seconde démarre quand même, mais son orchestrateur n'aurait pas ses outils (il refuse maintenant de démarrer). Donner un port à chacune et vérifier `/health` ; dans `settings.json`, modifier le JSON avec un vrai parseur, l'app le réécrit avec des espaces.
- Module « Questions » (vérifié le 2026-12-23) : demander à l'orchestrateur (`start_orchestrator`, `haiku`) de poser trois questions, répondre par CDP, `Page.reload` au milieu, envoyer. Il lance ensuite volontiers un vrai agent de codage : appeler `stop_orchestrator` après l'essai. En plein travail : lui faire créer le module puis écrire une longue histoire dans le même tour, et envoyer pendant qu'il écrit.
- L'utilisateur teste une instance pendant qu'on compile : renommer son `hubkeep.exe` (Windows le permet pendant qu'il tourne), puis compiler.
