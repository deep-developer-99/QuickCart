import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";

import App from "./App";
import { store } from "./store/store";

import "./index.css";

const focusRoot = document.documentElement;
focusRoot.dataset.focusModality = "pointer";
if (focusRoot.dataset.focusModalityListeners !== "true") {
  focusRoot.dataset.focusModalityListeners = "true";
  document.addEventListener("pointerdown", () => {
    focusRoot.dataset.focusModality = "pointer";
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Tab") focusRoot.dataset.focusModality = "keyboard";
  }, true);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Provider store={store}>
      <App />
    </Provider>
  </StrictMode>,
);
