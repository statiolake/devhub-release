/**
 * The phone page's addresses (`docs/web-ui.md`, "Addresses and Back").
 *
 * One document, an address per pane, kept with the History API: opening a
 * pane pushes its address, so the browser's Back and Forward walk the panes
 * the person opened rather than leaving the page, and a reload or a bookmark
 * shows the pane its address names. The router is also the phone's
 * selection: what the window at the desk shows is the window's own.
 */

import type { NodeText } from "../model/plan";
import { agentIdWritten, type AgentId } from "../model/ids";
import { parseTaskId, type TaskId } from "../model/orchestrationIds";
import { Listeners } from "../model/listeners";

export type Route =
  | { readonly kind: "agents" }
  | { readonly kind: "agent"; readonly agentId: AgentId }
  /** `popover`: the node whose popover is open over the diagram, the entry's state and no part of the address. */
  | { readonly kind: "orchestrator"; readonly popover?: NodeText }
  | { readonly kind: "task"; readonly id: TaskId }
  /** An address that names nothing: the Sidebar is shown, and says so. */
  | { readonly kind: "unknown"; readonly path: string };

function segment(raw: string): string | undefined {
  try {
    const value = decodeURIComponent(raw);
    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

/** What an address names. */
export function parseRoute(pathname: string): Route {
  const parts = pathname.split("/").filter((part) => part !== "");
  if (parts.length === 0) return { kind: "agents" };
  const [first, second] = parts;
  if (first === "agents" && parts.length === 1) return { kind: "agents" };
  if (first === "orchestrator" && parts.length === 1)
    return { kind: "orchestrator" };
  if (first === "task" && second !== undefined && parts.length === 2) {
    const id = /^\d+$/u.test(second) ? parseTaskId(second) : undefined;
    if (id !== undefined) return { kind: "task", id };
  }
  if (first === "agent" && second !== undefined && parts.length === 2) {
    const agentId = agentIdWritten(segment(second));
    // As the address has it: whether there is one, the snapshot says.
    if (agentId !== undefined) return { kind: "agent", agentId };
  }
  return { kind: "unknown", path: pathname };
}

/** The address of a route: `parseRoute(routePath(route))` is `route`. */
export function routePath(route: Route): string {
  switch (route.kind) {
    case "agents":
      return "/agents";
    case "agent":
      return `/agent/${encodeURIComponent(route.agentId)}`;
    case "orchestrator":
      return "/orchestrator";
    case "task":
      return `/task/${String(route.id)}`;
    case "unknown":
      return route.path;
  }
}

/** The route a pane's back arrow goes up to: the pane it was opened from. */
export function routeUp(route: Route): Route | undefined {
  switch (route.kind) {
    case "task":
      return { kind: "orchestrator" };
    case "agent":
    case "orchestrator":
    case "unknown":
      return { kind: "agents" };
    case "agents":
      return undefined;
  }
}

export interface Router {
  current(): Route;
  /** Open a pane: a new entry of the history, or this one replaced. */
  navigate(route: Route, options?: { readonly replace?: boolean }): void;
  /**
   * Up to the pane `route` was opened from: Back when that is the entry
   * behind this one (so Forward comes back), else that pane pushed.
   */
  up(): void;
  /** Open, move or close (`undefined`) the diagram's popover: this entry's state, never a step. */
  keepPopover(ref: NodeText | undefined): void;
  subscribe(listener: (route: Route) => void): () => void;
}

/** History-state mark: the page pushed this entry, over the one behind it. */
interface EntryState {
  readonly devhub: true;
  /** The path of the entry behind this one, when the page pushed it. */
  readonly from?: string;
  /** The popover open over the diagram, when the entry is the Orchestrator's. */
  readonly popover?: NodeText;
}

export function createRouter(window: Window): Router {
  const listeners = new Listeners<(route: Route) => void>();
  const stateNow = () => window.history.state as Partial<EntryState> | null;
  const read = (): Route => {
    const at = parseRoute(window.location.pathname);
    const popover = stateNow()?.popover;
    return at.kind === "orchestrator" && popover !== undefined
      ? { ...at, popover }
      : at;
  };
  let route = read();
  const changed = () => {
    route = read();
    listeners.tell(route);
  };
  window.addEventListener("popstate", changed);
  // The first entry is the page's too (a deep link, a reload): marked, and
  // `/` named as what it is.
  window.history.replaceState(
    {
      devhub: true,
      ...(route.kind === "orchestrator" && route.popover !== undefined
        ? { popover: route.popover }
        : {}),
    } satisfies EntryState,
    "",
    routePath(route) + window.location.search,
  );
  return {
    current: () => route,
    navigate: (next, options) => {
      const path = routePath(next);
      if (path === window.location.pathname && options?.replace !== true)
        return;
      const state: EntryState = {
        devhub: true,
        from: window.location.pathname,
      };
      if (options?.replace === true)
        window.history.replaceState(
          { ...(window.history.state as object), devhub: true },
          "",
          path,
        );
      else window.history.pushState(state, "", path);
      changed();
    },
    up: () => {
      const parent = routeUp(route);
      if (parent === undefined) return;
      if (stateNow()?.from === routePath(parent)) window.history.back();
      else {
        window.history.pushState(
          { devhub: true, from: window.location.pathname },
          "",
          routePath(parent),
        );
        changed();
      }
    },
    keepPopover: (ref) => {
      const { popover: _was, ...state } = stateNow() ?? {};
      window.history.replaceState(
        {
          ...state,
          devhub: true,
          ...(ref === undefined ? {} : { popover: ref }),
        } satisfies EntryState,
        "",
      );
      changed();
    },
    subscribe: (listener) => {
      return listeners.add(listener);
    },
  };
}
