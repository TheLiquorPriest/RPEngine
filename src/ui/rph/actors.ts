// UX §§3.3, 3.8. Display identities are chat-local. Keys stay intact on
// commands, including carried standing sessions and grouped cast members.
import { useMemo } from "preact/hooks";
import { isRawMachineTitle } from "rp-harness/client";
import type { CastMemberRow } from "../../shared/api";
import { groupKey } from "../../shared/cast-group";
import { sessionDisplayName } from "../../shared/session-name";
import { useApp } from "../app";
import { replyOf } from "../client";
import { useRead } from "../reading";

export function castNames(rows: readonly Pick<CastMemberRow, "id" | "name" | "casting">[]) {
  const names = new Map<string, string>();
  for (const row of rows) {
    names.set("character:" + row.id, row.name);
    const group = row.casting?.group;
    if (group && row.casting?.as === "supporting") {
      const key = "ensemble:" + groupKey(group);
      if (!names.has(key)) names.set(key, group);
    }
  }
  return names;
}

export function useCastNames(chat: string, active: boolean, revision?: number) {
  const { client } = useApp();
  const read = useRead(!active ? null : () => client.call("GET /api/v1/chats/:chat/cast", { chat }).then(replyOf), [chat, revision]);
  return useMemo(() => castNames(read.value?.chat === chat ? read.value.characters : []), [chat, read.value]);
}

export function castKey(key: string) {
  return key.replace(/^@/, "").replace(/^(?:st-)?(character|ensemble)[:-]/, "$1:");
}

export function humanName(name?: string) {
  return name && !isRawMachineTitle(name) && !/^(?:(?:st-)?(?:character|ensemble)(?:$|[:-])|c-\d+$|lead$|assistant$)/i.test(name.trim())
    ? name.trim() : undefined;
}

export function actorLabel(key: string, names?: ReadonlyMap<string, string>, title?: string) {
  const id = castKey(key);
  const known = names?.get(id) || (title !== key ? humanName(title) : undefined);
  if (known) return known;
  if (id.startsWith("character:")) return "Unnamed cast member";
  if (id.startsWith("ensemble:")) return "Unnamed group";
  const role = sessionDisplayName({ key: id });
  return humanName(role)?.replace(/[-_]+/g, " ").replace(/^./, c => c.toUpperCase()) || "Company";
}
