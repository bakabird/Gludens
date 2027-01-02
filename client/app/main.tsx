import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { LudensRpcProvider } from "@/lib/ludens-rpc";
// Import RootLayout first so globals.css (@layer theme/base/components/utilities) precedes component CSS.
import RootLayout from "./layout";
const lite = new URLSearchParams(window.location.search).get("client") === "lite";
// Give each entry its own import so Vite preloads the matching stylesheet.
const Dashboard = lite ? lazy(() => import("@/features/lite/lite-client")) : lazy(() => import("./dashboard"));
if (lite) document.title = "Gludens Lite";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing #root mount element");
}

createRoot(rootElement).render(
  <StrictMode>
    <LudensRpcProvider>
      <RootLayout>
        <Suspense fallback={null}><Dashboard /></Suspense>
      </RootLayout>
    </LudensRpcProvider>
  </StrictMode>,
);
