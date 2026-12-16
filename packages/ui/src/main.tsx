import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { OverlayApp } from "./components/OverlayApp.js";
import "./styles/tokens.css";

function PlaceholderView({ title }: { title: string }) {
  return (
    <div className="ts-placeholder-shell">
      <div className="ts-placeholder-card">{title}</div>
    </div>
  );
}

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
    return <PlaceholderView title="Settings" />;
  }
  if (view === "onboarding") {
    return <PlaceholderView title="Tux Select Setup" />;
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
