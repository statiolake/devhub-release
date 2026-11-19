/*
 * A task's Issue and pull request rows, laid out by DevHub's own Electron in
 * a popover 280, 400 and 600px wide (the person: 「改行位置が悪くて詳細が右で
 * すごい短く折り返してる」): the facts are one line under the title, as wide
 * as the row, that wraps between facts — never a narrow column, never a word
 * a line. Captures the popover light and dark into `.spike/layout`.
 */
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TaskIssueWire, TaskPullWire } from "../../ipc/contract";
import { LAYOUT_DIR, layOut, layoutCommand } from "../styles/layoutPage";
import { IssueRowView, ItemRowsView, PullRowView } from "./ItemRow";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/shell.css",
  "shell/agents/orchestrator.css",
];

const ISSUES: readonly TaskIssueWire[] = [
  {
    url: "https://github.com/acme/devhub/issues/412",
    repo: "acme/devhub",
    number: 412,
    title: "ポップアップの Issue 行で詳細が右端に細く折り返して読めない",
    state: "open",
    lanes: ["ほぼ完了"],
    assignees: ["alice", "bob"],
  },
  {
    url: "https://github.com/acme/devhub/issues/377",
    repo: "acme/devhub",
    number: 377,
    title: "古い設定ファイルの移行",
    state: "closed",
    reason: "not_planned",
    lanes: ["Done"],
  },
];

const PULLS: readonly TaskPullWire[] = [
  {
    url: "https://github.com/acme/devhub/pull/418",
    repo: "acme/devhub",
    number: 418,
    title:
      "Orchestrator: Issue と PR の行を二段にして、詳細をタイトルの下に並べる",
    state: "open",
    checks: "passing",
    additions: 86,
    deletions: 4,
  },
  {
    url: "https://github.com/acme/devhub/pull/402",
    repo: "acme/devhub",
    number: 402,
    title: "Fix the lane gate",
    state: "merged",
    checks: "failing",
    additions: 1204,
    deletions: 377,
  },
];

const WIDTHS = [280, 400, 600] as const;

/** A row in a popover `width` wide, its facts the measured element. */
function popover(width: number, row: string): string {
  return `<div class="orchestrator-graph-popover" style="position:static;width:${width}px"><ul class="orchestrator-pulls">${row.replace(
    'class="orchestrator-pull-meta"',
    'class="orchestrator-pull-meta" data-measure=""',
  )}</ul></div>`;
}

const ROWS = [
  ...ISSUES.map((issue) => ({
    name: `issue #${issue.number}`,
    html: renderToStaticMarkup(<IssueRowView issue={issue} />),
  })),
  ...PULLS.map((pull) => ({
    name: `pull #${pull.number}`,
    html: renderToStaticMarkup(<PullRowView pull={pull} />),
  })),
];

describe.skipIf(layoutCommand === undefined)(
  "an Issue or pull request row, laid out",
  () => {
    it("puts its facts on a wrapping line under the title, never a word a line, at 280, 400 and 600px", async () => {
      const shots = join(LAYOUT_DIR, "item-rows");
      const { samples, log } = await layOut(
        "item-rows",
        SHEETS,
        [
          ...ROWS.map((row) => ({
            name: row.name,
            variants: Object.fromEntries(
              WIDTHS.map((width) => [String(width), popover(width, row.html)]),
            ),
          })),
          {
            name: "shots",
            variants: Object.fromEntries(
              (["light", "dark"] as const).map((scheme) => [
                scheme,
                `<div data-shot="${scheme}" style="color-scheme:${scheme};background:var(--canvas);padding:16px;width:fit-content"><div class="orchestrator-graph-popover" style="position:static;width:360px"><div data-measure="">${renderToStaticMarkup(
                  <ItemRowsView issues={ISSUES} pulls={PULLS} />,
                )}</div></div></div>`,
              ]),
            ),
          },
        ],
        "2",
        shots,
      );
      expect(samples, log).toBeDefined();
      for (const row of ROWS) {
        const sample = samples!.find((one) => one.name === row.name)!;
        for (const width of WIDTHS) {
          const meta = sample.variants[String(width)]!;
          const where = `${row.name} at ${width}px`;
          // As wide as the row from the ref on, not a column beside it.
          expect(meta.width, where).toBeGreaterThan(meta.parentWidth * 0.75);
          const line = meta.lineHeight > 0 ? meta.lineHeight : 14;
          // Each fact whole, on one line.
          for (const part of meta.parts)
            expect(part.height, where).toBeLessThan(line * 1.5);
          // Lines: fewer than the words, and one at 400px and up.
          const lines = new Set(meta.parts.map((part) => Math.round(part.top)))
            .size;
          const words = meta.parts.reduce((sum, part) => sum + part.words, 0);
          if (words > 1) expect(lines, where).toBeLessThan(words);
          if (width >= 400) expect(lines, where).toBe(1);
          expect(meta.height, where).toBeLessThan(line * (lines + 0.5));
        }
      }
    }, 90_000);
  },
);

describe("an Issue or pull request row's mark", () => {
  it("is GitHub's for the kind and state, inline before the ref", () => {
    const marks = (html: string) =>
      [
        ...html.matchAll(/data-tone="([^"]*)"[\s\S]*?data-glyph="([^"]*)"/gu),
      ].map((one) => one[2]);
    expect(
      marks(
        renderToStaticMarkup(
          <ItemRowsView
            issues={[
              ...ISSUES,
              { ...ISSUES[1]!, url: "c", reason: "completed" },
            ]}
            pulls={[
              ...PULLS,
              { ...PULLS[0]!, url: "d", state: "draft" },
              { ...PULLS[0]!, url: "x", state: "closed" },
            ]}
          />,
        ),
      ),
    ).toEqual([
      "issueOpen",
      "issueNotPlanned",
      "issueClosed",
      "pullRequest",
      "pullRequestMerged",
      "pullRequestDraft",
      "pullRequestClosed",
    ]);
    const row = renderToStaticMarkup(<PullRowView pull={PULLS[0]!} />);
    expect(row.indexOf("data-glyph")).toBeLessThan(
      row.indexOf("orchestrator-pull-ref"),
    );
    expect(row).toContain('title="Orchestrator: Issue と PR の行を二段にして');
  });
});
