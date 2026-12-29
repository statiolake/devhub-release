// @vitest-environment jsdom
/**
 * A sheet the phone opened is drawn and answered on the phone's page, by the
 * window's own components over the phone's bridge.
 */

import { aWorkspaceId } from "../model/ids.testKit";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AGENT_PROFILE_CALLS, PROJECTION_CALLS } from "../ipc/appShell";
import { PICKER_CALLS } from "../ipc/picker";
import { PHONE_PAGE_CALLS } from "../ipc/webWire";
import { WORKSPACE_OPENING_CALLS } from "../ipc/workspaceOpening";
import { createWebBridge } from "./bridge";
import type { Transport } from "./calls";
import { PhoneModals } from "./phoneModals";
import { PhoneSheets } from "./PhoneSheets";
import { createRouter } from "./router";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const W = aWorkspaceId("550e8400-e29b-41d4-a716-446655440000");
const READS_A_LIST: ReadonlySet<string> = new Set([
  PICKER_CALLS.listAgentSessions.channel,
  WORKSPACE_OPENING_CALLS.listSshHosts.channel,
  PHONE_PAGE_CALLS.findWorkspaces.channel,
]);
const snapshot = {
  revision: 1,
  scratchWorkspaceId: W,
  selection: { context: { kind: "workspace", workspaceId: W } },
  workspaces: [
    {
      id: W,
      label: "app",
      root: "/src/app",
      displayRoot: "/src/app",
      location: { kind: "local" },
      agents: [],
    },
  ],
};

it("starts an Agent and answers a close without the desktop", async () => {
  const states: Record<string, unknown> = {
    [PROJECTION_CALLS.onSnapshot.channel]: snapshot,
    [AGENT_PROFILE_CALLS.onAgentProfiles.channel]: {
      availability: "available",
      profiles: [
        {
          id: "claude",
          displayName: "Claude",
          kind: "claude",
          presentation: "gui",
        },
      ],
    },
  };
  const asked: { channel: string; args: readonly unknown[] }[] = [];
  const transport: Transport = {
    call: ({ channel }, args) => {
      asked.push({ channel, args });
      const answer: unknown =
        channel === PICKER_CALLS.missingAgentClis.channel
          ? {}
          : READS_A_LIST.has(channel)
            ? []
            : { kind: "updated", snapshot };
      return Promise.resolve(answer) as Promise<never>;
    },
  };
  const modals = new PhoneModals();
  window.devhub = createWebBridge({
    transport,
    stream: {
      id: () => Promise.resolve("S"),
      on: () => () => undefined,
      onState: (channel, listener) => {
        if (channel in states) listener(states[channel]);
        return () => undefined;
      },
      onReopened: () => () => undefined,
    },
    router: createRouter(window),
    raiseFailure: (error) => {
      throw new Error(JSON.stringify(error));
    },
    ui: {
      menu: () => Promise.resolve(undefined),
      confirmOnDesktop: () => Promise.resolve(false),
      say: () => undefined,
    },
    modals,
  });
  render(<PhoneSheets />);
  act(() => {
    modals.open({ kind: "agent-picker", workspaceId: W });
  });
  fireEvent.click(await screen.findByText("新しいエージェント: Claude"));
  await vi.waitFor(() =>
    expect(asked.map(({ args }) => args[0])).toContainEqual(
      expect.objectContaining({ type: "create_agent", profileId: "claude" }),
    ),
  );
  await vi.waitFor(() =>
    expect(screen.queryByText("新しいエージェント: Claude")).toBeNull(),
  );

  act(() => {
    modals.open({
      kind: "worktree-close",
      workspaceId: W,
      label: "app",
      root: "~/src/app",
      dirty: true,
    });
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "削除して閉じる" }),
  );
  expect(asked.at(-1)).toEqual({
    channel: PICKER_CALLS.answerWorktreeClose.channel,
    args: [W, "delete"],
  });
  await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  act(() => {
    modals.open({ kind: "workspace-picker" });
  });
  expect(await screen.findByText("プロジェクトをクローン…")).toBeTruthy();
  expect(screen.queryByText("その他…")).toBeNull();
});
