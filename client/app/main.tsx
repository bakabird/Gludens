import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { LudensRpcProvider } from "@/lib/ludens-rpc";
// Import RootLayout first so globals.css (@layer theme/base/components/utilities) precedes component CSS.
import RootLayout from "./layout";
const lite = new URLSearchParams(window.location.search).get("client") === "lite";
const Dashboard = lazy(() => lite ? import("@/features/lite/lite-client") : import("./dashboard"));
if (lite) document.title = "Gludens Lite";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing #root mount element");
}

createRoot(rootElement).render(
  <StrictMode>
    <RootLayout>
      <LudensRpcProvider>
        <Suspense fallback={null}><Dashboard /></Suspense>
      </LudensRpcProvider>
    </RootLayout>
  </StrictMode>,
);
