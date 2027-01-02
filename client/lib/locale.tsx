"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { LanguageStore } from "./use-local-language";
import en from "@/messages/en.json";
import zh from "@/messages/zh.json";

export type Locale = "en" | "zh";
const dictionaries = { en, zh } as const;
type Dictionary = typeof en;
const STORAGE_KEY = "ludens-locale";

function browserLocale(): Locale {
  if (typeof navigator === "undefined") return "en";
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function lookup(dict: Dictionary, key: string): string | undefined {
  let node: unknown = dict;
  for (const part of key.split(".")) {
    if (node && typeof node === "object" && part in node) node = (node as Record<string, unknown>)[part];
    else return undefined;
  }
  return typeof node === "string" ? node : undefined;
}

const LocaleContext = createContext<{ locale: Locale; ready: boolean; setLocale: (locale: Locale) => void; t: (key: string) => string }>({
  locale: "en",
  ready: false,
  setLocale: () => {},
  t: key => key,
});

export function LocaleProvider({ children, language }: { children: React.ReactNode; language?: LanguageStore | null }) {
  const [locale, setLocaleState] = useState<Locale>("en");
  const pending = useRef<Locale | undefined>(undefined);
  const revision = useRef(0);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Match the server on the first client render, then restore local preferences.
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      setLocaleState(stored === "zh" || stored === "en" ? stored : browserLocale());
    } catch { setLocaleState(browserLocale()); }
    setReady(true);
  }, []);
  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);
  const apply = useCallback((next: Locale) => {
    setLocaleState(next);
    try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* private mode */ }
  }, []);
  const sync = useCallback(async () => {
    if (!language) return;
    const current = ++revision.current;
    const next = pending.current;
    try {
      if (next) {
        await language.write(next);
        if (current === revision.current) pending.current = undefined;
      } else {
        const saved = await language.read();
        if (current === revision.current && (saved === "en" || saved === "zh")) apply(saved);
      }
    } catch {
      // Keep the browser preference and retry on focus or reconnect.
    }
  }, [language, apply]);
  useEffect(() => {
    if (language === undefined) pending.current = undefined;
    void sync();
    window.addEventListener("focus", sync);
    return () => { revision.current++; window.removeEventListener("focus", sync); };
  }, [sync, language]);
  const setLocale = useCallback((next: Locale) => {
    apply(next);
    if (language !== undefined) {
      pending.current = next;
      void sync();
    }
  }, [apply, language, sync]);
  const t = useCallback((key: string) => lookup(dictionaries[locale], key) ?? lookup(en, key) ?? key, [locale]);
  const value = useMemo(() => ({ locale, ready, setLocale, t }), [locale, ready, setLocale, t]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale() { return useContext(LocaleContext); }
export function useTranslations(namespace: string) {
  const { t } = useLocale();
  return useCallback((key: string) => t(`${namespace}.${key}`), [t, namespace]);
}
