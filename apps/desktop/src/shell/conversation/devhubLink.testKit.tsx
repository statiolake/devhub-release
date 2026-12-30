/** Markdown drawn where its `devhub:` links and file paths lead somewhere. */

import { render } from "@testing-library/react";
import { vi } from "vitest";
import type { LinkPlaces } from "../../model/devhubLink";
import {
  AgentCwdProvider,
  ConversationActionsProvider,
} from "./ConversationContext";
import { DevhubLinksProvider, type DevhubLinkActs } from "./DevhubLink";
import { Markdown } from "./Markdown";
import { PathLinks, PathLinksProvider } from "./pathLinks";
import type { FakeActions } from "./surface.testKit";

/** What a `devhub:` link does, as a test watches it, among `places`. */
export function fakeLinkActs(
  places: LinkPlaces,
  overrides: Partial<DevhubLinkActs> = {},
): DevhubLinkActs {
  return {
    places,
    navigate: vi.fn(() => Promise.resolve()),
    sessionAgent: vi.fn(() => Promise.resolve(null)),
    agentNow: vi.fn(() => Promise.resolve(null)),
    closed: vi.fn(() => Promise.resolve(null)),
    reportFailure: vi.fn(),
    copyLink: vi.fn(() => Promise.resolve()),
    showContextMenu: vi.fn(() => Promise.resolve(undefined)),
    ...overrides,
  };
}

/** `links` undefined: a page with no provider of them. */
export function drawLinked(
  source: string,
  actions: FakeActions,
  links: DevhubLinkActs | undefined,
  cwd?: string,
) {
  const tree = (
    <ConversationActionsProvider value={actions}>
      <PathLinksProvider
        value={new PathLinks(actions.resolvePaths, actions.reportFailure)}
      >
        <AgentCwdProvider value={cwd}>
          <Markdown source={source} streaming={false} />
        </AgentCwdProvider>
      </PathLinksProvider>
    </ConversationActionsProvider>
  );
  return render(
    links === undefined ? (
      tree
    ) : (
      <DevhubLinksProvider value={links}>{tree}</DevhubLinksProvider>
    ),
  );
}
