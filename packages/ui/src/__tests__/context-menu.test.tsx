import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../context-menu";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function renderMenus() {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <>
        {["a", "b"].map((id) => (
          <ContextMenu key={id}>
            <ContextMenuTrigger asChild>
              <div data-row={id}>{id}</div>
            </ContextMenuTrigger>
            <ContextMenuContent data-menu={id}>
              <ContextMenuItem>Rename</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
      </>,
    ),
  );
}

function rightClick(id: string) {
  act(() => {
    document
      .querySelector(`[data-row="${id}"]`)!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
  });
  return document.querySelector<HTMLElement>(`[data-menu="${id}"]`)!;
}

function pressEscape(menu: HTMLElement) {
  act(() => {
    menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
}

const animates = (menu: HTMLElement) =>
  menu.className.split(" ").includes("animate-in");

describe("a right-click menu's entrance", () => {
  it("animates the first menu, and not one switched to from it", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    renderMenus();
    const first = rightClick("a");
    expect(animates(first)).toBe(true);
    pressEscape(first);
    expect(document.querySelector('[data-menu="a"]')).toBeNull();

    // Straight on to the next row's menu: there at once.
    expect(animates(rightClick("b"))).toBe(false);
  });

  it("switches straight to another row's menu while one is open", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    renderMenus();
    rightClick("a");
    // The open menu starts listening for outside presses a tick after it
    // opens, so the click that opened it doesn't close it.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    // A right-click elsewhere: the press closes the open menu on its way
    // down, the contextmenu opens the next, in one gesture.
    act(() => {
      document.querySelector('[data-row="b"]')!.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 2,
          pointerType: "mouse",
        }),
      );
    });
    const second = rightClick("b");
    expect(document.querySelector('[data-menu="a"]')).toBeNull();
    expect(document.querySelectorAll("[data-menu]")).toHaveLength(1);
    expect(animates(second)).toBe(false);
  });

  it("animates again once the last menu has been closed a while", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    renderMenus();
    pressEscape(rightClick("a"));
    vi.advanceTimersByTime(1000);
    expect(animates(rightClick("b"))).toBe(true);
  });
});
