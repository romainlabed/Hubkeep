import { useEffect, useRef } from "react";
import { initials, projectHue } from "../components/ui";
import { api, type Project } from "./api";
import { useLive } from "./hooks";

const SIZE = 96;

/** The project's logo, or its letter tile, as a base64 PNG: Windows notifications show neither SVG nor HTML. */
async function draw(p: Project): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const c = canvas.getContext("2d")!;
  const src = p.logo_path ? await api.projectLogo(p.id) : null;
  if (src) {
    const img = new Image();
    img.src = src;
    await img.decode();
    // an SVG without dimensions reports 0
    const w = img.naturalWidth || SIZE, h = img.naturalHeight || SIZE, k = SIZE / Math.max(w, h);
    c.drawImage(img, (SIZE - w * k) / 2, (SIZE - h * k) / 2, w * k, h * k);
  } else {
    // same colors as .project-logo
    const hue = projectHue(p.name, p.color);
    const g = c.createLinearGradient(0, 0, SIZE, SIZE);
    g.addColorStop(0, `hsl(${hue} 78% 60%)`);
    g.addColorStop(1, `hsl(${hue + 42} 82% 48%)`);
    c.fillStyle = g;
    c.beginPath();
    c.roundRect(0, 0, SIZE, SIZE, SIZE * 0.25);
    c.fill();
    c.fillStyle = "#fff";
    c.font = `700 ${SIZE * 0.42}px "Segoe UI Variable", "Segoe UI", sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(initials(p.name), SIZE / 2, SIZE * 0.53);
  }
  return canvas.toDataURL("image/png").split(",")[1];
}

/** Keep the notification icon of every project up to date. */
export function useProjectIcons() {
  const { data } = useLive(api.listProjects);
  const drawn = useRef(new Map<number, string>());
  useEffect(() => {
    for (const p of data ?? []) {
      const key = `${p.name}|${p.color}|${p.logo_path}`;
      if (drawn.current.get(p.id) === key) continue;
      drawn.current.set(p.id, key);
      draw(p).then((png) => api.saveProjectIcon(p.id, png)).catch((e) => console.error(`icon of ${p.name}: ${e}`));
    }
  }, [data]);
}
