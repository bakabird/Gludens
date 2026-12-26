"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Check, Monitor, Scaling, Smartphone, Tablet, X } from "lucide-react";
import {
  BROWSER_VIEWPORT_SIZES,
  browserViewportPreference,
  type BrowserViewportPreset,
  type ViewportControlAction,
  type ViewportState,
} from "@ludens/protocol/viewport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslations } from "@/lib/locale";

const icons = { adaptive: Scaling, desktop: Monitor, phone: Smartphone, tablet: Tablet, custom: Scaling };
const presets = ["adaptive", "desktop", "phone", "tablet"] as const;

export function BrowserSizePicker({
  state,
  isAuto,
  onAction,
}: {
  state: ViewportState | null;
  isAuto: boolean;
  onAction: (action: ViewportControlAction) => Promise<void> | void;
}) {
  const t = useTranslations("deviceViewport.size");
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const editable = !isAuto && state?.available && state.controlMode === "manual" && state.capabilities.resize;
  const selected = state?.browserPreset ?? "adaptive";
  const Icon = icons[selected];
  const dimensions = state ? `${state.width} × ${state.height}` : "";
  const title = [t("title"), t(selected), dimensions].filter(Boolean).join(" · ");

  useEffect(() => {
    // Never apply a draft to a different workspace or while an agent has control.
    if (dialog.current?.open) dialog.current.close();
  }, [state?.sessionId, editable]);

  const apply = (browserPreset: BrowserViewportPreset, width?: number, height?: number) => {
    const preference = browserViewportPreference(browserPreset, width, height);
    if (!editable || !preference) return;
    dialog.current?.close();
    void onAction({ kind: "resize", ...preference });
  };

  const submitCustom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    const data = new FormData(event.currentTarget);
    apply("custom", Number(data.get("width")), Number(data.get("height")));
  };

  return (
    <>
      <button
        type="button"
        className="device-viewport-icon-btn"
        data-browser-size={selected}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        disabled={!editable}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <Icon className="size-4" aria-hidden="true" />
      </button>
      <dialog
        ref={dialog}
        className="browser-size-picker"
        aria-labelledby={titleId}
        data-no-drag=""
        data-slot={open ? "dialog-content" : undefined}
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={() => setOpen(false)}
      >
        <div className="flex items-center gap-3">
          <h2 id={titleId} className="text-sm font-semibold">{t("title")}</h2>
          <span className="font-mono text-xs text-muted-foreground">{dimensions}</span>
          <button
            type="button"
            className="device-viewport-icon-btn ml-auto"
            aria-label={t("close")}
            onClick={() => dialog.current?.close()}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        {presets.map(preset => {
          const PresetIcon = icons[preset];
          const size = preset === "adaptive" ? null : BROWSER_VIEWPORT_SIZES[preset];
          return (
            <button
              key={preset}
              type="button"
              data-size-preset={preset}
              aria-pressed={selected === preset}
              disabled={!editable}
              onClick={() => apply(preset)}
            >
              <PresetIcon className="size-4" aria-hidden="true" />
              {t(preset)}
              <span className="font-mono text-xs text-muted-foreground">
                {size && `${size.width} × ${size.height}`}
              </span>
              {selected === preset && <Check className="size-4" aria-hidden="true" />}
            </button>
          );
        })}
        {open && (
          <form onSubmit={submitCustom}>
            <div className="col-span-full flex items-center gap-2">
              <span className="font-medium">{t("custom")}</span>
              {selected === "custom" && <Check className="size-4" aria-hidden="true" />}
              <span className="ml-auto text-xs text-muted-foreground">{t("range")}</span>
            </div>
            {(["width", "height"] as const).map(axis => (
              <label key={axis} className="grid gap-1 text-xs text-muted-foreground">
                {t(axis)}
                <Input
                  className="h-8 px-2 font-mono text-foreground"
                  type="number"
                  name={axis}
                  min={240}
                  max={3840}
                  step={1}
                  required
                  defaultValue={state?.[axis]}
                />
              </label>
            ))}
            <Button type="submit" size="sm" disabled={!editable}>{t("apply")}</Button>
          </form>
        )}
      </dialog>
    </>
  );
}
