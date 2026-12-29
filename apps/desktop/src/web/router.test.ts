// @vitest-environment jsdom
import { anAgentId } from "../model/ids.testKit";
import { taskId } from "../model/orchestrationIds";
import { afterEach, describe, expect, it } from "vitest";
import { createRouter, parseRoute, routePath, type Route } from "./router";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

/** `popstate` is dispatched after the history moved, as a browser does. */
function settle(): Promise<void> {
  return new Promise((resolve) =>
    window.addEventListener("popstate", () => resolve(), { once: true }),
  );
}

describe("the phone's addresses", () => {
  it("name every pane, and read back what they name", () => {
    const routes: Route[] = [
      { kind: "agents" },
      { kind: "agent", agentId: anAgentId("a%1/x") },
      { kind: "orchestrator" },
      { kind: "task", id: taskId(12) },
    ];
    for (const route of routes)
      expect(parseRoute(routePath(route))).toEqual(route);
    expect(parseRoute("/")).toEqual({ kind: "agents" });
    expect(parseRoute("/task/0")).toEqual({ kind: "unknown", path: "/task/0" });
    // As many digits as any command takes for a task, and no more.
    expect(parseRoute("/task/999999999")).toEqual({
      kind: "task",
      id: taskId(999_999_999),
    });
    expect(parseRoute("/task/1000000000").kind).toBe("unknown");
    // The side panel is gone (`docs/web-ui.md`): its old addresses name nothing.
    for (const path of ["/agent/A1/side", "/agent/A1/side/review"])
      expect(parseRoute(path)).toEqual({ kind: "unknown", path });
    expect(parseRoute("/agent/%E0%A4%A")).toEqual({
      kind: "unknown",
      path: "/agent/%E0%A4%A",
    });
  });

  it("opens a deep link as itself, and `/` as the Sidebar's", () => {
    window.history.replaceState(null, "", "/task/4");
    expect(createRouter(window).current()).toEqual({ kind: "task", id: 4 });
    window.history.replaceState(null, "", "/");
    createRouter(window);
    expect(window.location.pathname).toBe("/agents");
  });

  it("walks Back and Forward through the panes it opened, never off the page", async () => {
    window.history.replaceState(null, "", "/agents");
    const router = createRouter(window);
    const seen: string[] = [];
    router.subscribe((route) => seen.push(routePath(route)));
    const start = window.history.length;
    router.navigate({ kind: "agent", agentId: anAgentId("A1") });
    router.navigate({ kind: "orchestrator" });
    expect(window.history.length).toBe(start + 2);
    expect(window.location.pathname).toBe("/orchestrator");

    const back = settle();
    window.history.back();
    await back;
    expect(router.current()).toEqual({ kind: "agent", agentId: "A1" });
    const back2 = settle();
    window.history.back();
    await back2;
    expect(router.current()).toEqual({ kind: "agents" });
    const forward = settle();
    window.history.forward();
    await forward;
    expect(router.current()).toEqual({ kind: "agent", agentId: "A1" });
    expect(seen).toEqual([
      "/agent/A1",
      "/orchestrator",
      "/agent/A1",
      "/agents",
      "/agent/A1",
    ]);
  });

  it("goes up by Back to the pane it came from, so Forward returns", async () => {
    window.history.replaceState(null, "", "/agents");
    const router = createRouter(window);
    router.navigate({ kind: "agent", agentId: anAgentId("A1") });
    const length = window.history.length;
    const back = settle();
    router.up();
    await back;
    expect(router.current()).toEqual({ kind: "agents" });
    expect(window.history.length).toBe(length);
  });

  it("goes up from a deep link by opening the pane above it", () => {
    window.history.replaceState(null, "", "/task/3");
    const router = createRouter(window);
    router.up();
    expect(router.current()).toEqual({ kind: "orchestrator" });
    router.up();
    expect(router.current()).toEqual({ kind: "agents" });
  });

  it("keeps the diagram's popover with its entry, and no step of the history for it", () => {
    window.history.replaceState(null, "", "/orchestrator");
    const router = createRouter(window);
    const entries = window.history.length;
    router.keepPopover("t3");
    expect(router.current()).toEqual({ kind: "orchestrator", popover: "t3" });
    expect(window.location.pathname).toBe("/orchestrator");
    // A reload shows it again.
    expect(createRouter(window).current()).toEqual(router.current());
    router.navigate({ kind: "task", id: taskId(3) });
    expect(router.current()).toEqual({ kind: "task", id: 3 });
    router.navigate({ kind: "orchestrator" });
    router.keepPopover(undefined);
    expect(router.current()).toEqual({ kind: "orchestrator" });
    expect(window.history.length).toBe(entries + 2);
  });
});
