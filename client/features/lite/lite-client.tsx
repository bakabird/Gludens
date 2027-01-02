import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight, Check, ChevronDown, CirclePlay, Clock3, Copy, Cpu, Download, Globe2,
  History, LoaderCircle, Maximize, Minus, Monitor, Play, Plus, Search,
  RefreshCw, SlidersHorizontal, Smartphone, Square, Video, X, AppWindow, PanelsTopLeft, Puzzle, FolderOpen,
} from "lucide-react";
import { compactRecordingId, LITE_PROMPT_LIMIT, type LiteTask, type LiteTaskInput } from "@ludens/protocol/app-rpc";
import type { AvailableModelItem } from "@ludens/protocol/types";
import { BROWSER_VIEWPORT_SIZES } from "@ludens/protocol/viewport";
import { useLocale, useTranslations } from "@/lib/locale";
import { useMediaUrl } from "@/lib/ludens-rpc";
import { useDeviceViewport } from "@/features/live/use-device-viewport";
import { formatTime, isActive, normalizeUrl, taskParameters, useLiteTasks } from "./use-lite-tasks";
import { useLiteModel } from "./use-lite-model";
import { useLiteAppWindow } from "./use-lite-app-window";
import { downloadLocalRecording, recordingDownloadHref } from "./recording-download";
import { Sunset } from "./sunset";
import "./lite.css";

function ModelPicker({ models, value, onChange, disabled }: {
  models?: AvailableModelItem[]; value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  const t = useTranslations("lite");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const picker = useRef<HTMLDivElement>(null);
  const selected = models?.find(m => m.fullId === value);
  const results = models?.filter(m => (m.name + " " + m.fullId).toLowerCase().includes(search.trim().toLowerCase()));
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  function choose(id: string) {
    onChange(id);
    setOpen(false);
    picker.current?.querySelector("button")?.focus();
  }
  return <div ref={picker} className="lt-picker" onKeyDown={e => {
    if (e.key === "Escape") { setOpen(false); picker.current?.querySelector("button")?.focus(); }
  }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button id="lt-model" type="button" className="lt-field" disabled={disabled || !models?.length}
      aria-expanded={open} aria-haspopup="dialog" onClick={() => { setOpen(!open); setSearch(""); }}>
      <Cpu size={17}/><span>{selected?.name || value || t(models ? "none" : "waiting")}</span>
      {selected && <small>{selected.provider}</small>}<ChevronDown size={16}/>
    </button>
    {open && <div role="dialog" aria-label={t("model")} className="lt-menu">
      <div className="lt-field"><Search size={16}/><input autoFocus aria-label={t("search")} placeholder={t("search")}
        value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); if (results?.[0]) choose(results[0].fullId); }
        }}/></div>
      <div>{results?.length ? results.map(m => <button key={m.fullId} type="button"
        aria-pressed={m.fullId === value} onClick={() => choose(m.fullId)}>
        <span>{m.name}<small>{m.provider} / {m.id}</small></span>{m.fullId === value && <Check size={16}/>}
      </button>) : <p>{t("noMatch")}</p>}</div>
    </div>}
  </div>;
}

function Live({ project, app }: { project: string; app: boolean }) {
  const t = useTranslations("lite");
  const viewport = useDeviceViewport({ project, workspace: null, hostOnline: true, isAuto: true });
  return <div className="lt-live" ref={viewport.slotRef}>
    <canvas ref={viewport.canvasRef} aria-label={t("preview")}/>
    {!viewport.hasFrame && <span>{viewport.error || t(app ? "connectingWindow" : "live")}</span>}
  </div>;
}

