import { useEffect, useState } from "react";
import type { LiteAppWindow } from "@ludens/protocol/app-rpc";
import { useConnectionTarget } from "@/lib/ludens-rpc";

export function useLiteAppWindow(enabled: boolean, initial?: LiteAppWindow) {
  const { target } = useConnectionTarget();
  const platform = window.ludens?.window?.platform;
  const dialog = window.ludens?.dialog;
  const supported = target.kind === "electron-local" && (platform === "darwin" || platform === "win32")
    && typeof dialog?.listAppWindows === "function";
  const [choice, setChoice] = useState(initial);
  const [windows, setWindows] = useState<LiteAppWindow[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const canPair = enabled && supported && platform === "win32" && typeof dialog?.prepareEdgeTab === "function";
  const [pairState, setPairState] = useState<"idle" | "busy" | "copied" | "failed">("idle");

  async function prepareEdgeTab(openFolder: boolean) {
    if (!canPair || pairState === "busy") return;
    setPairState("busy");
    try {
      const code = await dialog.prepareEdgeTab(openFolder);
      if (openFolder) {
        setPairState("idle");
        return;
      }
      // Keep the credential out of the DOM, task parameters and error messages.
      await window.navigator.clipboard.writeText(code);
      setChoice(undefined);
      setPairState("copied");
    } catch {
      setPairState("failed");
    }
  }

  useEffect(() => {
    setWindows([]);
    setError("");
    setPairState("idle");
    if (!enabled || !supported) return;
    let current = true;
    setLoading(true);
    void dialog.listAppWindows().then(
      list => { if (current) setWindows(list); },
      reason => { if (current) setError(reason?.message || String(reason)); },
    ).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [enabled, supported, dialog, revision]);

  // Never substitute a different process just because its window title matches.
  const selected = enabled && supported && !loading ? windows.find(app => app.id === choice?.id) : undefined;
  return {
    platform, supported, windows, selected, choice, error, loading: enabled && supported && loading,
    canPair, pairState, prepareEdgeTab,
    choose: (id: string) => setChoice(windows.find(app => app.id === id)),
    refresh: () => setRevision(n => n + 1),
  };
}
