// @vitest-environment jsdom

/**
 * Issue references in a thread's text (`RichText`): resolved against the
 * task's repository and the clones DevHub knows, each number read by the
 * whole of its document (`model/issueReferences.ts`).
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentsValueProvider } from "./AgentsContext";
import { RichText } from "./orchestratorRichText";
import { agentsValue } from "./agentsFixture";

beforeEach(() => {
  // The thread's actions are made over the page's bridge; none is called.
  (window as unknown as { devhub: object }).devhub = {};
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { devhub?: object }).devhub;
});

it("links a thread's references by its task's repository, the clones and the document", () => {
  render(
    <AgentsValueProvider
      value={agentsValue({
        reportFailure: vi.fn(),
        repositoryStatus: {
          sequence: 1,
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
        places={{ bases: [], workspaces: [], repository: "example/devhub" }}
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
