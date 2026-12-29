import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import PhoneGate, { detectPhone } from "./components/PhoneGate";
// Fonts are served from this app. Loading them from Google told Google every time someone opened their private chats.
import "@fontsource/inter/300.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/inter/800.css";
import "@fontsource/outfit/400.css";
import "@fontsource/outfit/500.css";
import "@fontsource/outfit/600.css";
import "@fontsource/outfit/700.css";
import "@fontsource/outfit/800.css";
import "@fontsource/fraunces/400.css";
import "@fontsource/fraunces/500.css";
import "@fontsource/fraunces/600.css";
import "@fontsource/fraunces/700.css";
import "@fontsource/cormorant-garamond/600.css";
import "@fontsource/cormorant-garamond/700.css";
import "./styles.css";
import "./aura.css";
import "./verdant.css";
import "./themes.css";
import "./expressions.css";
import "./home.css";
import "./features.css";
import "./brand.css";
import "./signconnect.css";
import "./accessibility.css";
import { applyCachedAccessibility } from "./preferences";
import { applyAppearance, cachedAppearance } from "./theme";

applyCachedAccessibility();
applyAppearance(cachedAppearance());

// Phones only get the installed app (it blocks screenshots and screen recording; phone browsers cannot).
const phone = detectPhone();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {phone ? <PhoneGate kind={phone} /> : <App />}
    </ErrorBoundary>
  </StrictMode>,
);
