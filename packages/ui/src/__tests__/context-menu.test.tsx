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

  it("animates again once the last menu has been closed a while", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    renderMenus();
    pressEscape(rightClick("a"));
    vi.advanceTimersByTime(1000);
    expect(animates(rightClick("b"))).toBe(true);
  });
});
