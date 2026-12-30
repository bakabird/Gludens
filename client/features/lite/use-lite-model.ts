import { useState } from "react";
import type { LiteTaskInput } from "@ludens/protocol/app-rpc";
import type { AvailableModelsCatalog } from "@ludens/protocol/types";
import { isOmpEffort, isOmpServiceTier } from "@ludens/protocol/workspaces";

type Selection = Pick<LiteTaskInput, "model" | "effort" | "serviceTier">;
const storageKey = "ludens-lite-model";

function loadDefault(): Selection | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? "null");
    if (typeof saved?.model !== "string" || !saved.model.trim()) return null;
    return {
      model: saved.model,
      effort: isOmpEffort(saved.effort) ? saved.effort : undefined,
      serviceTier: isOmpServiceTier(saved.serviceTier) ? saved.serviceTier : undefined,
    };
  } catch {
    return null;
  }
}

export function useLiteModel(catalog: AvailableModelsCatalog | null, initial?: Selection) {
  const [saved, setSaved] = useState(loadDefault);
  const [saveFailed, setSaveFailed] = useState(false);
  const [chosen, setChosen] = useState<Selection | null>(initial ?? saved);
  const models = catalog?.models.filter(m => m.authenticated);
  const model = chosen?.model || models?.find(m => m.fullId === catalog?.currentModel)?.fullId || models?.[0]?.fullId || "";
  const selected = models?.find(m => m.fullId === model);
  const efforts = selected?.supportedEfforts ?? [];
  const tiers = selected?.supportedServiceTiers ?? [];
  // Recheck on every catalog refresh. Never send a tier the provider no longer offers.
  const settings: Selection = {
    model,
    ...(chosen?.effort && efforts.includes(chosen.effort) ? { effort: chosen.effort } : {}),
    ...(chosen?.serviceTier && tiers.includes(chosen.serviceTier) ? { serviceTier: chosen.serviceTier } : {}),
  };
  const isDefault = saved?.model === model && saved.effort === settings.effort && saved.serviceTier === settings.serviceTier;
  const unsupported = !!selected && (chosen?.effort !== settings.effort || chosen?.serviceTier !== settings.serviceTier);

  function saveDefault(value: Selection | null) {
    try {
      if (value) window.localStorage.setItem(storageKey, JSON.stringify(value));
      else window.localStorage.removeItem(storageKey);
      setSaved(value);
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  }

  return {
    models, selected, settings, efforts, tiers, unsupported, isDefault, hasDefault: !!saved, saveFailed,
    save: () => saveDefault(settings),
    clear: () => saveDefault(null),
    choose: (id: string) => { if (id !== model) setChosen({ model: id }); },
    setEffort: (value: string) => setChosen({ ...settings, effort: efforts.find(level => level === value) }),
    setTier: (value: string) => setChosen({ ...settings, serviceTier: tiers.find(tier => tier === value) }),
  };
}
