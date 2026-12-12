import { SHELL_CHROME_WASH_CLASS } from "@/components/titlebar";
import styles from "./Window.module.css";
import Droppable from "../dndkit/Droppable";
import Tab from "./Tab";
import {
  SortableContext,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useDndContext } from "@dnd-kit/core";
import { useDockable, useDockChrome } from "../store";
import { ScrollArea } from "@notefig/ui/scroll-area";
import { cn } from "@notefig/ui/utils";
import { dropZoneProps } from "@/utils/drag-protocol";
import { useCore } from "@notefig/core/react";
import { useLayoutEffect, useRef } from "react";
import type { TabsApi } from "@/modules/tabs";
export type tabObject = {
  id: string;
  name: string;
  content: React.ReactNode;
  renderTabs?: boolean;
  onClose?: () => void;
  keepMounted?: boolean;
};

export type tabGroupObject = tabObject[];

function isSame(activeAddress: number[], overAddress: number[]) {
  if (!activeAddress || !overAddress) return false;
  return activeAddress.every(
    (value: number, index: number) => value === overAddress[index],
  );
}

type TabViewProps = {
  tabs: tabGroupObject;
  hideTabs?: boolean;
  selected: string;
  id: string;
  orientation: "row" | "column";
  address: number[];
  atEnd?: boolean;
  /** On the window's top row: the bar is part of its title bar. */
  atTop?: boolean;
};

/** Either end of a drag (`active` or `over`) — only the shared shape. */
type DragEntry = Pick<
  NonNullable<ReturnType<typeof useDndContext>["active"]>,
  "id" | "data"
> | null;

/** The window id a drag entry belongs to: a tab's parent window, else the
 *  entry's own id (a window being dragged). */
function dragWindowId(entry: DragEntry) {
  const data = entry?.data?.current;
  return (data?.type === "tab" && data?.parentId) || entry?.id;
}

/** Derived drag state for the tab bar: same-window check, the edge zone
 *  being hovered, and whether a FOREIGN drag is over this bar (its own
 *  tabs don't count). */
function deriveDragState(active: DragEntry, over: DragEntry, id: string) {
  const isSameWindow = isSame(
    active?.data?.current?.address,
    over?.data?.current?.address,
  );
  const currentEdgeZoneSide =
    over?.data?.current?.parentId == id && over?.data?.current?.side;
  const isOverAny = dragWindowId(over) == id && dragWindowId(active) !== id;
  return { isSameWindow, currentEdgeZoneSide, isOverAny };
}

/** A file dropped on the tab bar opens (or moves) as a tab of this window. */
function openDroppedFile(
  tabs: Pick<TabsApi, "open">,
  payload: { fileType: string; path: string },
  windowId: string,
): void {
  if (payload.fileType !== "file") return;
  tabs.open(payload.path, {
    intent: "new-tab",
    targetWindowId: windowId,
    moveIfOpen: true,
  });
}

/** At most this many kept tabs stay mounted per window — the most
 *  recently selected; an older one unmounts and mounts again on select. */
export const MAX_KEPT_TABS = 8;

/** The tabs to keep mounted: the window's most recently selected ones it
 *  still holds. A kept tab mounts on its first selection, not when the
 *  layout restores it. */
function useShownTabs(tabs: tabGroupObject, selected: string): Set<string> {
  const recent = useRef<string[]>([]);
  const held = new Set(tabs.map((tab) => tab.id));
  const next = recent.current.filter((id) => held.has(id) && id !== selected);
  next.push(selected);
  recent.current = next.slice(-MAX_KEPT_TABS);
  return new Set(recent.current);
}

