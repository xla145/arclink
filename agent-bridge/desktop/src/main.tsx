import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { WorkspaceApp } from "./WorkspaceApp";
import { bridge } from "./bridge";
import "./styles/panel.css";
import "./styles/workspace.css";

async function mount() {
  const params = new URLSearchParams(window.location.search);
  const windowKind = params.get("window");
  const state = params.get("preview");
  const preview = import.meta.env.DEV && state !== null;
  const previewModule = preview ? await import("./preview") : null;
  const controllerApi = previewModule
    ? previewModule.previewControllerBridge(state!)
    : undefined;
  const api = previewModule ? previewModule.previewBridge(state!) : undefined;

  if (windowKind === "workspace") {
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <WorkspaceApp
          api={controllerApi}
          localApi={api ?? bridge}
          initialDeviceId={params.get("deviceId") ?? ""}
          initialProjectId={params.get("projectId") ?? ""}
          initialThreadId={params.get("threadId") ?? ""}
          preview={preview}
        />
      </React.StrictMode>,
    );
    return;
  }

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
