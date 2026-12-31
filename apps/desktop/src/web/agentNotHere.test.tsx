// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fakeOf } from "../model/fake.testKit";
import type { AgentId } from "../model/ids";
import { anAgentId } from "../model/ids.testKit";
import {
  DevhubLinksProvider,
  type DevhubLinkActs,
} from "../shell/conversation/DevhubLink";
import { AgentNotHere } from "./AgentNotHere";
import { createRouter } from "./router";

afterEach(cleanup);

const WAS = anAgentId("00000000-0000-4000-8000-0000000000a1");
const NOW = anAgentId("00000000-0000-4000-8000-0000000000a2");

const page = (agentNow: () => Promise<AgentId | null>) => {
  window.history.pushState(null, "", `/agent/${WAS}`);
  const router = createRouter(window);
  const links = (): DevhubLinkActs =>
    fakeOf<DevhubLinkActs>("DevhubLinkActs", { agentNow });
  const drawn = () => (
    <DevhubLinksProvider value={links()}>
      <AgentNotHere agentId={WAS} router={router} />
    </DevhubLinksProvider>
  );
  const { rerender } = render(drawn());
  return { router, placesMove: () => rerender(drawn()) };
};

it("the phone's page of an id an Agent had goes on to the Agent as it is now, in the same entry", async () => {
  const entries = window.history.length;
  const { router } = page(() => Promise.resolve(NOW));
  await act(async () => {
    await Promise.resolve();
  });
  expect(router.current()).toEqual({ kind: "agent", agentId: NOW });
  expect(window.location.pathname).toBe(`/agent/${NOW}`);
  expect(window.history.length).toBe(entries + 1);
});

it("says that no Agent has it, and goes on once the resume on its way is over", async () => {
  const agentNow = vi.fn((): Promise<AgentId | null> => Promise.resolve(null));
  const { router, placesMove } = page(agentNow);
  expect(screen.queryByText(/がいません/u)).toBeNull();
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    "DevHub には現在、このアドレスのエージェントがいません。",
  );
  agentNow.mockResolvedValue(NOW);
  placesMove();
  await act(async () => {
    await Promise.resolve();
  });
  expect(router.current()).toEqual({ kind: "agent", agentId: NOW });
});
