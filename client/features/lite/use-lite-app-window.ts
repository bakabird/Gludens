import { useEffect, useState } from "react";
import type { LiteAppWindow } from "@ludens/protocol/app-rpc";
import { useConnectionTarget } from "@/lib/ludens-rpc";

type Scope = "browser" | "app";

export function useLiteAppWindow(enabled: boolean, scope: Scope, initial?: LiteAppWindow) {
  const { target } = useConnectionTarget();
  const platform = window.ludens?.window?.platform;
  const dialog = window.ludens?.dialog;
  const supported = target.kind === "electron-local" && (platform === "darwin" || platform === "win32")
    && typeof dialog?.listAppWindows === "function";
  const [choices, setChoices] = useState<Partial<Record<Scope, LiteAppWindow>>>(
    () => initial ? { [initial.kind ? "browser" : "app"]: initial } : {},
  );
  const choice = choices[scope];
  const [windows, setWindows] = useState<LiteAppWindow[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [driverInstalled, setDriverInstalled] = useState<boolean>();
  const [installState, setInstallState] = useState<"idle" | "busy" | "failed">("idle");
  const canPair = enabled && scope === "browser" && supported && platform === "win32" && typeof dialog?.prepareEdgeTab === "function"
    && typeof dialog.edgeStatus === "function" && typeof dialog.forgetEdge === "function";
  const [edgeStatus, setEdgeStatus] = useState<"connected" | "offline" | "unpaired" | "error">();
  const [pairState, setPairState] = useState<"idle" | "busy" | "copied" | "failed" | "manual" | "confirm">("idle");

  async function installDriver() {
    if (!enabled || !supported || installState === "busy") return;
    setInstallState("busy");
    try {
      const result = await dialog.installCuaDriver();
      if (result === "installed") setDriverInstalled(true);
      setInstallState(result === "failed" ? "failed" : "idle");
    } catch {
      setInstallState("failed");
    }
  }

  async function openExtensions() {
    if (!canPair || pairState === "busy") return;
    setPairState("busy");
    try {
      setPairState(await dialog.openEdgeExtensions() ? "idle" : "manual");
    } catch {
      setPairState("manual");
    }
  }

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
      setChoices(prev => ({ ...prev, browser: undefined }));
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
      setChoices(prev => prev.browser?.kind === "edge-tab" ? { ...prev, browser: undefined } : prev);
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
    void dialog.hasCuaDriver().then(
      installed => { if (current) setDriverInstalled(installed); },
      () => { if (current) setDriverInstalled(false); },
    );
    const list = dialog.listAppWindows(scope).then(
      list => { if (current) setWindows(list); },
      reason => { if (current) setError(reason?.message || String(reason)); },
    );
    const status = canPair && dialog.edgeStatus().then(
      value => { if (current) setEdgeStatus(value); },
      () => { if (current) setEdgeStatus("error"); },
    );
    void Promise.all([list, status]).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [enabled, supported, canPair, dialog, scope, revision]);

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
  async function prepare() {
    if (!selected || preparing || !dialog) return;
    if (platform !== "win32" || selected.kind === "edge-tab") return selected;
    setPreparing(true);
    setError("");
    try {
      const ready = await dialog.prepareAppWindow(selected.id);
      if (!ready) return;
      setWindows(prev => prev.map(app => app.id === selected.id ? ready : app));
      setChoices(prev => ({ ...prev, [scope]: ready }));
      return ready;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPreparing(false);
    }
  }
  const needsDriver = driverInstalled === false && (scope === "app" || platform === "darwin" ||
    (!!selected && selected.kind !== "edge-tab"));
  return {
    platform, supported, windows, selected, choice, error, preparing, prepare, loading: enabled && supported && loading,
    scope, needsDriver, installDriver, installState, openExtensions, canPair, edgeStatus, pairState, prepareEdgeTab, forgetEdge,
    runnable: !!selected && (selected.kind === "edge-tab" || driverInstalled === true)
      && pairState !== "busy" && installState !== "busy",
    cancelForget: () => setPairState("idle"),
    choose: (id: string) => setChoices(prev => ({ ...prev, [scope]: windows.find(app => app.id === id) })),
    refresh: () => { setInstallState("idle"); setRevision(n => n + 1); },
  };
}