/** One tab's content, in a box filling the content box. A kept-mounted
 *  tab while another is selected is off screen and unrendered
 *  (`content-visibility: hidden` keeps its state, scroll offsets
 *  included): nothing in it can be seen, clicked, focused, tabbed to or
 *  found, and it leaves the accessibility tree. Only this wrapper's style changes on select,
 *  so nothing remounts — and the box is the same either way: a change of
 *  box (it was `display: contents` when selected) rebuilds the layout and
 *  restyles everything inside, ~300 ms to bring back an 8,000-line
 *  document.
 *
 *  Neither `inert` nor `visibility: hidden`: both are inherited, so
 *  toggling either restyles every element in the tab — about 26,000 for
 *  an 8,000-line document, most of a tab switch's time, on hiding and
 *  again on showing. (`visibility` stands in only where content-visibility
 *  is unsupported: `.hiddenTab`.) What inert did here is done directly: a
 *  tab that hides gives up focus, so keys, and the browser's own undo,
 *  which only the focused editor answers, never reach it.
 *
 *  It gives up the document's selection too. Blurring an editor leaves the
 *  selection in it, and the next editor's focus() then pays for a
 *  selection inside a hidden subtree: ~190 ms in Chromium when that is an
 *  8,000-line document. Editors keep their own selection and put it back
 *  when focused, so nothing is lost. */
function TabContent({
  hidden,
  children,
}: {
  hidden: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Before the tab now selected asks for focus (its own layout effects and
  // the focus arbiter run after this commit's layout phase).
  useLayoutEffect(() => {
    if (!hidden) return;
    const box = ref.current;
    if (!box) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && box.contains(active)) active.blur();
    const selection = document.getSelection();
    if (
      selection &&
      selection.rangeCount > 0 &&
      (box.contains(selection.anchorNode) || box.contains(selection.focusNode))
    ) {
      selection.removeAllRanges();
    }
  }, [hidden]);
  return (
    <div
      ref={ref}
      className={hidden ? `px-2 ${styles.hiddenTab}` : "px-2"}
      data-tab-hidden={hidden || undefined}
      style={hidden ? HIDDEN_TAB_STYLE : SELECTED_TAB_STYLE}
    >
      {children}
    </div>
  );
}

const SELECTED_TAB_STYLE: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
};
const HIDDEN_TAB_STYLE: React.CSSProperties = {
  ...SELECTED_TAB_STYLE,
  contentVisibility: "hidden",
  // Off screen too, so nothing inside reads as in view: visibility alone
  // doesn't stop an IntersectionObserver (a prompt widget marks itself
  // seen on one) wherever content-visibility is unsupported.
  transform: "translateX(-200%)",
};

