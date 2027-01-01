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
  const [driverInstalled, setDriverInstalled] = useState<boolean>();
  const canPair = enabled && supported && platform === "win32" && typeof dialog?.prepareEdgeTab === "function"
    && typeof dialog.edgeStatus === "function" && typeof dialog.forgetEdge === "function";
  const [edgeStatus, setEdgeStatus] = useState<"connected" | "offline" | "unpaired" | "error">();
  const [pairState, setPairState] = useState<"idle" | "busy" | "copied" | "failed" | "confirm">("idle");

  async function prepareEdgeTab(openFolder: boolean) {
    if (!canPair || edgeStatus !== "unpaired" || loading || pairState === "busy") return;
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

  async function forgetEdge() {
    if (!canPair || loading || pairState === "busy") return;
    if (pairState !== "confirm") {
      setPairState("confirm");
      return;
    }
    setPairState("busy");
    try {
      await dialog.forgetEdge();
      setChoice(current => current?.kind === "edge-tab" ? undefined : current);
      setRevision(n => n + 1);
    } catch {
      setPairState("failed");
    }
  }

  useEffect(() => {
    setWindows([]);
    setError("");
    setPairState("idle");
    setEdgeStatus(undefined);
    if (!enabled || !supported) return;
    let current = true;
    setLoading(true);
    if (platform === "win32") {
      void dialog.hasCuaDriver().then(
        installed => { if (current) setDriverInstalled(installed); },
        () => { if (current) setDriverInstalled(false); },
      );
    }
    const list = dialog.listAppWindows().then(
      list => { if (current) setWindows(list); },
      reason => { if (current) setError(reason?.message || String(reason)); },
    );
    const status = canPair && dialog.edgeStatus().then(
      value => { if (current) setEdgeStatus(value); },
      () => { if (current) setEdgeStatus("error"); },
    );
    void Promise.all([list, status]).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [enabled, supported, canPair, dialog, platform, revision]);

  // Check connection state while the picker is open. List titles again only
  // when the state changes or the user explicitly refreshes.
  useEffect(() => {
    if (!canPair || loading || !edgeStatus || edgeStatus === "error" || pairState === "busy" || pairState === "confirm") return;
    let current = true;
    const timer = window.setInterval(async () => {
      const state = await dialog.edgeStatus().catch(() => undefined);
      if (current && state && state !== edgeStatus) setRevision(n => n + 1);
    }, 2500);
    return () => { current = false; window.clearInterval(timer); };
  }, [canPair, dialog, loading, pairState, edgeStatus]);

  // Never substitute a different process just because its window title matches.
  const selected = enabled && supported && !loading ? windows.find(app => app.id === choice?.id) : undefined;
  return {
    platform, supported, windows, selected, choice, error, loading: enabled && supported && loading,
    driverInstalled, canPair, edgeStatus, pairState, prepareEdgeTab, forgetEdge,
    cancelForget: () => setPairState("idle"),
    choose: (id: string) => setChoice(windows.find(app => app.id === id)),
    refresh: () => setRevision(n => n + 1),
  };
}
