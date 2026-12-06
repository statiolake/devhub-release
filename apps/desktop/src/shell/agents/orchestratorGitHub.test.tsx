// @vitest-environment jsdom

/**
 * The board header, calmer: the mode control says Full · Saving · Off, and
 * GitHub polling is a `GitHub` pill with a dot, whose card (on hover or
 * focus) holds the boards, the state and why, the polls and the rate limit.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../ipc/appShell";
import { EMPTY_BOARD, type OrchestratorBoardWire } from "../../ipc/contract";
import { AgentsValueProvider, type AgentsValue } from "./AgentsContext";
import { clockTime, GITHUB_CARD_LINGER_MS } from "./OrchestratorGitHub";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { popupOpen } from "../popups";

const openLink = vi.fn(() => Promise.resolve());
window.devhub = {
  openLink,
  setOrchestratorMode: vi.fn(() => Promise.resolve()),
  conversation: { resolvePaths: () => Promise.resolve([]) },
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  forgetOrchestratorMemory();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function mount(board: Partial<OrchestratorBoardWire>) {
  render(
    <AgentsValueProvider
      value={
        {
          board: { ...EMPTY_BOARD, orchestratorAgentId: "orch", ...board },
          dispatch: vi.fn().mockResolvedValue(undefined),
          reportFailure: vi.fn(),
        } as unknown as AgentsValue
      }
    >
      <OrchestratorBoard
        snapshot={
          {
            workspaces: [
              {
                id: "o",
                label: "orchestrator",
                root: "/o",
                agents: [{ id: "orch" }],
              },
            ],
          } as unknown as AppSnapshot
        }
      />
    </AgentsValueProvider>,
  );
}

function pill(): HTMLElement {
  return screen.getByRole("button", { name: /^GitHub/u });
}

function card(): HTMLElement {
  fireEvent.mouseEnter(pill().parentElement!);
  return screen.getByRole("dialog", { name: "GitHub polling" });
}

const LAST = Date.UTC(2026, 10, 5, 3, 0, 0);
const NEXT = LAST + 90_000;

describe("the mode control", () => {
  it("names the modes in words, with no pending count: nothing waits", () => {
    mount({ mode: "full", paused: false });
    expect(
      screen.getByRole("radiogroup", { name: "Orchestrator mode" }),
    ).toHaveTextContent(/^FullSavingOff$/u);
    expect(screen.getByRole("radio", { name: "Full" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByText(/pending/u)).toBeNull();
  });
});

describe("the GitHub pill", () => {
  it.each([
    [{ state: "active", boards: [] } as const, "active"],
    [{ state: "suspended", boards: [] } as const, "suspended"],
    [{ state: "idle", boards: [] } as const, "idle"],
    [
      { state: "active", boards: [], problem: "HTTP 502" } as const,
      "backing_off",
    ],
    [
      {
        state: "active",
        boards: [],
        apis: {
          rest: { rates: [] },
          graphql: {
            rates: [
              {
                resource: "graphql",
                limit: 5000,
                remaining: 40,
                used: 4960,
                resetAt: Date.now() + 3_600_000,
                readAt: Date.now(),
              },
            ],
          },
        },
      } as const,
      "backing_off",
    ],
  ])("draws %o as %s", (github, health) => {
    mount({ github });
    // Spelled as the product is, in what the person reads.
    expect(pill()).toHaveTextContent(/^GitHub$/u);
    expect(pill()).toHaveAccessibleName(/^GitHub: /u);
    expect(pill()).toHaveAttribute("data-health", health);
    expect(pill()).not.toHaveAttribute("title");
    expect(screen.queryByText(/polling/u)).toBeNull();
  });

  it("shows REST and GraphQL apart: each poll, each rate limit with its reset, REST's backoff", () => {
    const now = Date.now();
    const reset = now + 3_600_000;
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        nextAt: NEXT,
        restPoll: { at: LAST + 1_000, outcome: "ok" },
        apis: {
          rest: {
            lastOkAt: now,
            rates: [
              {
                resource: "core",
                limit: 5000,
                remaining: 4990,
                used: 10,
                resetAt: reset,
                readAt: now,
              },
            ],
          },
          graphql: {
            lastOkAt: now,
            rates: [
              {
                resource: "graphql",
                limit: 5000,
                remaining: 4321,
                used: 679,
                resetAt: reset,
                readAt: now,
              },
            ],
          },
        },
      },
    });
    const box = card();
    expect(box).toHaveTextContent(`Last poll (GraphQL)${clockTime(LAST)}: ok`);
    expect(box).toHaveTextContent(
      `Last poll (REST)${clockTime(LAST + 1_000)}: ok`,
    );
    expect(box).toHaveTextContent(
      `Rate limit (GraphQL graphql)${(4321).toLocaleString()} / ${(5000).toLocaleString()} left, 679 used, resets ${clockTime(reset)}`,
    );
    expect(box).toHaveTextContent(
      `Rate limit (REST core)${(4990).toLocaleString()} / ${(5000).toLocaleString()} left, 10 used`,
    );
    expect(box).not.toHaveTextContent("Last failure");
  });

  it("never claims budget once the requests after the reading failed for a rate limit", () => {
    const now = Date.now();
    const reading = {
      resource: "graphql",
      limit: 5000,
      remaining: 4321,
      used: 679,
      resetAt: now + 3_600_000,
      readAt: now - 120_000,
    };
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: now - 60_000,
        lastOutcome: "failed",
        problem: "searching: GitHub answered 403: secondary rate limit.",
        restPoll: {
          at: now - 30_000,
          outcome: "failed",
          problem: "REST change detection: GitHub's secondary rate limit",
        },
        apis: {
          rest: {
            lastOkAt: now - 200_000,
            lastFailure: {
              at: now - 30_000,
              reason: "GitHub's secondary rate limit: waiting 60 s",
              rateLimited: true,
            },
            rates: [],
            backoffUntil: now + 30_000,
            backoffWhy: "GitHub's secondary rate limit: waiting 60 s",
          },
          graphql: {
            lastOkAt: now - 120_000,
            lastFailure: {
              at: now - 60_000,
              reason: "GitHub answered 403: secondary rate limit.",
              rateLimited: true,
            },
            rates: [reading],
          },
        },
      },
    });
    const box = card();
    expect(box).toHaveTextContent(
      `Last failure (GraphQL)${clockTime(now - 60_000)}: GitHub answered 403: secondary rate limit.`,
    );
    expect(box).toHaveTextContent(
      `Rate limit (GraphQL graphql)none to claim: refused at ${clockTime(now - 60_000)}`,
    );
    expect(box).toHaveTextContent(
      `Last poll (REST)${clockTime(now - 30_000)}: failed: REST change detection`,
    );
    expect(box).toHaveTextContent(
      `Rate limit (REST)none to claim: GitHub's secondary rate limit: waiting 60 s: waiting until ${clockTime(now + 30_000)}`,
    );
  });

  it("says a reading past its reset is stale", () => {
    const now = Date.now();
    mount({
      github: {
        state: "active",
        boards: [],
        apis: {
          rest: {
            lastOkAt: now - 7_200_000,
            rates: [
              {
                resource: "core",
                limit: 5000,
                remaining: 0,
                used: 5000,
                resetAt: now - 3_600_000,
                readAt: now - 7_200_000,
              },
            ],
          },
          graphql: { rates: [] },
        },
      },
    });
    expect(card()).toHaveTextContent(
      `Rate limit (REST core)stale: reset at ${clockTime(now - 3_600_000)} went by, not read since`,
    );
  });

  it("shows, on hover, the boards as links, the state, the polls and the rate limit", () => {
    mount({
      github: {
        state: "active",
        lastAt: LAST,
        nextAt: NEXT,
        boards: [{ ref: "acme/7", title: "Roadmap" }, { ref: "me/2" }],
      },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    const box = card();
    expect(box).toHaveTextContent("Active");
    const boards = within(box).getByRole("list", { name: "Projects" });
    expect(boards).toHaveTextContent("acme/7 Roadmap");
    const link = within(box).getByRole("link", { name: "acme/7" });
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/orgs/acme/projects/7",
    );
    fireEvent.click(link);
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/orgs/acme/projects/7",
    );
    expect(within(box).getByRole("link", { name: "me/2" })).toBeVisible();
    expect(box).toHaveTextContent(`Last poll (GraphQL)${clockTime(LAST)}: ok`);
    expect(box).toHaveTextContent(`Next poll${clockTime(NEXT)}`);
  });

  it("says when the last request was sent and how it went, and never a next poll before it", () => {
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        lastOutcome: "in_flight",
      },
    });
    expect(card()).toHaveTextContent(
      `Last poll (GraphQL)${clockTime(LAST)}: in flight`,
    );
    expect(card()).toHaveTextContent("Next pollright after this one");
    cleanup();
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        lastOutcome: "ok",
        nextAt: LAST - 1_000,
      },
    });
    expect(card()).toHaveTextContent("Next pollright after this one");
    expect(card()).not.toHaveTextContent(clockTime(LAST - 1_000));
    cleanup();
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        lastOutcome: "failed",
        nextAt: NEXT,
        problem: "GitHub answered 502",
      },
    });
    expect(card()).toHaveTextContent(
      `Last poll (GraphQL)${clockTime(LAST)}: failed, see Last error`,
    );
  });

  it("says none are assigned with no Project registered, and that the tasks' cards are read all the same", () => {
    mount({ github: { state: "active", boards: [], assigned: 0 } });
    expect(card()).toHaveTextContent(
      "Assigned to menone: no Project registered (the cards the tasks link are read all the same)",
    );
    expect(within(card()).queryByRole("list", { name: "Projects" })).toBeNull();
  });

  it("counts the open items assigned to me, and lists the lanes' Projects", () => {
    mount({
      github: {
        state: "active",
        assigned: 5,
        boards: [{ ref: "acme/7" }, { ref: "me/2" }],
      },
    });
    expect(card()).toHaveTextContent("Assigned to me5 open items");
    const boards = within(card()).getByRole("list", {
      name: "Projects",
    });
    expect(boards).toHaveTextContent("acme/7");
  });

  it("says why it backs off, and when it polls next", () => {
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        nextAt: NEXT,
        problem: "GitHub answered 502",
      },
    });
    const box = card();
    expect(box).toHaveTextContent("Backing off: see Last error");
    expect(box).toHaveTextContent("Last errorGitHub answered 502");
    expect(box).toHaveTextContent(`Next poll${clockTime(NEXT)}`);
  });

  it("never says a bare not read yet: what is read, the last error and where, or why it is not polled", () => {
    mount({
      github: {
        state: "active",
        boards: [],
        reading: "searching the open items assigned to me, page 2",
      },
    });
    expect(card()).toHaveTextContent("Assigned to menot known yet: reading");
    expect(card()).toHaveTextContent(
      "Readingsearching the open items assigned to me, page 2",
    );
    expect(card()).not.toHaveTextContent("not read yet");
    cleanup();
    mount({
      github: {
        state: "active",
        boards: [],
        reading: "searching the open items assigned to me, page 1",
        problem:
          "Project acme/7: Your token has not been granted the required scopes",
        problemAt: LAST,
      },
    });
    expect(card()).toHaveTextContent("Assigned to menot known: see Last error");
    expect(card()).toHaveTextContent(
      `Last errorsince ${clockTime(LAST)}: Project acme/7: Your token has not been granted the required scopes`,
    );
    cleanup();
    mount({ github: { state: "suspended", boards: [] } });
    expect(card()).toHaveTextContent(
      "Assigned to menot known: events are paused",
    );
    cleanup();
    mount({ github: { state: "idle", boards: [] } });
    expect(card()).toHaveTextContent("Assigned to menot polled");
  });

  it("says suspended, and idle with why", () => {
    mount({ github: { state: "suspended", boards: [], lastAt: LAST } });
    expect(card()).toHaveTextContent("Suspended: events are paused");
    expect(card()).not.toHaveTextContent("Next poll");
    cleanup();
    mount({ github: { state: "idle", boards: [] } });
    expect(card()).toHaveTextContent("Idle: GitHub is not followed yet");
    cleanup();
    mount({
      orchestratorAgentId: undefined,
      github: { state: "idle", boards: [] },
    });
    expect(card()).toHaveTextContent("Idle: no orchestrator is running");
  });

  it("stays while the pointer moves into it, and goes once it has left both", () => {
    vi.useFakeTimers();
    mount({ github: { state: "active", boards: [{ ref: "acme/7" }] } });
    const wrap = pill().parentElement!;
    fireEvent.mouseEnter(wrap);
    fireEvent.mouseLeave(pill());
    // The card is inside the same hover area: still there.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.mouseLeave(wrap);
    fireEvent.mouseEnter(wrap);
    act(() => {
      vi.advanceTimersByTime(GITHUB_CARD_LINGER_MS);
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.mouseLeave(wrap);
    act(() => {
      vi.advanceTimersByTime(GITHUB_CARD_LINGER_MS);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows one header card at a time: the one left goes as the next opens", () => {
    vi.useFakeTimers();
    // The mode card has something to say: when the nightly switch next is.
    mount({
      github: { state: "active", boards: [] },
      autoOff: { nextAt: NEXT },
    });
    const mode = screen.getByRole("radio", { name: "Off" });
    // A click on the mode control focuses it: its card shows.
    fireEvent.mouseEnter(mode.closest(".orchestrator-delivery-wrap")!);
    fireEvent.focus(mode);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    // Then a click on the pill beside it: focus and pointer move there.
    fireEvent.mouseLeave(mode.closest(".orchestrator-delivery-wrap")!);
    fireEvent.blur(mode, { relatedTarget: pill() });
    fireEvent.mouseEnter(pill().parentElement!);
    fireEvent.focus(pill());
    // Not both, one over the other, while the first lingers.
    const shown = screen.getAllByRole("dialog");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toHaveAccessibleName("GitHub polling");
    // And from the keyboard back: the GitHub card goes at once.
    fireEvent.blur(pill(), { relatedTarget: mode });
    fireEvent.focus(mode);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "Orchestrator mode",
    );
  });

  it("is a popup while it shows, so the board's view goes over the terminal under it", () => {
    vi.useFakeTimers();
    // The mode card has something to say: when the nightly switch next is.
    mount({
      github: { state: "active", boards: [] },
      autoOff: { nextAt: NEXT },
    });
    expect(popupOpen()).toBe(false);
    const mode = screen.getByRole("radio", { name: "Off" });
    fireEvent.mouseEnter(mode.closest(".orchestrator-delivery-wrap")!);
    fireEvent.focus(mode);
    // The mode card, then the GitHub card: each a popup, one at a time.
    expect(popupOpen()).toBe(true);
    fireEvent.mouseLeave(mode.closest(".orchestrator-delivery-wrap")!);
    fireEvent.blur(mode, { relatedTarget: pill() });
    fireEvent.mouseEnter(pill().parentElement!);
    fireEvent.focus(pill());
    expect(popupOpen()).toBe(true);
    fireEvent.mouseLeave(pill().parentElement!);
    fireEvent.blur(pill());
    act(() => {
      vi.advanceTimersByTime(GITHUB_CARD_LINGER_MS);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(popupOpen()).toBe(false);
  });

  it("opens from the keyboard too", () => {
    mount({ github: { state: "active", boards: [] } });
    fireEvent.focus(pill());
    expect(screen.getByRole("dialog")).toHaveTextContent("Active");
  });
});
