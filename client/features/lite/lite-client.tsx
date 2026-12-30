import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight, Check, ChevronDown, CirclePlay, Clock3, Cpu, Download, Globe2,
  History, LoaderCircle, Maximize, Minus, Monitor, Play, Plus, Search,
  Smartphone, Square, Video, X,
} from "lucide-react";
import { LITE_PROMPT_LIMIT, type LiteTask } from "@ludens/protocol/app-rpc";
import type { AvailableModelItem } from "@ludens/protocol/types";
import { BROWSER_VIEWPORT_SIZES } from "@ludens/protocol/viewport";
import { PixelMark } from "@/components/ui/pixel-mark";
import { useLocale, useTranslations } from "@/lib/locale";
import { useMediaUrl } from "@/lib/ludens-rpc";
import { useDeviceViewport } from "@/features/live/use-device-viewport";
import { formatTime, isActive, normalizeUrl, useLiteTasks } from "./use-lite-tasks";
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

function Live({ project }: { project: string }) {
  const t = useTranslations("lite");
  const viewport = useDeviceViewport({ project, workspace: null, hostOnline: true, isAuto: true });
  return <div className="lt-live" ref={viewport.slotRef}>
    <canvas ref={viewport.canvasRef} aria-label={t("preview")}/>
    {!viewport.hasFrame && <span>{viewport.error || t("live")}</span>}
  </div>;
}

function DownloadLink({ task }: { task: LiteTask }) {
  const t = useTranslations("lite");
  const url = useMediaUrl({kind: "lite", id: task.id});
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const filename = `ludens-${task.id}.mp4`;
  const href = url && recordingDownloadHref(url, task.id, location.protocol);
  if (href) return <a className="lt-download" href={href} download={filename}>
    <Download size={15}/>{t("download")}</a>;
  return <button type="button" className="lt-download" disabled={!url || state === "saving"}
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
    {t(state === "failed" ? "downloadRetry" : state === "saving" ? "downloading" : "download")}
  </button>;
}

function Preview({ task, portrait, playback }: { task?: LiteTask; portrait: boolean; playback: number }) {
  const t = useTranslations("lite");
  const stage = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now);
  const size = portrait ? BROWSER_VIEWPORT_SIZES.phone : BROWSER_VIEWPORT_SIZES.desktop;
  const url = useMediaUrl(task?.recorded ? {kind: "lite", id: task.id} : null);
  const running = task?.status === "running";
  const elapsed = task?.startedAt ? Math.max(0, Math.floor(((task.endedAt ?? now)-task.startedAt)/1000)) : 0;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running]);
  return <section className="lt-preview" data-task={!!task} data-portrait={portrait}>
    <header><Monitor size={16}/>{t(task?.recorded ? "output" : "preview")}
      <code>{size.width} × {size.height}</code>
      {running && <button type="button" aria-label={t("expand")} onClick={() => void stage.current?.requestFullscreen()}><Maximize size={15}/></button>}
    </header>
    <div ref={stage} className="lt-stage">
      {url ? <video key={playback} src={url} controls playsInline autoPlay={playback > 0} preload="metadata"/> :
        running && task.project ? <Live project={task.project}/> :
        <>
          <Sunset/>
          {task && <div className="lt-cover">{isActive(task) && <LoaderCircle className="lt-spin" size={20}/>}
            {isActive(task) ? t(task.status) : t("noVideo")}</div>}
        </>}
    </div>
    <footer>
      <span className="lt-status" data-state={task?.status}><i/>{t(task?.status || "idle")}</span>
      {task?.recorded && task.hasSound !== undefined && <span>{t(task.hasSound ? "sound" : "silent")}</span>}
      {task?.recorded ? <DownloadLink task={task}/> :
        running ? <code>{t("remaining")} {formatTime(Math.max(0, task.seconds - elapsed))}</code> :
        !task && <span><Video size={15}/>{t("hint")}</span>}
    </footer>
  </section>;
}

const durations = [60, 300, 600];
type Api = ReturnType<typeof useLiteTasks>;

