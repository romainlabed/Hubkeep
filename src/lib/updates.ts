import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useSyncExternalStore } from "react";

// outside the components: the banner and Settings show the same update, and Settings comes and goes
type State = { update: Update | null; dismissed: boolean; installing: boolean; error: string | null };
let state: State = { update: null, dismissed: false, installing: false, error: null };
const listeners = new Set<() => void>();
const patch = (p: Partial<State>) => { state = { ...state, ...p }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const useUpdate = () => useSyncExternalStore(subscribe, () => state);

let checking: Promise<Update | null> | null = null;
/** Look for a new version, without installing it. A failure keeps what was already found. */
export function checkForUpdate(): Promise<Update | null> {
  return (checking ??= check()
    .then((update) => {
      if (!state.installing) patch({ update, dismissed: false, error: null });
      return update;
    })
    .finally(() => { checking = null; }));
}

export const dismissUpdate = () => patch({ dismissed: true });

export async function install() {
  const { update, installing } = state;
  if (!update || installing) return;
  patch({ installing: true, error: null });
  try {
    await update.downloadAndInstall();
    await relaunch();
  } catch (e) {
    patch({ installing: false, error: String(e) });
  }
}
