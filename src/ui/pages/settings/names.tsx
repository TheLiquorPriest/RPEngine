// A setting by the name the Settings page gives it, for the pages that speak of one in a sentence or a label: the name, the unit and what no
// value means come from the settings route, read once for the page's client; the value in force never does (a page that shows one reads it).

import { useEffect, useState } from "preact/hooks";
import type { SettingsValues } from "../../../shared/api";
import { useApp } from "../../app";
import type { RpeClient } from "../../client";

export type SettingNameInfo = NonNullable<SettingsValues["meta"]>[string];
type Names = ReadonlyMap<string, SettingNameInfo>;

// All the tabs of one authenticated shell share its state store, even though each
// has a different visibility-aware client. Never keep values or another user's data.
const held = new WeakMap<object, Map<string, Promise<Names>>>();

function settingsByKey(client: RpeClient, under: string): Promise<Names> {
  const scope = client.lifetime?.() ?? client.state ?? client;
  const names = held.get(scope) ?? new Map<string, Promise<Names>>();
  held.set(scope, names);
  const cached = names.get(under);
  if (cached) return cached;
  const read = client.call("GET /api/v1/settings/values", {}, { query: { under, meta: true } }).then(
    (reply) => new Map(Object.entries(reply.meta ?? {})),
    (error: unknown) => {
      names.delete(under);
      throw error;
    },
  );
  names.set(under, read);
  return read;
}

export function useSettingView(key: string): SettingNameInfo | undefined {
  return useSettingMap(key.slice(0, key.indexOf(".") + 1) || key)?.get(key);
}

export function useSettingMap(under: string): Names | null {
  const { client } = useApp();
  const [all, setAll] = useState<Names | null>(null);
  useEffect(() => {
    if (!under) return;
    let alive = true;
    settingsByKey(client, under).then((read) => {
      if (alive) setAll(read);
    }, () => undefined);
    return () => { alive = false; };
  }, [client, under]);
  return all;
}

/** The setting's own name, as the Settings page says it (its key, small, as the tooltip), in a sentence or a label. */
export function SettingName(props: { settingKey: string }) {
  const view = useSettingView(props.settingKey);
  return view === undefined ? <>the setting</> : <span title={props.settingKey}>{view.name}</span>;
}
