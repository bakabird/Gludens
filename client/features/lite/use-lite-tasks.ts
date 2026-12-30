import { useEffect, useState } from "react";
import type { LiteTask, LiteTaskInput } from "@ludens/protocol/app-rpc";
import type { AvailableModelsCatalog } from "@ludens/protocol/types";
import { useLudensRpc } from "@/lib/ludens-rpc";

export function isActive(task: LiteTask) {
  return ["preparing", "running", "finishing"].includes(task.status);
}

export function taskParameters({ mode, app, url, model, effort, serviceTier, portrait, seconds, prompt }: LiteTask): LiteTaskInput {
  return { mode, app, url, model, effort, serviceTier, portrait, seconds, prompt };
}

export function formatTime(seconds: number) {
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  return [ ...(hours ? [two(hours)] : []), two(Math.floor(seconds / 60) % 60), two(seconds % 60) ].join(":");
}

export function normalizeUrl(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text) || /^[/?#]/.test(text)) return null;
  try {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(?:[:/?#]|$)/i.test(text);
    const url = new URL(/^[a-z][\w+.-]*:\/\//i.test(text) ? text : (local ? "http://" : "https://") + text);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      && url.href.length <= 2000 ? url.href : null;
  } catch { return null; }
}

export function useLiteTasks() {
  const { call, isReady, reconnectGeneration, reconnect, error: rpcError } = useLudensRpc();
  const [catalog, setCatalog] = useState<AvailableModelsCatalog | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [tasks, setTasks] = useState<LiteTask[]>([]);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!isReady) return;
    setCatalogError("");
    setRefreshing(true);
    const controller = new AbortController();
    const { signal } = controller;
    void call("models/list", undefined, { signal }).then(
      result => { if (!signal.aborted) setCatalog(result); },
      reason => { if (!signal.aborted) setCatalogError(reason.message); },
    ).finally(() => { if (!signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [isReady, call, reconnectGeneration, catalogRevision]);

  useEffect(() => {
    if (!isReady || pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let interval = 5000;
      try {
        const list = await call("lite/list", undefined, { signal });
        if (signal.aborted) return;
        setTasks(list);
        setSyncError("");
        if (list.some(isActive)) interval = 800;
      } catch (err) {
        if (!signal.aborted) setSyncError((err as Error).message);
      }
      if (!signal.aborted) timer = setTimeout(refresh, interval);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [isReady, call, reconnectGeneration, revision, pending]);

  async function submit(action: () => Promise<LiteTask>) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const task = await action();
      setTasks(prev => [task, ...prev.filter(t => t.id !== task.id)]);
      return task;
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRevision(n => n + 1);
      setPending(false);
    }
  }
  return {
    catalog, refreshing, refreshModels: () => setCatalogRevision(n => n + 1),
    tasks, pending, isReady, reconnect, error: error || syncError || rpcError || catalogError,
    start: (input: LiteTaskInput) => submit(() => call("lite/start", input)),
    stop: (id: string) => submit(() => call("lite/stop", { id })),
  };
}
