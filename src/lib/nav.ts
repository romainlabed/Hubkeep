import type { Page } from "../components/Shell";

/** Set by App, for what opens a page from anywhere (a session's button, a toast) without passing `go` down. */
export const nav: { go: (p: Page) => void; chat: (p: Page) => void; inApp: boolean } = {
  go: () => {},
  chat: (p) => nav.go(p), // a workspace on screen opens conversations on its canvas instead
  inApp: true,
};
