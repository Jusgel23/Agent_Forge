import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";
import { initTheme } from "./theme.js";

initTheme();

// Focus rings are for keyboard users. Some widgets (Radix tabs, menus) move focus with
// script after a click, which browsers can treat as :focus-visible; remembering how the
// user last interacted lets styles.css hide rings after pointer use.
const root = document.documentElement;
window.addEventListener("pointerdown", () => { root.dataset.input = "pointer"; }, true);
window.addEventListener("keydown", (e) => {
  if (!e.metaKey && !e.ctrlKey && !e.altKey) root.dataset.input = "keyboard";
}, true);

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