function DownloadLink({ task, compact = false, short = false }: { task: LiteTask; compact?: boolean; short?: boolean }) {
  const t = useTranslations("lite");
  const id = compact ? compactRecordingId(task.id) : task.id;
  const url = useMediaUrl({kind: "lite", id});
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const filename = `ludens-${id}.mp4`;
  const href = url && recordingDownloadHref(url, id, location.protocol);
  const label = t(!task.compactRecorded ? "download" : compact ? "downloadCompact" : "downloadFull");
  const text = short && task.compactRecorded ? t(compact ? "compact" : "full") : label;
  if (href) return <a className="lt-download" href={href} download={filename} aria-label={label} title={label}>
    <Download size={15}/>{text}</a>;
  return <button type="button" className="lt-download" disabled={!url || state === "saving"}
    title={label} aria-label={state === "idle" ? label : undefined}
    aria-live="polite" onClick={async () => {
      if (!url) return;
      setState("saving");
      try {
        await downloadLocalRecording(url, filename);
        setState("idle");
      } catch {
        setState("failed");
      }
    }}>
    {state === "saving" ? <LoaderCircle className="lt-spin" size={15}/> : <Download size={15}/>}
    {state === "idle" ? text : t(state === "failed" ? "downloadRetry" : "downloading")}
  </button>;
}

function displayStatus(task: LiteTask) {
  if (task.status === "running" && task.pausedAt != null) return "paused";
  return task.status;
}

function activeSeconds(task: LiteTask, now: number) {
  const end = task.endedAt ?? task.pausedAt ?? now;
  return Math.max(0, end - (task.startedAt ?? end) - (task.pausedMs ?? 0)) / 1000;
}

function Preview({ task, portrait, app, playback }: { task?: LiteTask; portrait: boolean; app: boolean; playback: number }) {
  const t = useTranslations("lite");
  const stage = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now);
  const size = app ? (task?.width && task.height ? { width: task.width, height: task.height } : null)
    : portrait ? BROWSER_VIEWPORT_SIZES.phone : BROWSER_VIEWPORT_SIZES.desktop;
  const [showCompact, setShowCompact] = useState(false);
  const compact = !!task?.compactRecorded && (!task.recorded || showCompact);
  const mediaId = compact ? compactRecordingId(task.id) : task?.recorded ? task.id : undefined;
  const url = useMediaUrl(mediaId ? {kind: "lite", id: mediaId} : null);
  const running = task?.status === "running";
  const status = task ? displayStatus(task) : "idle";
  const elapsed = task ? Math.floor(activeSeconds(task, now)) : 0;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running]);
  return <section className="lt-preview" data-task={!!task} data-portrait={!!size && size.height > size.width}>
    <header>
      {task?.recorded && task.compactRecorded ? <div className="lt-cuts" role="group" aria-label={t("output")}>
        <button type="button" aria-pressed={!compact} onClick={() => setShowCompact(false)}>{t("full")}</button>
        <button type="button" aria-pressed={compact} title={t("compactHint")}
          onClick={() => setShowCompact(true)}>{t("compact")}</button>
      </div> : <><Monitor size={16}/>{t(compact ? "compact" : task?.recorded ? "output" : "preview")}</>}
      <code>{size ? `${size.width} × ${size.height}` : t("windowSize")}</code>
      {running && <button type="button" aria-label={t("expand")} onClick={() => void stage.current?.requestFullscreen()}><Maximize size={15}/></button>}
    </header>
    <div ref={stage} className="lt-stage">
      {url ? <video key={playback} src={url} controls playsInline autoPlay={playback > 0} preload="metadata"/> :
        status === "paused" ? <div className="lt-cover" role="status">{t("restoreWindow")}</div> :
        running && task.project ? <Live project={task.project} app={app}/> :
        <>
          <Sunset/>
          {task && <div className="lt-cover">{isActive(task) && <LoaderCircle className="lt-spin" size={20}/>}
            {isActive(task) ? t(task.status) : t("noVideo")}</div>}
        </>}
    </div>
    <footer>
      <span className="lt-status" data-state={status}><i/>{t(task?.recorded && task.status === "finishing"
        ? "exportingCompact" : status)}</span>
      {task?.recorded && !compact && (task.compactError && !task.compactRecorded ?
        <span role="alert" title={task.compactError}>{t("compactError")}</span> :
        task.hasSound !== undefined && <span>{t(task.hasSound ? "sound" : "silent")}</span>)}
      {task && mediaId ? <DownloadLink key={mediaId} task={task} compact={compact}/> :
        running ? <code>{t("remaining")} {formatTime(Math.max(0, task.seconds - elapsed))}</code> :
        !task && <span><Video size={15}/>{t("hint")}</span>}
    </footer>
  </section>;
}

