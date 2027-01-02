import { useMemo } from "react";
import { isLoopbackHost } from "./connection-target";
import type { Locale } from "./locale";
import { useConnectionTarget, useLudensRpc } from "./ludens-rpc";

export interface LanguageStore {
  read(): Promise<Locale | null>;
  write(locale: Locale): Promise<unknown>;
}

// Never send a display preference to a remote workspace host.
export function useLocalLanguage(): LanguageStore | undefined | null {
  const { target } = useConnectionTarget();
  const { call, serverInfo, isReady, reconnectGeneration } = useLudensRpc();
  const local = target.kind === "electron-local" ||
    (target.kind === "same-origin" && isLoopbackHost(window.location.hostname));
  const enabled = serverInfo?.capabilities.hostStorageConfig;
  // Local but disconnected clients queue explicit changes until reconnect.
  return useMemo(() => !local ? undefined : !isReady ? null : enabled ? {
    read: () => call("locale/get", undefined),
    write: (locale: Locale) => call("locale/set", { locale }),
  } : undefined, [local, isReady, enabled, call, reconnectGeneration]);
}
