// UX-SPEC §§2 and 12. Browser-safe palette and editorial copy checks.
import { useEffect, useState } from "preact/hooks";
export * from "./palettes";
export { auditHumanCopy } from "../../blueprints/viewspec/human-copy";

export function useMode() {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia(query);
    const change = () => setDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return dark ? "dark" : "light";
}

// A floor number alone is hard to place outside the map. Use the visible scene title when supplied.
export function placeTitle(place?: string, scene?: string) {
  const title = scene?.split(" · ")[0].trim();
  if (!place) return scene;
  return title && title !== place && /^(?:[FB]\d+|SB|Roof|Grounds)$/i.test(place) ? title + " · " + place : place;
}
