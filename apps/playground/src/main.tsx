import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { loadWorkspace } from "./document-session.js";
import { loadPluginStorage } from "./plugin-storage.js";
import { observeInstallation } from "./use-pwa.js";
import { preferredLocale, setLanguage } from "./language.js";
import { t } from "@thatswrite/core";
import "./app.css";
import "./native-frame.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

const installation = observeInstallation();
if (import.meta.hot) import.meta.hot.dispose(installation.dispose);
const root = createRoot(rootEl);
async function bootstrap() {
  await setLanguage(preferredLocale(), false).catch(() => setLanguage("zh-CN", false));
  root.render(
    <p className="pg-loading" role="status">
      {t("正在恢复工作台…")}
    </p>,
  );
  const [startup, storage] = await Promise.all([loadWorkspace(), loadPluginStorage()]);
  root.render(
    <StrictMode>
      <App installation={installation} startup={startup} pluginStorage={storage} />
    </StrictMode>,
  );
}
void bootstrap();
