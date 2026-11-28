// The files open on the Files page, as tabs in a strip that scrolls sideways where the page is narrow: each with its name, a mark where its
// text is not saved, and a way to close it; closing one with unsaved text asks first, and says so. Leaving the folder for a file, or the file
// for the folder, never closes one: the tabs stay open with their text.

import type { OpenFile } from "./model";
import { unsaved } from "./model";
import { Banner, Button } from "../../../frontend/components";

/** A tab's name: the file's own, and where it is as well where another open file has the same name. */
export function tabName(tab: Pick<OpenFile, "path">, all: readonly Pick<OpenFile, "path">[]): string {
  const name = tab.path.slice(tab.path.lastIndexOf("/") + 1);
  if (all.filter((other) => other.path.slice(other.path.lastIndexOf("/") + 1) === name).length < 2) return name;
  return tab.path;
}

export interface TabsProps {
  tabs: readonly OpenFile[];
  active: string | null;
  /** The tab being closed that holds unsaved text. */
  closing: string | null;
  onSelect(path: string): void;
  onClose(path: string): void;
  onDiscard(): void;
  onKeep(): void;
}

export function OpenTabs(props: TabsProps) {
  if (props.tabs.length === 0) return null;
  const asked = props.tabs.find((tab) => tab.path === props.closing);
  return (
    <div class="lre-stack" data-tabs>
      <div class="rpe-tabs" role="group" aria-label="Open files">
        {props.tabs.map((tab) => {
          const name = tabName(tab, props.tabs);
          const dirty = unsaved(tab);
          return (
            <span key={tab.id} class="rpe-tab" data-tab={tab.path} data-unsaved={dirty ? "yes" : "no"} aria-current={tab.path === props.active ? "true" : undefined}>
              <button type="button" class="rpe-tab-name" title={tab.path} aria-pressed={tab.path === props.active ? "true" : "false"} onClick={() => props.onSelect(tab.path)}>
                {name}
                {dirty ? (
                  <span class="rpe-unsaved" role="img" aria-label="unsaved changes">
                    {" ●"}
                  </span>
                ) : null}
              </button>
              <button type="button" class="rpe-tab-close" aria-label={`Close ${name}`} title={`Close ${name}`} onClick={() => props.onClose(tab.path)}>
                ×
              </button>
            </span>
          );
        })}
      </div>
      {asked === undefined ? null : (
        <Banner tone="warn" icon="alert" title={`${tabName(asked, props.tabs)} has changes you have not saved`}>
          <span data-closing>Closing it throws them away.</span>
          <div class="lre-inline rpe-wrap">
            <Button variant="danger" onClick={props.onDiscard}>
              Close it and lose them
            </Button>
            <Button variant="ghost" onClick={props.onKeep}>
              Keep it open
            </Button>
          </div>
        </Banner>
      )}
    </div>
  );
}