const durations = [60, 300, 600];
type Api = ReturnType<typeof useLiteTasks>;

function WindowField({ picker, editing, refresh, locked }: {
  picker: ReturnType<typeof useLiteAppWindow>; editing: boolean; refresh: () => void; locked: boolean;
}) {
  const t = useTranslations("lite");
  const { supported, windows, selected, choice, error, loading, platform, pairState, edgeStatus } = picker;
  const stale = editing && supported && !loading && !error && choice && !selected;
  const kind = selected?.kind ?? (!editing ? choice?.kind : undefined);
  const browser = picker.scope === "browser";
  const hint = !supported ? "desktopRequired" : kind === "edge-tab" ? "edgeTabHint" :
    kind === "edge-window" ? "edgeWindowHint" : browser && !kind && platform === "win32" ? "edgePickHint" :
      platform === "win32" ? "winWindowHint" : "macWindowHint";
  const pairing = pairState === "busy";
  const installing = picker.installState === "busy";
  return <div className="lt-app-window">
    <div className="lt-model-heading">
      <label htmlFor="lt-window">{t(browser ? "browserTarget" : "window")}</label>
      {supported && !locked && <button type="button" disabled={loading || pairing || installing} onClick={refresh}>
        <RefreshCw size={13} className={loading ? "lt-spin" : undefined}/>
        {t(editing ? "refreshWindows" : "chooseWindow")}
      </button>}
    </div>
    <div className="lt-field">
      {browser ? <PanelsTopLeft size={17}/> : <AppWindow size={17}/>}
      <select id="lt-window" value={selected?.id ?? ""} title={selected?.name ?? choice?.name}
        disabled={locked || !editing || !supported || loading || pairing || !windows.length}
        onChange={e => picker.choose(e.target.value)} aria-describedby="lt-window-hint">
        <option value="" disabled>{loading ? t("loadingWindows") : !selected && choice ? choice.name : t("chooseWindow")}</option>
        {windows.map(app => <option key={app.id} value={app.id}>
          {app.kind === "edge-tab" ? t("edgeTab") + " · " : browser ? "CUA · " : ""}{app.name}
        </option>)}
      </select>
    </div>
    <p id="lt-window-hint">{t(hint)}</p>
    {editing && supported && !locked && picker.needsDriver && <div className="lt-driver">
      <div>
        <strong>CUA Driver</strong>
        <p>{t("cuaRequired")}</p>
      </div>
      <button type="button" disabled={installing || loading} onClick={() => void picker.installDriver()}>
        {installing ? <LoaderCircle size={14} className="lt-spin"/> : <Download size={14}/>}
        {t(installing ? "installing" : "installNow")}
      </button>
      {picker.installState === "failed" && <p role="alert">{t("installFailed")}</p>}
    </div>}
    {picker.canPair && !locked && !loading && edgeStatus === "unpaired" && <details className="lt-edge lt-guide">
      <summary><Puzzle size={15}/>{t("pairEdge")}<ChevronDown size={15}/></summary>
      <ol>
        <li>{t("edgeInstall")}
          <button type="button" disabled={pairing} onClick={() => void picker.openExtensions()}>
            <ArrowUpRight size={14}/>{t("edgeManage")}</button>
          {pairState === "manual" && <p role="alert">{t("edgeManual")}</p>}
        </li>
        <li>{t("edgeLoad")} <button type="button" disabled={pairing}
          onClick={() => void picker.prepareEdgeTab(true)}><FolderOpen size={14}/>{t("edgeFolder")}</button></li>
        <li>{t("edgeConnect")} <button type="button" disabled={pairing}
          onClick={() => void picker.prepareEdgeTab(false)}><Copy size={12}/>{t("edgeCopy")}</button>
          {pairState === "copied" && <p role="status">{t("edgeCopied")}</p>}
        </li>
      </ol>
      <p>{t("edgeSelect")}</p>
      {pairState === "failed" && <p role="alert">{t("edgeError")}</p>}
    </details>}
    {picker.canPair && !locked && !loading && edgeStatus === "error" && <p role="alert">{t("edgeStatusError")}</p>}
    {picker.canPair && !locked && !loading && (edgeStatus === "connected" || edgeStatus === "offline") &&
      <div className="lt-edge">
        <div className="lt-edge-state">
          <span role="status" data-state={edgeStatus}>
            {t(edgeStatus === "connected" ? "edgeConnected" : "edgeOffline")}
          </span>
          {pairState === "confirm" && <button type="button" onClick={picker.cancelForget}>{t("edgeCancel")}</button>}
          <button type="button" disabled={pairing} onClick={() => void picker.forgetEdge()}>
            {t(pairState === "confirm" ? "edgeConfirm" : "edgeForget")}
          </button>
        </div>
        {pairState === "failed" ? <p role="alert">{t("edgeForgetError")}</p> :
          pairState === "confirm" ? <p>{t("edgeForgetHint")}</p> :
            edgeStatus === "offline" ? <p>{t("edgeReconnect")}</p> :
              !windows.some(app => app.kind === "edge-tab") && <p>{t("edgeNoTabs")}</p>}
      </div>}
    {editing && supported && !loading && (error || stale || (!windows.length && edgeStatus !== "connected")) &&
      <p role="alert">{error || t(stale ? "staleWindow" : browser ? "noBrowserWindows" : "noWindows")}</p>}
  </div>;
}

