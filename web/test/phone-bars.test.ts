import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it } from "vitest";
import { PhoneNav, PhoneTopBar, goBackFrom } from "../src/shell/PhoneBars";
import { focusedPane, useShell } from "../src/shell/tabs";

const initial = useShell.getState();

describe("phone bars", () => {
  beforeEach(() => {
    useShell.setState(initial, true);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  it("renders PhoneNav and PhoneTopBar on boot without infinite update loops (#185)", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(createElement("div", null, createElement(PhoneTopBar, { pane: focusedPane(useShell.getState()) }), createElement(PhoneNav)));
    });

    expect(host.querySelector(".phone-nav")).not.toBeNull();
    expect(host.querySelector(".phone-nav-item[aria-current='page']")?.textContent).toContain("Card library");

    // Jump from Library to a card, then go back cleanly.
    await act(async () => {
      useShell.getState().open({ kind: "card", cardId: "c1" }, "Card 1");
    });
    const pane = focusedPane(useShell.getState());
    await act(async () => {
      root.render(createElement("div", null, createElement(PhoneTopBar, { pane }), createElement(PhoneNav)));
    });
    expect(host.querySelector(".phone-back")).not.toBeNull();
    expect(host.querySelector(".phone-nav-item[aria-current='page']")?.textContent).toContain("Card library");

    await act(async () => {
      expect(goBackFrom(focusedPane(useShell.getState()))).toBe(true);
    });
    expect(focusedPane(useShell.getState()).active).toBe("library");

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
