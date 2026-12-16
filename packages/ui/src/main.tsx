import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { OnboardingCard } from "./components/OnboardingCard.js";
import { OverlayApp } from "./components/OverlayApp.js";
import { SettingsWidget } from "./components/SettingsWidget.js";
import "./styles/tokens.css";

function resolveView(): "overlay" | "settings" | "onboarding" {
  if (typeof window === "undefined") {
    return "overlay";
  }
  const view = new URLSearchParams(window.location.search).get("view");
  if (view === "settings" || view === "onboarding") {
    return view;
  }
  return "overlay";
}

function AppRouter() {
  const view = resolveView();
  if (view === "settings") {
    return <SettingsWidget />;
  }
  if (view === "onboarding") {
    return <OnboardingCard />;
  }
  return <OverlayApp />;
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <AppRouter />
    </StrictMode>,
  );
}