function Composer({ api, task, select, reset, playback }: {
  api: Api; task?: LiteTask; select: (id: string) => void; reset: () => void; playback: number;
}) {
  const t = useTranslations("lite");
  const [url, setUrl] = useState(task?.url ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [chosen, setChosen] = useState(task?.model ?? "");
  const [portrait, setPortrait] = useState(task?.portrait ?? true);
  const [custom, setCustom] = useState(!!task && !durations.includes(task.seconds));
  const [preset, setPreset] = useState(task?.seconds ?? 300);
  const [amount, setAmount] = useState(String(task?.seconds ?? 30));
  const [unit, setUnit] = useState(1);
  const [invalid, setInvalid] = useState(false);
  const models = api.catalog?.models.filter(m => m.authenticated);
  const model = chosen || models?.find(m => m.fullId === api.catalog?.currentModel)?.fullId || models?.[0]?.fullId || "";
  const active = task && isActive(task);
  const seconds = custom ? Number(amount) * unit : preset;
  const submitting = api.pending || !api.isReady;
  const locked = submitting || !!active;
  const address = normalizeUrl(url);
  async function run(e: FormEvent) {
    e.preventDefault();
    if (locked) return;
    if (!address) { setInvalid(true); document.getElementById("lt-url")?.focus(); return; }
    const next = await api.start({url: address, model, portrait, seconds, prompt: prompt.trim() || undefined});
    if (next) select(next.id);
  }
  return <div className="lt-grid">
    <form onSubmit={run}>
      <div className="lt-form-title">
        <h1>{t(task ? "detail" : "new")}</h1>
        {task && <button type="button" className="lt-new" onClick={reset}><Plus size={15}/>{t("new")}</button>}
      </div>
      <div>
        <label htmlFor="lt-url">{t("url")}</label>
        <div className="lt-field">
          <Globe2 size={17}/><input id="lt-url" placeholder="https://example.com" inputMode="url" autoComplete="off"
            spellCheck={false} value={url} disabled={locked} maxLength={2000} aria-invalid={invalid}
            onChange={e => { setUrl(e.target.value); setInvalid(false); }}/>
        </div>
        {invalid && <p role="alert">{t("badUrl")}</p>}
      </div>
      <div><label htmlFor="lt-model">{t("model")}</label>
        <ModelPicker models={models} value={model} disabled={locked} onChange={setChosen}/>
      </div>
      <fieldset disabled={locked}><legend>{t("screen")}</legend>
        <div className="lt-choices">
          <button type="button" aria-pressed={portrait} onClick={() => setPortrait(true)}><Smartphone size={16}/>{t("phone")}</button>
          <button type="button" aria-pressed={!portrait} onClick={() => setPortrait(false)}><Monitor size={16}/>{t("desktop")}</button>
        </div>
      </fieldset>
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
        : <button className="lt-run" key="start" type="submit" disabled={submitting || !model}>
          <Play size={16} fill="currentColor"/>{t(task ? "rerun" : "start")}</button>}
    </form>
    <Preview task={task} portrait={task?.portrait ?? portrait} playback={playback}/>
  </div>;
}

export default function LiteClient() {
  const api = useLiteTasks();
  const t = useTranslations("lite");
  const { locale } = useLocale();
  const [id, setId] = useState(() => new URLSearchParams(location.search).get("task"));
  const [draft, setDraft] = useState(0);
  const [playback, setPlayback] = useState(0);
  const task = api.tasks.find(t => t.id === id);
  const bridge = window.ludens?.window;
  function select(id: string, play = false) {
    setId(id);
    setPlayback(n => play ? n + 1 : 0);
    if (!id) setDraft(n => n + 1);
    const link = new URL(location.href);
    if (id) link.searchParams.set("task", id);
    else link.searchParams.delete("task");
    history.replaceState(null, "", link);
    window.scrollTo({top:0});
  }
  const date = new Intl.DateTimeFormat(locale, {month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
  return <div className="lt-root">
    <header className="lt-bar" data-caption={bridge?.initialState.captionStyle} onDoubleClick={e => {
      if (e.target === e.currentTarget) void bridge?.handleTitlebarDoubleClick();
    }}>
      <div className="lt-bar-inner">
        <div className="lt-brand"><PixelMark size={25}/>LUDENS <b>LITE</b></div>
        {api.isReady ? <span className="lt-status" data-state="completed"><i/>{t("connected")}</span> :
          <button onClick={api.reconnect}>{t("offline")}</button>}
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
      <Composer key={task?.id ?? draft} api={api} task={task} select={select} reset={() => select("")} playback={playback}/>
      <section className="lt-history">
        <header><History size={18}/><h2>{t("history")}</h2><small>{api.tasks.length}</small>
          {!task && <button className="lt-new" onClick={() => {
            select(""); requestAnimationFrame(() => document.getElementById("lt-url")?.focus());
          }}><Plus size={15}/>{t("new")}</button>}
        </header>
        {!api.tasks.length && <p>{t("empty")}</p>}
        {api.tasks.map(row => <div key={row.id} className="lt-row" data-selected={task?.id === row.id}>
          <button onClick={() => select(row.id, row.recorded)} title={row.url}>
            {row.portrait ? <Smartphone size={17}/> : <Monitor size={17}/>}
            <span>{new URL(row.url).host}</span>
            <small>{row.model.slice(row.model.indexOf("/")+1)}</small>
            <code>{formatTime(row.startedAt && row.endedAt ? Math.round((row.endedAt-row.startedAt)/1000) : row.seconds)}</code>
            <time>{date.format(row.createdAt)}</time>
            <span className="lt-status" data-state={row.status}><i/>{t(row.status)}</span>
            <span className="lt-detail">{row.recorded && <CirclePlay size={15}/>}{t(row.recorded ? "play" : "view")}</span>
          </button>
          {row.recorded && <DownloadLink task={row}/>}
        </div>)}
      </section>
    </main>
  </div>;
}
