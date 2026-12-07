// Light / dark theme. The choice ("light" | "dark" | "system") is saved in localStorage;
// "system" follows prefers-color-scheme live. The resolved theme is written to
// <html data-theme="..."> where the CSS variables pick it up.

import { useEffect, useState } from "react";

const KEY = "forge.theme";
const EVENT = "forge-theme";
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export const themePref = () => localStorage.getItem(KEY) || "system";
const resolve = (pref) => (pref === "system" ? (media().matches ? "dark" : "light") : pref);

export function applyTheme(pref = themePref()) {
  document.documentElement.dataset.theme = resolve(pref);
  document.documentElement.style.colorScheme = resolve(pref);
  window.dispatchEvent(new Event(EVENT));
}

export function setThemePref(pref) {
  localStorage.setItem(KEY, pref);
  applyTheme(pref);
}

// Call once at startup: applies the theme and follows system changes while on "system".
export function initTheme() {
  applyTheme();
  media().addEventListener("change", () => themePref() === "system" && applyTheme());
}

export function useTheme() {
  const read = () => ({ pref: themePref(), resolved: document.documentElement.dataset.theme || "dark" });
  const [state, setState] = useState(read);
  useEffect(() => {
    const on = () => setState(read());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return state;
}