function TabView({
  tabs,
  hideTabs = false,
  selected,
  id,
  orientation,
  address,
  atEnd = false,
  atTop = false,
}: TabViewProps) {
  const { active, over } = useDndContext();
  const { dispatch } = useDockable();
  const core = useCore();
  const {
    tabBarLeading,
    tabBarTrailing,
    tabBarLeadingActive,
    endInset,
    titleBar,
  } = useDockChrome();
  const { isSameWindow, currentEdgeZoneSide, isOverAny } = deriveDragState(
    active,
    over,
    id,
  );
  // The top-left window (first child at every level) is the dock's header
  // row: it hosts the leading chrome and always shows its bar, even with
  // a single tab, so the content never jumps when that chrome comes and
  // goes with the sidebar.
  const isTopLeft = address.every((index) => index === 0);
  const shown = useShownTabs(tabs, selected);
  const leading = isTopLeft ? tabBarLeading : null;
  // The top bar at the reading direction's end — physically top-left in
  // RTL — keeps the macOS lights clear.
  const endSpacer = atEnd && endInset !== null ? endInset : null;
  const trailing = atEnd ? tabBarTrailing : null;

  return (
    <div
      className={`${styles.container} ${isOverAny ? styles.isOver : ""}`}
      data-dockable-window-id={id}
    >
      {(!hideTabs || isTopLeft) && (
        <Droppable
          id={id}
          data={{
            type: "tab-bar",
            address,
          }}
          data-testid="tab-bar"
          // A top-row bar is the window's title bar wherever it isn't a tab.
          {...(atTop ? titleBar : null)}
          {...dropZoneProps({
            accepts: ["file"],
            onDrop: (payload) => openDroppedFile(core.tabs, payload, id),
          })}
          className={cn(
            // Each window's tab bar is its own floating strip. Its outer
            // height is the shell's header row plus the card border it
            // matches, so the collapsed sidebar header laid into the
            // top-left strip lines up with the open card's header — and
            // that strip drops its start margin to sit where the card was.
            "relative flex min-w-0 h-[calc(var(--shell-header-height,2.25rem)+2px)] shrink-0 rounded-lg border border-border bg-card overflow-clip transition-[margin] duration-200 ease-out motion-reduce:transition-none",
            SHELL_CHROME_WASH_CLASS,
            isTopLeft && tabBarLeadingActive
              ? "ms-0 me-2 w-[calc(100%-0.5rem)]"
              : "mx-2 w-[calc(100%-1rem)]",
            "data-[mtr-drop-over=true]:border-ring",
            "data-[mtr-drop-over=true]:shadow-[0_0_0_1px_hsl(var(--ring))_inset]",
          )}
        >
          {leading}
          {/* No visible scrollbar: the strip's height is fixed to the header
              row, so an always-on bar (classic macOS, WebView2) would squeeze
              the tabs. Overflow still scrolls by wheel/trackpad. */}
          <ScrollArea className="scrollbar-hide flex min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
            <div className="flex h-full items-stretch">
              <SortableContext
                items={tabs.map((tab) => tab.id)}
                strategy={horizontalListSortingStrategy}
              >
                {tabs.map((tab) => (
                  <Tab
                    key={tab.id}
                    id={tab.id}
                    parentId={id}
                    name={tab.name}
                    selected={tab.id === selected}
                    address={address}
                    onClick={() =>
                      dispatch({
                        type: "selectTab",
                        tabId: tab.id,
                        address,
                      })
                    }
                    onClose={tab.onClose}
                  />
                ))}
              </SortableContext>
            </div>
          </ScrollArea>
          {endSpacer !== null && (
            <div
              {...titleBar}
              className="shrink-0"
              style={{ WebkitAppRegion: "drag", width: endSpacer } as React.CSSProperties}
            />
          )}
          {trailing}
        </Droppable>
      )}

      <div
        style={{
          overflow: "clip",
          display: "flex",
          flex: 1,
          // Without this the content minimum wins over the flex sizing in
          // the column container and this box grows to its content's full
          // height — the editor's own overflow-auto wrapper then never
          // constrains, and nothing below the fold is scrollable. The old
          // overflow: hidden masked it by being a scroll port that
          // scrollIntoView could move; clip is not.
          minHeight: 0,
          // Containing block for the kept-mounted tabs stacked under it.
          position: "relative",
        }}
      >
        {tabs.map((tab) =>
          tab.id === selected || (tab.keepMounted && shown.has(tab.id)) ? (
            <TabContent key={tab.id} hidden={tab.id !== selected}>
              {tab.content}
            </TabContent>
          ) : null,
        )}
      </div>

      <DroppableTargets
        id={id}
        currentEdge={currentEdgeZoneSide}
        orientation={orientation}
        address={address}
        hide={isSameWindow && tabs.length == 1}
      />
    </div>
  );
}

type DroppableTargetsProps = {
  id: string;
  currentEdge: string;
  orientation: "row" | "column";
  address: number[];
  hide: boolean;
};
function DroppableTargets({
  id,
  currentEdge,
  address,
  orientation,
  hide,
}: DroppableTargetsProps) {
  const commonData = {
    type: "edge-zone",
    orientation,
    parentId: id,
    address,
  };
  return (
    <>
      <Droppable
        className={[
          styles.edgeZone,
          styles.edgeZoneLeft,
          currentEdge === "Left" && !hide ? styles.edgeZoneHover : "",
        ].join(" ")}
        id={`${id}-split-left`}
        data={{
          ...commonData,
          side: "Left",
        }}
      />
      <Droppable
        className={[
          styles.edgeZone,
          styles.edgeZoneRight,
          currentEdge === "Right" && !hide ? styles.edgeZoneHover : "",
        ].join(" ")}
        id={`${id}-split-right`}
        data={{
          ...commonData,
          side: "Right",
        }}
      />
      <Droppable
        className={[
          styles.edgeZone,
          styles.edgeZoneTop,
          currentEdge === "Top" && !hide ? styles.edgeZoneHover : "",
        ].join(" ")}
        id={`${id}-split-top`}
        data={{
          ...commonData,
          side: "Top",
        }}
      />
      <Droppable
        className={[
          styles.edgeZone,
          styles.edgeZoneBottom,
          currentEdge === "Bottom" && !hide ? styles.edgeZoneHover : "",
        ].join(" ")}
        id={`${id}-split-bottom`}
        data={{
          ...commonData,
          side: "Bottom",
        }}
      />
    </>
  );
}

export default TabView;
