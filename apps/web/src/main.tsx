import "@fontsource-variable/onest";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./ui/App";

createRoot(document.getElementById("root")!).render(<App />);

if (import.meta.env.PROD && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js");
