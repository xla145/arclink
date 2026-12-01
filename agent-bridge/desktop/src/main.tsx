import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles/panel.css";

async function mount() {
  const state = new URLSearchParams(window.location.search).get("preview");
  const preview = import.meta.env.DEV && state !== null;
  const previewModule = preview ? await import("./preview") : null;
  const api = previewModule ? previewModule.previewBridge(state!) : undefined;
  const controllerApi = previewModule
    ? previewModule.previewControllerBridge(state!)
    : undefined;
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App
        api={api}
        controllerApi={controllerApi}
        preview={preview}
        initialPairing={preview && state === "pairing"}
        initialConsolePairing={preview && state === "console-pair"}
        initialTab={
          preview &&
          (state === "console" ||
            state === "console-empty" ||
            state === "console-pair")
            ? "console"
            : "devices"
        }
      />
    </React.StrictMode>,
  );
}
void mount();
