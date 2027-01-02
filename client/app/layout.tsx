import type { ReactNode } from "react";
import "./globals.css";
import "./pixel-motion.css";
import "@/features/live/activity-feed.css";
import "@/features/live/device-viewport.css";
import "@/features/live/browser-size-picker.css";
import "@/features/live/observation-panel.css";
import "@/features/live/observation-media.css";
import "@/features/live/event-pool-panel.css";
import { LocaleProvider } from "@/lib/locale";
import { useLocalLanguage } from "@/lib/use-local-language";

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const language = useLocalLanguage();
  return <LocaleProvider language={language}>{children}</LocaleProvider>;
}
