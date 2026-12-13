// Lazy DOM mounting for `Disclosure` (`src/frontend/components.tsx`): closed disclosures mount
// 0 DOM nodes for their body, mount children when opened, and unmount children completely when closed.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { Disclosure } from "../../src/frontend/components";
import { openPage, type PageElement } from "../ui/kept/dom";

describe("Disclosure lazy DOM mounting", () => {
  test("uncontrolled Disclosure mounts 0 child nodes when closed, mounts on open, and unmounts on close", async () => {
    const page = openPage();
    try {
      const root = page.document.createElement("div") as PageElement;
      let toggled: boolean[] = [];

      await act(() => {
        render(
          h(
            Disclosure,
            {
              summary: "Completed pieces (350)",
              onToggle: (open) => toggled.push(open),
            },
            h("ul", { "data-heavy-list": "yes" }, [
              h("li", { key: "1" }, "Piece 1 payload"),
              h("li", { key: "2" }, "Piece 2 payload"),
            ]),
          ),
          root as unknown as HTMLElement,
        );
      });

      // Closed by default: summary is visible, body and children do NOT exist in the DOM.
      expect(root.textContent).toContain("Completed pieces (350)");
      expect(root.querySelector(".lre-disclosure-body")).toBeNull();
      expect(root.querySelector("[data-heavy-list]")).toBeNull();
      expect(root.textContent).not.toContain("Piece 1 payload");

      // Click <summary> to open: children mount into the DOM.
      const summary = root.querySelector("summary") as PageElement;
      await act(() => summary.click());
      expect(toggled).toEqual([true]);
      expect(root.querySelector(".lre-disclosure-body")).not.toBeNull();
      expect(root.querySelector("[data-heavy-list]")).not.toBeNull();
      expect(root.textContent).toContain("Piece 1 payload");

      // Click <summary> again to close: children unmount completely.
      await act(() => summary.click());
      expect(toggled).toEqual([true, false]);
      expect(root.querySelector(".lre-disclosure-body")).toBeNull();
      expect(root.querySelector("[data-heavy-list]")).toBeNull();
      expect(root.textContent).not.toContain("Piece 1 payload");

      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });

  test("defaultOpen={true} mounts immediately and controlled open={false} never mounts children", async () => {
    const page = openPage();
    try {
      const root = page.document.createElement("div") as PageElement;

      await act(() => {
        render(
          h(Disclosure, { summary: "Open initially", defaultOpen: true }, h("span", { "data-body": "yes" }, "Visible body")),
          root as unknown as HTMLElement,
        );
      });
      expect(root.querySelector("[data-body]")).not.toBeNull();

      await act(() => {
        render(
          h(Disclosure, { summary: "Controlled closed", open: false }, h("span", { "data-body": "yes" }, "Hidden body")),
          root as unknown as HTMLElement,
        );
      });
      expect(root.querySelector("[data-body]")).toBeNull();
      expect(root.textContent).not.toContain("Hidden body");

      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });
});