function ModelField({ api, selection, locked, active }: {
  api: Api; selection: ReturnType<typeof useLiteModel>; locked: boolean; active: boolean;
}) {
  const t = useTranslations("lite");
  const mt = useTranslations("modelPicker");
  const [open, setOpen] = useState(false);
  const { models, selected, efforts, tiers, settings } = selection;
  const { model, effort, serviceTier } = settings;
  const tierText = (tier: string) => mt(tier === "priority" ? "serviceTierFast" : "serviceTierUltra");
  const summary = [effort && t("efforts." + effort), serviceTier && tierText(serviceTier)].filter(Boolean).join(" · ");
  return <div>
    <div className="lt-model-heading">
      <label htmlFor="lt-model">{t("model")}</label>
      <button type="button" aria-expanded={open} aria-controls="lt-settings" onClick={() => setOpen(!open)}>
        <SlidersHorizontal size={14}/>{t("modelSettings")}
      </button>
    </div>
    <ModelPicker models={models} value={model} disabled={locked} onChange={selection.choose}/>
    {!active && models && !selected && <p role="alert">{model ? t("unavailableModel") : t("authHelp")}</p>}
    {!active && selection.unsupported && <p role="alert">{t("unsupportedOptions")}</p>}
    {!open && summary && <p className="lt-model-summary">{summary}</p>}
    {open && <div className="lt-settings" id="lt-settings">
      <div className="lt-model-line">
        <span>{selected ? [selected.provider, t("authReady")].filter(Boolean).join(" · ")
          : models ? t("noAuth") : t("waiting")}</span>
        <button type="button" disabled={!api.isReady || api.refreshing} onClick={api.refreshModels} title={mt("refresh")}>
          <RefreshCw size={13} className={api.refreshing ? "lt-spin" : undefined}/>{t("refreshModels")}
        </button>
      </div>
      {selected && <>
        <div className="lt-model-options">
          <label>{mt("effortTitle")}
            <select id="lt-effort" disabled={locked || !efforts.length} value={effort ?? ""}
              onChange={e => selection.setEffort(e.target.value)}>
              <option value="">{t("modelDefault")}</option>
              {efforts.map(level => <option key={level} value={level}>{t("efforts." + level)}</option>)}
            </select>
          </label>
          <label>{t("serviceTier")}
            <select id="lt-tier" disabled={locked || !tiers.length} value={serviceTier ?? ""}
              onChange={e => selection.setTier(e.target.value)}>
              <option value="">{t("modelDefault")}</option>
              {tiers.map(tier => <option key={tier} value={tier}>{tierText(tier)}</option>)}
            </select>
          </label>
        </div>
        {serviceTier && <p>{mt("serviceTierCostHint")}</p>}
      </>}
      <div className="lt-model-line">
        <button type="button" disabled={locked || !selected || selection.isDefault} onClick={selection.save}>
          {selection.isDefault && <Check size={14}/>}{t(selection.isDefault ? "defaultSaved" : "saveDefault")}
        </button>
        {selection.hasDefault && <button type="button" disabled={locked} onClick={selection.clear}>{t("clearDefault")}</button>}
      </div>
      {selection.saveFailed && <p role="alert">{t("saveFailed")}</p>}
    </div>}
  </div>;
}

