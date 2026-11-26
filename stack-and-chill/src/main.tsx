import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/app.css";
import { applyPrefs } from "./lib/store";
import { App } from "./App";
import { registerServiceWorker } from "./lib/pwa";

applyPrefs();
registerServiceWorker();
const el = document.getElementById("root");
if (!el) throw new Error("#root missing");
createRoot(el).render(<App />);
