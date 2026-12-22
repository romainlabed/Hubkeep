import type { Page } from "../components/Shell";

/** Set by App, for what opens a page from anywhere (a session's button, a toast) without passing `go` down. */
export const nav: { go: (p: Page) => void; inApp: boolean } = { go: () => {}, inApp: true };