function Composer({ api, task, initial = task, select, reset, playback }: {
  initial?: LiteTaskInput;
  api: Api; task?: LiteTask; select: (id: string) => void; reset: () => void; playback: number;
}) {
  const t = useTranslations("lite");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [mode, setMode] = useState<"url" | "browser" | "app">(
    initial?.mode !== "app" ? "url" : initial.app?.kind ? "browser" : "app",
  );
  const appMode = mode !== "url";
  // Opening a recording alone must not enumerate windows or trigger OS prompts.
  const [editingWindow, setEditingWindow] = useState(!task);
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const selection = useLiteModel(api.catalog, initial);
  const [portrait, setPortrait] = useState(initial?.portrait ?? true);
  const [custom, setCustom] = useState(!!initial && !durations.includes(initial.seconds));
  const [preset, setPreset] = useState(initial?.seconds ?? 300);
  const [unit, setUnit] = useState(initial && initial.seconds % 60 === 0 ? 60 : 1);
  const [amount, setAmount] = useState(String(initial ? initial.seconds / unit : 30));
  const [invalid, setInvalid] = useState(false);
  const active = task && isActive(task);
  const picker = useLiteAppWindow(appMode && editingWindow && !active && api.isReady,
    mode === "browser" ? "browser" : "app", initial?.app);
  const seconds = custom ? Number(amount) * unit : preset;
  const submitting = api.pending || !api.isReady;
  const locked = submitting || picker.preparing || !!active;
  async function run(e: FormEvent) {
    e.preventDefault();
    if (locked || !selection.selected) return;
    const common = { ...selection.settings, seconds, prompt: prompt.trim() || undefined };
    let next: LiteTask | undefined;
    if (appMode) {
      if (!picker.selected || !picker.runnable) return;
      const app = await picker.prepare();
      if (!app) return;
      next = await api.start({ ...common, mode: "app", app, url: "", portrait: false });
    } else {
      const address = normalizeUrl(url);
      if (!address) { setInvalid(true); document.getElementById("lt-url")?.focus(); return; }
      next = await api.start({ ...common, url: address, portrait });
    }
    if (next) select(next.id);
  }
  return <div className="lt-grid">
    <form onSubmit={run}>
      <div className="lt-form-title">
        <h1>{t(task ? "detail" : "new")}</h1>
        {task && <button type="button" className="lt-new" onClick={reset}><Plus size={15}/>{t("new")}</button>}
      </div>
      <fieldset className="lt-mode" disabled={locked || picker.installState === "busy"}>
        <legend>{t("mode")}</legend>
        <div className="lt-choices">
          <button type="button" aria-pressed={mode === "url"} onClick={() => setMode("url")}>
            <Globe2 size={16}/>{t("browser")}
          </button>
          <button type="button" aria-pressed={mode === "browser"} onClick={() => { setMode("browser"); setEditingWindow(true); }}>
            <PanelsTopLeft size={16}/>{t("browserWindow")}
          </button>
          <button type="button" aria-pressed={mode === "app"} onClick={() => { setMode("app"); setEditingWindow(true); }}>
            <AppWindow size={16}/>{t("application")}
          </button>
        </div>
      </fieldset>
      {appMode ? <WindowField picker={picker} editing={editingWindow} locked={locked}
        refresh={() => { setEditingWindow(true); picker.refresh(); }}/> : <div>
        <label htmlFor="lt-url">{t("url")}</label>
        <div className="lt-field">
          <Globe2 size={17}/><input id="lt-url" placeholder="https://example.com" inputMode="url" autoComplete="off"
            spellCheck={false} value={url} disabled={locked} maxLength={2000} aria-invalid={invalid}
            onChange={e => { setUrl(e.target.value); setInvalid(false); }}/>
        </div>
        {invalid && <p role="alert">{t("badUrl")}</p>}
      </div>}
      <ModelField api={api} selection={selection} locked={locked} active={!!active}/>
      {!appMode && <fieldset className="lt-size" disabled={locked}><legend>{t("screen")}</legend>
        <div className="lt-choices">
          <button type="button" aria-pressed={portrait} onClick={() => setPortrait(true)}><Smartphone size={16}/>{t("phone")}</button>
          <button type="button" aria-pressed={!portrait} onClick={() => setPortrait(false)}><Monitor size={16}/>{t("desktop")}</button>
        </div>
      </fieldset>}
      <fieldset disabled={locked}><legend>{t("duration")}</legend>
        <div className="lt-choices">
          {durations.map(d => <button key={d} type="button" aria-pressed={!custom && preset === d}
            onClick={() => { setCustom(false); setPreset(d); }}>{d/60} {t("minute")}</button>)}
          <button type="button" aria-pressed={custom} onClick={() => setCustom(true)}>{t("custom")}</button>
        </div>
        {custom && <div className="lt-field lt-custom">
          <Clock3 size={16}/><input type="number" min="1" max={86400/unit} step="1" required
            aria-label={t("duration")} title={t("timeLimit")} value={amount} onChange={e => setAmount(e.target.value)}/>
          <select aria-label={t("custom")} value={unit} onChange={e => setUnit(Number(e.target.value))}>
            <option value={1}>{t("second")}</option><option value={60}>{t("minute")}</option>
          </select>
        </div>}
      </fieldset>
      <div className="lt-prompt">
        <label htmlFor="lt-prompt">{t("prompt")} <span>{t("optional")}</span>
          {prompt.length > 0 && <code aria-hidden="true">{prompt.length} / {LITE_PROMPT_LIMIT}</code>}
        </label>
        <textarea id="lt-prompt" rows={3} maxLength={LITE_PROMPT_LIMIT} readOnly={locked}
          value={prompt} placeholder={t("promptExample")} aria-describedby="lt-prompt-default"
          onChange={e => setPrompt(e.target.value)}/>
        <p id="lt-prompt-default">{t("promptDefault")}</p>
      </div>
      {task?.error && <p role="alert">{task.error}</p>}
      {active ? <button className="lt-run lt-stop" key="stop" type="button" disabled={submitting || task.status === "finishing"}
        onClick={() => void api.stop(task.id)}><Square size={13} fill="currentColor"/>{t(task.status === "preparing" ? "cancel" : task.status === "finishing" ? "finishing" : "stop")}</button>
        : <button className="lt-run" key="start" type="submit" disabled={locked || !selection.selected || (appMode && !picker.runnable)}>
          <Play size={16} fill="currentColor"/>{t(task ? "rerun" : "start")}</button>}
    </form>
    <Preview task={task} portrait={task?.portrait ?? portrait} app={task ? task.mode === "app" : appMode} playback={playback}/>
  </div>;
}

