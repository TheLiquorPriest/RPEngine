// Live §5.4. Board-local key bindings. Leave Tab, native activation, dialogs,
// composition, text editing and the spectator's own navigation to their owners.

export function named(root: Element, attr: string, id: string) {
  return Array.from(root.querySelectorAll<HTMLElement>("[" + attr + "]")).find(el => el.getAttribute(attr) === id);
}

export function focusScope(target: Element) {
  const tree = target.getRootNode?.();
  return typeof ShadowRoot !== "undefined" && tree instanceof ShadowRoot ? tree : target.ownerDocument;
}

export function guarded(e: KeyboardEvent, target: Element) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey ||
    e.key === "Tab" || (e.shiftKey && !["P", "S", "G", "W", "?", "@", "#"].includes(e.key))) return true;
  if (target.ownerDocument.defaultView?.getSelection?.()?.toString()) return true;
  if (["input", "textarea", "select", '[role="textbox"]', '[role="combobox"]', '[role="slider"]', "[inert]", "[contenteditable]"]
    .some(selector => target.closest(selector))) return true;
  const scope = focusScope(target);
  return !!(scope.querySelector("dialog[open]") || scope.querySelector('[aria-modal="true"]') ||
    scope.querySelector(".rpe-command-panel") || target.closest('[role="dialog"]'));
}

export function changeTab(e: KeyboardEvent, target: Element): boolean {
  const group = target.closest("[data-roving]");
  if (!group || !["ArrowLeft", "ArrowRight", "h", "l", "Home", "End"].includes(e.key)) return false;
  const tabs = Array.from(group.querySelectorAll<HTMLButtonElement>("button"));
  const at = tabs.findIndex(button => button.contains(target));
  if (at < 0) return false;
  const step = e.key === "ArrowLeft" || e.key === "h" ? -1 : 1;
  const next = tabs[e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (tabs.length + at + step) % tabs.length];
  next.focus();
  next.click();
  return true;
}

export function listKey(key: string, list: HTMLElement, target: Element, ids: string[], pick: (id: string) => void) {
  const action = key === "g" || key === "Home" ? "first" : key === "G" || key === "End" ? "last" : key === "f" ? "follow" : null;
  if (action) {
    const control = list.querySelector<HTMLButtonElement>("[data-board-" + action + "]");
    control?.click();
    return !!control;
  }
  const cursor = target.closest<HTMLElement>("[data-board-row]") ??
    list.querySelector<HTMLElement>('button[data-board-row][tabIndex="0"]') ??
    list.querySelector<HTMLElement>("button[data-board-row]");
  if (key === "Escape") {
    const open = list.querySelector<HTMLButtonElement>('button[data-board-row][aria-expanded="true"]');
    open?.click();
    open?.focus();
    return !!open;
  }
  if (!cursor) return false;
  if (key === "o" || key === "Enter") {
    cursor.focus();
    cursor.click();
    return true;
  }
  const step = key === "j" || key === "ArrowDown" ? 1 : key === "k" || key === "ArrowUp" ? -1 : 0;
  if (!step) return false;
  const at = ids.indexOf(cursor.getAttribute("data-board-row") ?? "");
  const id = ids[at + step];
  if (id) {
    pick(id);
    named(list, "data-board-row", id)?.focus();
  } else cursor.focus();
  return true;
}
