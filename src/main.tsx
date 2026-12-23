import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { Widget, WidgetAgents } from "./components/Widget";
import "./styles.css";

// a file or a link dropped outside a drop zone would open in place of the app
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    const data = e.dataTransfer;
    if (e.defaultPrevented || !data) return; // a zone took it
    const field = (e.target as Element).closest?.("input, textarea, [contenteditable]");
    if (!data.types.includes("Files") && (field || !data.types.includes("text/uri-list"))) return;
    e.preventDefault();
    data.dropEffect = "none";
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {location.hash === "#widget" ? <Widget /> : location.hash.startsWith("#widget-agents") ? <WidgetAgents above={location.hash.endsWith("-above")} /> : <App />}
  </StrictMode>,
);