export default function LiteClient() {
  const api = useLiteTasks();
  const t = useTranslations("lite");
  const { locale, setLocale } = useLocale();
  const [id, setId] = useState(() => new URLSearchParams(location.search).get("task"));
  const [draft, setDraft] = useState<{ key: number; input?: LiteTaskInput }>({ key: 0 });
  const [playback, setPlayback] = useState(0);
  const task = api.tasks.find(t => t.id === id);
  const bridge = window.ludens?.window;
  function select(id: string, play = false) {
    setId(id);
    setPlayback(n => play ? n + 1 : 0);
    const link = new URL(location.href);
    if (id) link.searchParams.set("task", id);
    else link.searchParams.delete("task");
    history.replaceState(null, "", link);
    window.scrollTo({top:0});
  }
  function newTask(source?: LiteTask) {
    setDraft(prev => ({ key: prev.key + 1, input: source && taskParameters(source) }));
    select("");
    requestAnimationFrame(() => document.getElementById(source?.mode === "app" ? "lt-window" : "lt-url")?.focus({ preventScroll: true }));
  }
  const date = new Intl.DateTimeFormat(locale, {month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
  return <div className="lt-root">
    <header className="lt-bar" data-caption={bridge?.initialState.captionStyle} onDoubleClick={e => {
      if (e.target === e.currentTarget) void bridge?.handleTitlebarDoubleClick();
    }}>
      <div className="lt-bar-inner">
        <div className="lt-brand">
          <picture>
            <source media="(max-width: 420px)" srcSet="./brand/ludens-mark-dark.svg" />
            <img src="./brand/gludens-wordmark-dark.svg" alt="Gludens" width={138} height={24} />
          </picture>
          <b>LITE</b>
        </div>
        {api.isReady ? <span className="lt-status" data-state="completed"><i/>{t("connected")}</span> :
          <button onClick={api.reconnect}>{t("offline")}</button>}
        <button className="lt-language" type="button" onClick={() => setLocale(locale === "zh" ? "en" : "zh")}
          aria-label={locale === "zh" ? "Switch to English" : "切换到中文"}>
          <Globe2 size={14}/>{locale === "zh" ? "English" : "中文"}
        </button>
        <a href="?view=live">{t("classic")}<ArrowUpRight size={15}/></a>
        {bridge?.initialState.captionStyle === "custom" && <div className="lt-chrome">
          <button aria-label={t("minimize")} onClick={() => void bridge.minimize()}><Minus size={15}/></button>
          <button aria-label={t("maximize")} onClick={() => void bridge.toggleMaximize()}><Square size={13}/></button>
          <button aria-label={t("close")} onClick={() => void bridge.close()}><X size={15}/></button>
        </div>}
      </div>
    </header>
    <main>
      {api.error && <p role="alert">{api.error}</p>}
      <Composer key={task?.id ?? draft.key} api={api} task={task} initial={id ? undefined : draft.input}
        select={select} reset={() => newTask()} playback={playback}/>
      <section className="lt-history">
        <header><History size={18}/><h2>{t("history")}</h2><small>{api.tasks.length}</small>
          {!task && <button className="lt-new" onClick={() => newTask()}><Plus size={15}/>{t("new")}</button>}
        </header>
        {!api.tasks.length && <p>{t("empty")}</p>}
        {api.tasks.map(row => <div key={row.id} className="lt-row" data-selected={task?.id === row.id}>
          <button onClick={() => select(row.id, row.recorded || row.compactRecorded)} title={row.mode === "app" ? row.app?.name : row.url}>
            {row.app?.kind ? <PanelsTopLeft size={17}/> : row.mode === "app" ? <AppWindow size={17}/> : row.portrait ? <Smartphone size={17}/> : <Monitor size={17}/>}
            <span>{row.mode === "app" ? row.app?.name || t("application") : new URL(row.url).host}</span>
            <small>{row.model.slice(row.model.indexOf("/")+1)}</small>
            <code>{formatTime(row.endedAt && row.startedAt ? Math.round(activeSeconds(row, row.endedAt)) : row.seconds)}</code>
            <time>{date.format(row.createdAt)}</time>
            <span className="lt-status" data-state={displayStatus(row)}><i/>{t(displayStatus(row))}</span>
            <span className="lt-detail">{row.recorded || row.compactRecorded ? <><CirclePlay size={15}/>{t("play")}</> : t("view")}</span>
          </button>
          <div className="lt-actions">
            <button type="button" className="lt-refill" disabled={api.pending} onClick={() => newTask(row)}>
              <Copy size={15}/>{t("refill")}
            </button>
            {(row.recorded || row.compactRecorded) && <div className="lt-downloads">
              {row.recorded && <DownloadLink task={row} short/>}
              {row.compactRecorded && <DownloadLink task={row} short compact/>}
            </div>}
          </div>
        </div>)}
      </section>
    </main>
  </div>;
}
