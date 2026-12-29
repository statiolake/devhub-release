// @vitest-environment jsdom

/**
 * Issue references in a thread's text (`RichText`): resolved against the
 * task's repository and the clones DevHub knows, each number read by the
 * whole of its document (`model/issueReferences.ts`).
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceId } from "../../model/ids";
import { AgentsValueProvider } from "./AgentsContext";
import { RichText } from "./orchestratorRichText";
import { agentsValue } from "./agents.fixture";

beforeEach(() => {
  // The thread's actions are made over the page's bridge; none is called.
  window.devhub = {};
});
afterEach(() => {
  cleanup();
  delete window.devhub;
});

it("links a thread's references by its task's repository, the clones and the document", () => {
  render(
    <AgentsValueProvider
      value={agentsValue({
        reportFailure: vi.fn(),
        repositoryStatus: {
          workspaces: [
            {
              workspaceId: "w-1",
              issueRepository: { owner: "acme", repository: "tracker" },
            },
          ],
        },
      })}
    >
      <RichText
        source={"#7 と #8、#300 と nowhere#3。\n\n**tracker#7** を参照。\n"}
        places={{
          bases: [],
          workspaces: [],
          repository: { owner: "example", repository: "devhub" },
        }}
      />
    </AgentsValueProvider>,
  );
  expect(
    [...document.querySelectorAll<HTMLAnchorElement>(".mac-item-link")].map(
      (link) => `${link.textContent} = ${link.title}`,
    ),
  ).toEqual([
    "#7 = acme/tracker#7 — https://github.com/acme/tracker/issues/7",
    "#8 = acme/tracker#8 — https://github.com/acme/tracker/issues/8",
    "#300 = example/devhub#300 — https://github.com/example/devhub/issues/300",
    "tracker#7 = acme/tracker#7 — https://github.com/acme/tracker/issues/7",
  ]);
});

it("opens a link in the task's Workspace of now, the words unchanged", () => {
  const openLink = vi.fn(() => Promise.resolve());
  window.devhub = { openLink };
  const value = agentsValue({ reportFailure: vi.fn() });
  const drawn = (id: string) => (
    <AgentsValueProvider value={value}>
      <RichText
        source={"[ページ](https://example.com/a)"}
        linkTarget={{ workspaceId: id as WorkspaceId }}
      />
    </AgentsValueProvider>
  );
  const { rerender, getByText } = render(drawn("w-1"));
  rerender(drawn("w-2"));
  fireEvent.click(getByText("ページ"));
  expect(openLink).toHaveBeenCalledWith(
    "https://example.com/a",
    { workspaceId: "w-2" },
    undefined,
  );
});
