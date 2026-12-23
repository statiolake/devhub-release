/*
 * The item link with its facts, laid out by DevHub's own Electron in
 * a line of a popover and in a transcript's prose, where a text link's rule
 * reaches every `a`: one line, the chip's height. Captured light and dark
 * into `.spike/layout` — the underline is under the label alone.
 */
import { needs } from "../../model/needs.testKit";
import { gitHubItemUrl } from "../../model/github";
import { knownItem, pullState } from "../../model/github.testKit";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LAYOUT_DIR, layOut, lacksLayout } from "../styles/layoutPage.testKit";
import { IssueItemLink, ItemLink, PullItemLink } from "./ItemRow";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/macos.css",
  "shell/styles/shell.css",
  "shell/agents/orchestrator.css",
  "shell/conversation/conversation.css",
];

const MENU = { open: () => undefined };

const ISSUE = knownItem("https://github.com/acme/app/issues/5", {
  title: "本番マイグレーションを直す",
  boards: [{ ref: "acme/7", lane: "In Progress" }],
  assignees: ["alice"],
});

const PULL = knownItem("https://github.com/acme/app/pull/7", {
  title: "Fix the migration",
  pull: pullState({ base: "develop" }),
});

const LINKS = {
  issue: renderToStaticMarkup(<IssueItemLink issue={ISSUE} menu={MENU} />),
  pull: renderToStaticMarkup(<PullItemLink pull={PULL} menu={MENU} />),
  titled: renderToStaticMarkup(
    <ItemLink
      url={gitHubItemUrl(ISSUE)}
      glyph="issueOpen"
      state={undefined}
      number="#5"
      title={ISSUE.title}
      menu={MENU}
    />,
  ),
  written: renderToStaticMarkup(
    <ItemLink
      url={gitHubItemUrl(ISSUE)}
      glyph="issueOpen"
      state={undefined}
      number="acme/app#9"
      title={undefined}
      menu={MENU}
    />,
  ),
};

const measured = (html: string) =>
  html.replace(
    'class="mac-item-link"',
    'class="mac-item-link" data-measure=""',
  );

describe("an item link, laid out", needs(lacksLayout), () => {
  it("is one line at the chip's height, in a popover's line and in a transcript's prose", async () => {
    const { samples, log } = await layOut(
      "item-link",
      SHEETS,
      [
        ...Object.entries(LINKS).map(([name, html]) => ({
          name,
          variants: {
            line: `<div style="width:480px">${measured(html)}</div>`,
            prose: `<div class="conversation-markdown" style="width:480px"><p>見て ${measured(html)} ください</p></div>`,
          },
        })),
        {
          name: "shots",
          variants: Object.fromEntries(
            (["light", "dark"] as const).map((scheme) => [
              scheme,
              `<div data-shot="${scheme}" style="color-scheme:${scheme};background:var(--chrome);padding:16px;width:fit-content"><div data-measure="" style="display:grid;gap:8px;justify-items:start;width:520px">${[
                LINKS.issue,
                LINKS.pull,
                `<div class="conversation-markdown"><p>prose: ${LINKS.titled} と ${LINKS.written}、<a href="https://example.com">a text link</a></p></div>`,
              ].join("")}</div></div>`,
            ]),
          ),
        },
      ],
      "2",
      join(LAYOUT_DIR, "item-link"),
    );
    expect(samples, log).toBeDefined();
    for (const name of Object.keys(LINKS)) {
      const sample = samples!.find((one) => one.name === name)!;
      for (const where of ["line", "prose"]) {
        const link = sample.variants[where]!;
        expect(link.height, `${name} in ${where}`).toBe(20);
        const tops = new Set(
          link.parts.map((part) => Math.round(part.top / 20)),
        );
        expect(tops.size, `${name} in ${where}`).toBe(1);
      }
    }
  }, 90_000);
});
