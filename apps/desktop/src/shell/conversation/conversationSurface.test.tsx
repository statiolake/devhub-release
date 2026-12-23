// @vitest-environment jsdom

/**
 * A GUI Agent's transcript, drawn from fixtures.
 *
 * Every entry kind is drawn from what it carries; a request is drawn from its
 * `choices` and answered with the one pressed; "Copy" copies an answer's
 * Markdown or a block's code through the page's clipboard, says so only once
 * the write lands, and hands a failed write to the page's root; and a
 * streaming answer's code is coloured only once its fence has closed. How the
 * transcript follows its end is `followScroll.test.tsx`.
 */

import type { NotStarted } from "./ConversationSurface";
import { join } from "node:path";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  EMPTY_SESSION,
  entryId,
  pendingId,
  type ConversationEvent,
  type UserEntry,
} from "../../model/conversation";
import {
  draw,
  entry,
  fakeActions,
  installResizeObserver,
  topLevel,
} from "./surface.testKit";
import { GO_ON_LABEL } from "./TranscriptLines";
import { shedMotion } from "../motion.testKit";
import {
  assistant,
  delta,
  noticeEvent,
  opened,
  entryEvent,
  tool,
  toolRequest,
  foldedTranscript,
  turnEnd,
  user,
} from "./transcripts.fixture";
import type { Stopped } from "../components/shell/AgentStopped";
import { COPIED_SHOWN_MS, COPY_DETAIL_LABEL } from "../../model/noticeWords";
import { readSheet } from "../../../test/sheet";

beforeAll(installResizeObserver);

/** A call's status glyph, at its row's end. */
function mark(id: string): HTMLElement {
  return entry(id).querySelector<HTMLElement>(".mac-status")!;
}

/** The words before the glyph at a call's row's end, if it has any. */
function status(id: string): HTMLElement | null {
  return entry(id).querySelector<HTMLElement>(
    ".conversation-tool-summary .conversation-tool-status",
  );
}

afterEach(() => {
  cleanup();
  shedMotion();
  vi.useRealTimers();
});

describe("every entry kind", () => {
  it("draws a person's message and a template's, and says which is which", () => {
    draw(
      foldedTranscript([
        entryEvent(user("u1", "fix the\nbuild")),
        entryEvent(user("u2", "review the diff", "injection")),
      ]),
    );
    expect(entry("u1")).toHaveTextContent("fix the build");
    expect(entry("u1")).not.toHaveTextContent("テンプレートから送信");
    expect(entry("u2")).toHaveTextContent("テンプレートから送信");
  });

  it("labels a message by who had it sent, a devhub command's not as a template's", () => {
    draw(
      foldedTranscript([
        entryEvent(user("c1", "pick up %3", "command")),
        entryEvent(user("r1", "fix these comments", "review")),
      ]),
    );
    expect(entry("c1")).toHaveTextContent("devhub コマンドで送信");
    expect(entry("c1")).not.toHaveTextContent("テンプレートから送信");
    expect(entry("r1")).toHaveTextContent("レビュータブから送信");
  });

  it("draws the message DevHub sent after a usage limit as the person's, saying so", () => {
    draw(
      foldedTranscript([
        entryEvent(user("u1", "go")),
        entryEvent(user("u2", "続けて", "after-limit")),
      ]),
    );
    expect(entry("u2").querySelector(".conversation-user")).toHaveTextContent(
      "上限のリセット後に自動送信続けて",
    );
    expect(entry("u1")).not.toHaveTextContent("Sent automatically");
  });

  it("draws a message the Agent was given that the person did not send apart from theirs, folded when long", () => {
    const long = Array.from({ length: 12 }, (_, at) => `line ${at + 1}`).join(
      "\n",
    );
    draw(
      foldedTranscript([
        entryEvent(user("u1", "fix the build")),
        entryEvent(user("o1", "A note from another session.", "other")),
        entryEvent(user("o2", long, "other")),
      ]),
    );
    expect(entry("u1").querySelector(".conversation-user")).not.toBeNull();
    for (const id of ["o1", "o2"]) {
      expect(entry(id).querySelector(".conversation-user")).toBeNull();
      expect(entry(id).querySelector(".conversation-other")).toHaveTextContent(
        "エージェントへのメッセージ（あなたからではない）",
      );
    }
    expect(entry("o1")).toHaveTextContent("A note from another session.");
    expect(
      within(entry("o1")).queryByRole("button", { name: "すべて表示" }),
    ).toBeNull();
    const text = () =>
      entry("o2").querySelector(".conversation-other-text")!.textContent;
    const rest = () => entry("o2").querySelector(".conversation-other-rest")!;
    expect(text()).toContain("line 8");
    // Past the fold, hidden rather than left out: Cmd+F still reaches it.
    expect(rest()).toHaveTextContent("line 9");
    expect(rest()).not.toBeVisible();
    fireEvent.click(
      within(entry("o2")).getByRole("button", { name: "すべて表示" }),
    );
    expect(rest()).toBeVisible();
    expect(text()).toContain("line 12");
    expect(
      within(entry("o2")).getByRole("button", { name: "折りたたむ" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("draws an answer's Markdown: headings, lists, tables, links, inline code, no raw HTML", () => {
    draw(
      foldedTranscript([
        entryEvent(
          assistant(
            "a1",
            [
              "## Result",
              "- one\n- two",
              "| a | b |\n|---|--:|\n| 1 | 2 |",
              "See [the docs](https://example.com/docs) and `npm test`.",
              "<script>alert(1)</script><b>bold?</b>",
              "- [x] done\n- [ ] not yet",
              "~~gone~~",
            ].join("\n\n"),
          ),
        ),
      ]),
    );
    const answer = entry("a1");
    expect(
      within(answer).getByRole("heading", { level: 2, name: "Result" }),
    ).toBeInTheDocument();
    expect(within(answer).getAllByRole("listitem")).toHaveLength(4);
    const table = within(answer).getByRole("table");
    expect(within(table).getAllByRole("columnheader")).toHaveLength(2);
    expect(within(table).getByRole("cell", { name: "2" })).toHaveStyle({
      textAlign: "right",
    });
    expect(
      within(answer).getByRole("link", { name: "the docs" }),
    ).toHaveAttribute("href", "https://example.com/docs");
    expect(answer.querySelector(":not(pre) > code")).toHaveTextContent(
      "npm test",
    );
    expect(answer.querySelector("script, b")).toBeNull();
    expect(within(answer).getAllByRole("checkbox")).toHaveLength(2);
    expect(answer.querySelector("del")).toHaveTextContent("gone");
  });

  it("opens a link through the page, not in the view", () => {
    const { actions } = draw(
      foldedTranscript([
        entryEvent(assistant("a1", "[docs](https://example.com/x)")),
      ]),
    );
    const link = screen.getByRole("link", { name: "docs" });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(actions.openLink).toHaveBeenCalledWith("https://example.com/x");
  });

  it("Alt added to the click glances: the page over the conversation's own pane, not the ordinary open", () => {
    const { actions } = draw(
      foldedTranscript([
        entryEvent(assistant("a1", "[docs](https://example.com/x)")),
      ]),
    );
    const link = screen.getByRole("link", { name: "docs" });
    link.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        altKey: true,
      }),
    );
    expect(actions.glanceLink).toHaveBeenCalledWith("https://example.com/x");
    expect(actions.openLink).not.toHaveBeenCalled();
  });

  it("opens a Markdown link to a file in the editor, not the browser", async () => {
    const actions = fakeActions({
      resolvePaths: vi.fn(
        (_cwd: string | undefined, paths: readonly string[]) =>
          Promise.resolve(paths.map((path) => `/work/${path}`)),
      ),
    });
    draw(
      foldedTranscript([
        { type: "session", session: { ...EMPTY_SESSION, cwd: "/work" } },
        entryEvent(assistant("a1", "See [a.ts](src/a.ts#L12).")),
      ]),
      actions,
    );
    // A link once main has found the file.
    fireEvent.click(await screen.findByRole("link", { name: "a.ts" }));
    await vi.waitFor(() =>
      expect(actions.openFile).toHaveBeenCalledWith("/work/src/a.ts", {
        kind: "line",
        line: 12,
        column: 1,
      }),
    );
    expect(actions.openLink).not.toHaveBeenCalled();
  });

  it("draws no fold for thinking that came with no text", () => {
    draw(
      foldedTranscript([
        entryEvent(
          assistant("a1", [
            { kind: "thinking", text: "" },
            { kind: "text", markdown: "The answer." },
          ]),
        ),
      ]),
    );
    expect(entry("a1").querySelector(".conversation-thinking")).toBeNull();
    expect(entry("a1")).toHaveTextContent("The answer.");
  });

  it("folds thinking and draws a plan with each step's state", () => {
    draw(
      foldedTranscript([
        entryEvent(
          assistant("a1", [
            { kind: "thinking", text: "weighing it up" },
            {
              kind: "plan",
              steps: [
                { text: "read", status: "completed" },
                { text: "write", status: "in_progress" },
                { text: "test", status: "pending" },
              ],
            },
          ]),
        ),
      ]),
    );
    const thinking = entry("a1").querySelector("details.conversation-thinking");
    expect(thinking).not.toHaveAttribute("open");
    expect(thinking).toHaveTextContent("weighing it up");
    const steps = entry("a1").querySelectorAll(".conversation-checklist > li");
    expect([...steps].map((step) => step.getAttribute("data-status"))).toEqual([
      "completed",
      "in_progress",
      "pending",
    ]);
  });

  it("says a thought is still being had while its answer streams, and was had once it has not", () => {
    const thinking = (streaming: boolean) =>
      foldedTranscript([
        entryEvent(
          assistant("a1", [{ kind: "thinking", text: "weighing it up" }], {
            streaming,
          }),
        ),
      ]);
    const { redraw } = draw(thinking(true));
    const summary = () =>
      entry("a1").querySelector(".conversation-thinking > summary");
    expect(summary()).toHaveTextContent("思考中…");
    redraw(thinking(false));
    expect(summary()).toHaveTextContent("思考");
  });

  it("says what the pane is for until the first entry, and nothing of it after", () => {
    const { redraw } = draw(foldedTranscript([]));
    expect(
      screen.getByText("エージェントに何をさせますか？"),
    ).toBeInTheDocument();
    redraw(foldedTranscript([entryEvent(user("u1", "fix the build"))]));
    expect(screen.queryByText("エージェントに何をさせますか？")).toBeNull();
  });

  it("says the past is being read, never what the pane is for, until the reader says it is all there", () => {
    const reading = (restoring: boolean, ...events: ConversationEvent[]) =>
      foldedTranscript([{ type: "restoring", restoring }, ...events]);
    const { redraw } = draw(reading(true));
    expect(screen.queryByText("エージェントに何をさせますか？")).toBeNull();
    // In the middle of the transcript's place, while nothing else is there.
    const wait = () =>
      screen.getByText("会話を読み込み中…").closest(".mac-wait");
    expect(wait()!.parentElement).toHaveClass("conversation-scroll");
    // Part of the past is drawn: still said, once, at the transcript's end.
    redraw(reading(true, entryEvent(user("u1", "fix the build"))));
    expect(wait()!.parentElement).toHaveClass("conversation-activity-slot");
    // All of it: the wait is over.
    redraw(reading(false, entryEvent(user("u1", "fix the build"))));
    expect(screen.queryByText("会話を読み込み中…")).toBeNull();
  });

  it("draws a tool call folded, with its input and each kind of output inside", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Bash: npm test", {
            input: { command: "npm test" },
            output: [
              {
                kind: "command",
                exitCode: 1,
                output: "1 failed",
                stderr: undefined,
                interrupted: false,
              },
            ],
            status: "failed",
          }),
        ),
        entryEvent(
          tool("t2", "Read: README.md", {
            output: [{ kind: "text", text: "# Title" }],
          }),
        ),
        entryEvent(
          tool("t3", "Edit: src/x.ts", {
            change: [
              {
                path: "src/x.ts",
                unifiedDiff: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
              },
            ],
          }),
        ),
        entryEvent(tool("t4", "Bash: sleep 100", { status: "running" })),
      ]),
    );
    const bash = entry("t1").querySelector("details.conversation-tool")!;
    expect(bash).not.toHaveAttribute("open");
    expect(bash.querySelector("summary")).toHaveTextContent("Bash: npm test");
    // The glyph says Failed; the words at the right only what it cannot.
    expect(mark("t1")).toHaveAccessibleName("失敗");
    expect(status("t1")).toHaveTextContent("終了コード 1");
    expect(bash.querySelector("summary")).not.toHaveTextContent("失敗");
    expect(bash).toHaveTextContent('"command": "npm test"');
    expect(bash).toHaveTextContent("1 failed");
    expect(bash).toHaveTextContent("終了コード 1");
    expect(entry("t2")).toHaveTextContent("# Title");
    // A plain Done or Running is the glyph alone, named for who cannot see it.
    expect(mark("t2")).toHaveAccessibleName("完了");
    expect(mark("t2")).toHaveAttribute("title", "完了");
    expect(status("t2")).toBeNull();
    expect(mark("t4")).toHaveAccessibleName("処理中");
    expect(status("t4")).toBeNull();
    const lines = entry("t3").querySelectorAll(".conversation-diff-line");
    expect([...lines].map((line) => line.getAttribute("data-line"))).toEqual([
      "hunk",
      "remove",
      "add",
    ]);
    expect(entry("t3")).toHaveTextContent("src/x.ts");
    expect(entry("t4").querySelector("summary")).not.toHaveTextContent(
      "処理中",
    );
  });

  it("draws what a call gave back part by part: stderr apart, an interruption, output saved to a file, a tool it loaded", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Bash: make", {
            output: [
              {
                kind: "command",
                exitCode: undefined,
                output: "built",
                stderr: "warning: old",
                interrupted: true,
              },
            ],
          }),
        ),
        entryEvent(
          tool("t2", "Bash: cat big.log", {
            output: [
              {
                kind: "persisted",
                note: "Output too large (60KB). Full output saved to: /tmp/x.txt",
                path: "/tmp/x.txt",
                preview: "line 1",
              },
            ],
          }),
        ),
        entryEvent(
          tool("t3", "ToolSearch: browser", {
            output: [{ kind: "reference", name: "mcp__browser__click" }],
          }),
        ),
      ]),
    );
    const stderr = entry("t1").querySelector('[data-stream="stderr"]');
    expect(stderr).toHaveTextContent("warning: old");
    expect(entry("t1")).toHaveTextContent("標準エラー出力");
    expect(entry("t1")).toHaveTextContent("中断");
    expect(entry("t1")).not.toHaveTextContent("終了コード");
    expect(entry("t2").querySelector("[data-persisted]")).toHaveTextContent(
      "Full output saved to: /tmp/x.txt",
    );
    expect(entry("t2")).toHaveTextContent("line 1");
    expect(entry("t3")).toHaveTextContent(
      "ツール mcp__browser__click を読み込み",
    );
  });

  it("draws the images a call gave back on the call, unfolded, and one it cannot open by name", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "mcp__browser__screenshot", {
            output: [
              { kind: "text", text: "Captured." },
              {
                kind: "image",
                image: {
                  mediaType: "image/png",
                  source: { kind: "data", base64: "AAAA" },
                  label: "image",
                },
              },
              {
                kind: "image",
                image: {
                  mediaType: "image/*",
                  source: { kind: "file", path: "/work/shot.png" },
                  label: "/work/shot.png",
                },
              },
            ],
          }),
        ),
      ]),
    );
    const strip = entry("t1").querySelector(
      ":scope .conversation-tool-entry > .conversation-readable .conversation-images",
    )!;
    expect(strip).not.toBeNull();
    expect(strip.closest("details.conversation-tool")).toBeNull();
    expect(strip.querySelector("img")).toHaveAttribute(
      "src",
      "data:image/png;base64,AAAA",
    );
    expect(strip).toHaveTextContent("ここには表示しない画像: /work/shot.png");
    // Drawn once: not again inside the folded output.
    expect(
      entry("t1").querySelectorAll("details.conversation-tool img"),
    ).toHaveLength(0);
  });

  it("marks a call that ran outside the sandbox quietly, with a word on hover, and no other call", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Bash: brew install jq", {
            input: {
              command: "brew install jq",
              dangerouslyDisableSandbox: true,
            },
            outsideSandbox: true,
          }),
        ),
        entryEvent(tool("t2", "Bash: ls")),
      ]),
    );
    const off = entry("t1").querySelector(".conversation-tool-entry")!;
    expect(off).toHaveAttribute("data-sandbox", "off");
    expect(
      off.querySelector('[title="サンドボックス外で実行"]'),
    ).not.toBeNull();
    expect(
      entry("t2").querySelector(".conversation-tool-entry"),
    ).not.toHaveAttribute("data-sandbox");
  });

  it("draws a slash command as one compact line with what it printed, not as a message", () => {
    draw(
      foldedTranscript([
        entryEvent({
          kind: "command",
          id: entryId("c1"),
          parent: null,
          line: "/model sonnet",
          output: "Set model to sonnet",
          failed: false,
        }),
        entryEvent({
          kind: "command",
          id: entryId("c2"),
          parent: null,
          line: "/nope",
          output: "Unknown command: /nope",
          failed: true,
        }),
      ]),
    );
    expect(entry("c1").querySelector(".conversation-user")).toBeNull();
    expect(
      entry("c1").querySelector(".conversation-command-line"),
    ).toHaveTextContent("/model sonnet");
    expect(entry("c1")).toHaveTextContent("Set model to sonnet");
    expect(entry("c2").querySelector(".conversation-command")).toHaveAttribute(
      "data-failed",
    );
  });

  it("draws a plan as a checklist, the latest one unfolded and the earlier ones only in their calls", () => {
    const steps = (done: number) =>
      ["Read", "Fix", "Test"].map((text, index) => ({
        text,
        status:
          index < done
            ? ("completed" as const)
            : index === done
              ? ("in_progress" as const)
              : ("pending" as const),
      }));
    draw(
      foldedTranscript([
        entryEvent(assistant("a1", [{ kind: "plan", steps: steps(2) }])),
        entryEvent(tool("t1", "TodoWrite: 0 of 3 done", { plan: steps(0) })),
        entryEvent(tool("t2", "TodoWrite: 1 of 3 done", { plan: steps(1) })),
      ]),
    );
    const outside = (id: string) =>
      entry(id).querySelector(
        ":scope .conversation-tool-entry > .conversation-readable .conversation-checklist",
      );
    expect(outside("t1")).toBeNull();
    const latest = outside("t2")!;
    expect(
      [...latest.querySelectorAll("li")].map((item) => [
        item.textContent,
        item.getAttribute("data-status"),
      ]),
    ).toEqual([
      ["Read", "completed"],
      ["Fix", "in_progress"],
      ["Test", "pending"],
    ]);
    expect(
      entry("a1").querySelector(
        ".conversation-checklist li[data-status='in_progress']",
      ),
    ).toHaveTextContent("Test");
  });

  it("draws a compaction as a divider saying how it came about", () => {
    draw(
      foldedTranscript([
        entryEvent({
          kind: "compaction",
          id: entryId("c1"),
          parent: null,
          trigger: "auto",
          preTokens: 150000,
          postTokens: undefined,
        }),
      ]),
    );
    const divider = entry("c1").querySelector(".conversation-compaction");
    expect(divider).toHaveAttribute("role", "separator");
    expect(divider).toHaveTextContent(
      "会話を Compact しました · 自動 · 150k トークンから",
    );
  });

  it("draws a compaction under way as a line at the end, which the divider replaces once it is done", () => {
    const running: ConversationEvent = {
      type: "state",
      state: { phase: "ready", turn: "running" },
    };
    const compacting = foldedTranscript([
      running,
      { type: "compacting", compacting: true },
    ]);
    const { redraw } = draw(compacting);
    const line = entry("compacting").querySelector(".conversation-compaction");
    expect(line).toHaveAttribute("role", "status");
    expect(line).toHaveTextContent("会話を Compact 中…");
    redraw(
      foldedTranscript([
        running,
        { type: "compacting", compacting: true },
        { type: "compacting", compacting: false },
        entryEvent({
          kind: "compaction",
          id: entryId("c1"),
          parent: null,
          trigger: "manual",
          preTokens: 90000,
          postTokens: 12000,
        }),
      ]),
    );
    expect(document.querySelector('[data-entry-id="compacting"]')).toBeNull();
    expect(entry("c1")).toHaveTextContent(
      "会話を Compact しました · 手動 · 90k トークンから 12k トークンへ",
    );
  });

  it("says a teammate waiting between tasks is idle", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Agent: research", {
            spawns: {
              label: "researcher",
              prompt: "look into it",
              model: undefined,
              state: "idle",
              takesMessages: false,
            },
          }),
        ),
      ]),
    );
    expect(mark("t1")).toHaveAccessibleName("待機");
    expect(status("t1")).toHaveTextContent("待機");
  });

  it("draws the images a person's message carried under its words", () => {
    draw(
      foldedTranscript([
        entryEvent({
          ...(user("u1", "what is this?") as UserEntry),
          images: [
            {
              mediaType: "image/jpeg",
              source: { kind: "data", base64: "BBBB" },
              label: "photo.jpg",
            },
          ],
        }),
      ]),
    );
    expect(entry("u1")).toHaveTextContent("what is this?");
    expect(entry("u1").querySelector("img")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64,BBBB",
    );
  });

  it("draws a message being sent at once, at the end, quietly, and its echo in the same place without a second bubble", () => {
    const said = entryEvent(user("u1", "fix the build"));
    const { redraw } = draw({
      ...foldedTranscript([said]),
      sending: [
        { id: "sent:2", text: "and the tests", images: [], origin: "person" },
      ],
    });
    const bubbles = () =>
      topLevel().filter((each) => each.dataset.kind === "user");
    expect(bubbles().map((each) => each.textContent)).toEqual([
      expect.stringContaining("fix the build"),
      "and the tests",
    ]);
    expect(bubbles()[1]).toHaveAttribute("data-sending");
    expect(bubbles()[0]).not.toHaveAttribute("data-sending");
    redraw(foldedTranscript([said, entryEvent(user("u2", "and the tests"))]));
    expect(bubbles()).toHaveLength(2);
    expect(bubbles()[1]).toHaveTextContent("and the tests");
    expect(bubbles()[1]).not.toHaveAttribute("data-sending");
  });

  it("draws a message on its way to the CLI where it will land, and one that waits at the very end", () => {
    const held = (id: string, text: string, sending: boolean) => ({
      id: pendingId(id),
      text,
      images: [],
      state: sending
        ? {
            kind: "going" as const,
            writing: false,
            from: { kind: "waiting" as const },
          }
        : { kind: "waiting" as const },
    });
    draw(
      foldedTranscript([
        {
          type: "pending",
          pending: [
            held("held:1", "going", true),
            held("held:2", "waiting", false),
          ],
        },
      ]),
    );
    const going = entry("sending:held:1");
    expect(going).toHaveAttribute("data-sending");
    expect(going).toHaveTextContent("going");
    const waiting = screen.getByRole("list", { name: "送信待ち" });
    expect(waiting).toHaveTextContent("waiting");
    expect(waiting).not.toHaveTextContent("going");
    expect(
      going.compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // A conversation with a message on its way is not an empty one.
    expect(document.querySelector(".conversation-empty")).toBeNull();
  });

  it("draws a background task's end as one quiet line on the call that started it", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Bash: npm test", {
            background: { state: "succeeded", summary: "npm test finished" },
          }),
        ),
        entryEvent(tool("t2", "Bash: ls")),
      ]),
    );
    const line = entry("t1").querySelector(".conversation-tool-background")!;
    expect(line).toHaveAttribute("data-state", "succeeded");
    expect(line).toHaveTextContent(/^npm test finished$/);
    // How it ended is the call's own glyph: the call stands for its task.
    expect(mark("t1")).toHaveAccessibleName("完了");
    expect(status("t1")).toBeNull();
    // Outside the call's fold, so it shows without opening the call.
    expect(line.closest("details")).toBeNull();
    expect(
      entry("t2").querySelector(".conversation-tool-background"),
    ).toBeNull();
    expect(document.querySelector(".conversation-notice")).toBeNull();
  });

  it("says on a call that the CLI's own permission check refused it, with its words folded", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Bash: git push", {
            status: "denied",
            denial: {
              summary: "Denied by auto mode: Modify Shared Resources",
              detail:
                "The classifier judged that this changes a shared resource.",
            },
          }),
        ),
        entryEvent(tool("t2", "Bash: ls")),
      ]),
    );
    const line = entry("t1").querySelector(".conversation-tool-denial")!;
    expect(line.tagName).toBe("DETAILS");
    expect(line).not.toHaveAttribute("open");
    expect(line.querySelector("summary")).toHaveTextContent(
      /^Denied by auto mode: Modify Shared Resources$/,
    );
    expect(line).toHaveTextContent("changes a shared resource");
    // On the call, outside its fold.
    expect(line.closest("details.conversation-tool")).toBeNull();
    expect(mark("t1")).toHaveAccessibleName("拒否");
    expect(entry("t2").querySelector(".conversation-tool-denial")).toBeNull();
  });

  it("draws a call whose task still runs in the background as running, and says it is in the background", () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Bash: npm run watch", {
            background: { state: "running", summary: undefined },
          }),
        ),
        entryEvent(
          tool("t2", "Agent: survey", {
            spawns: {
              label: "survey",
              prompt: "look",
              model: undefined,
              state: "running",
              takesMessages: false,
            },
          }),
        ),
      ]),
    );
    for (const id of ["t1", "t2"]) {
      expect(mark(id)).toHaveAccessibleName("処理中");
      expect(status(id)).toHaveTextContent("バックグラウンド");
    }
    expect(
      entry("t1").querySelector(".conversation-tool-background"),
    ).toBeNull();
  });

  it("nests a subagent's entries under its call: open while it runs, closed once it is done", () => {
    const running = foldedTranscript([
      entryEvent(
        tool("task", "Task: explore", {
          name: "タスク",
          status: "running",
          spawns: {
            label: "Explore",
            prompt: "list src/",
            model: "example-model",
            state: "running",
            takesMessages: false,
          },
        }),
      ),
      entryEvent(tool("inner", "Bash: ls", { parent: "task" })),
      entryEvent(
        assistant("inner-answer", "three modules", { parent: "task" }),
      ),
      entryEvent(
        tool("deep", "Task: deeper", {
          parent: "task",
          spawns: {
            label: "Deeper",
            prompt: "",
            model: undefined,
            state: "running",
            takesMessages: false,
          },
        }),
      ),
      entryEvent(assistant("deepest", "found it", { parent: "deep" })),
    ]);
    const { redraw } = draw(running);
    const subagent = entry("task").querySelector<HTMLDetailsElement>(
      "details.conversation-subagent",
    )!;
    expect(subagent.open).toBe(true);
    expect(subagent.querySelector("summary")).toHaveTextContent(
      /Explore.*example-model/,
    );
    // The children are inside the subagent, not beside it at the top level.
    expect(subagent).toContainElement(entry("inner"));
    expect(subagent).toContainElement(entry("inner-answer"));
    expect(entry("deep")).toContainElement(entry("deepest"));
    expect(
      topLevel().map((child) => child.getAttribute("data-entry-id")),
    ).toEqual(["task"]);

    redraw(
      foldedTranscript([
        entryEvent(
          tool("task", "Task: explore", {
            name: "タスク",
            spawns: {
              label: "Explore",
              prompt: "list src/",
              model: "example-model",
              state: "succeeded",
              takesMessages: false,
            },
          }),
        ),
        entryEvent(tool("inner", "Bash: ls", { parent: "task" })),
      ]),
    );
    expect(
      entry("task").querySelector<HTMLDetailsElement>(
        "details.conversation-subagent",
      )!.open,
    ).toBe(false);
  });

  it("keeps a subagent the way the person left it once they have toggled it", () => {
    const spawns = {
      label: "Explore",
      prompt: "",
      model: undefined,
      state: "running" as const,
      takesMessages: false,
    };
    const { redraw } = draw(
      foldedTranscript([
        entryEvent(tool("task", "タスク", { status: "running", spawns })),
      ]),
    );
    const subagent = () =>
      entry("task").querySelector<HTMLDetailsElement>(
        "details.conversation-subagent",
      )!;
    // The person closes it while it is still running.
    subagent().open = false;
    fireEvent(subagent(), new Event("toggle"));
    redraw(
      foldedTranscript([
        entryEvent(
          tool("task", "タスク", { spawns: { ...spawns, state: "succeeded" } }),
        ),
      ]),
    );
    expect(subagent().open).toBe(false);
    subagent().open = true;
    fireEvent(subagent(), new Event("toggle"));
    redraw(
      foldedTranscript([
        entryEvent(
          tool("task", "タスク", { spawns: { ...spawns, state: "succeeded" } }),
        ),
        entryEvent(assistant("late", "more", { parent: "task" })),
      ]),
    );
    expect(subagent().open).toBe(true);
  });

  it("draws what the agent told the person under the notice's sentence, as it came", () => {
    const said =
      "You've hit your usage limit.\n  Try again at 3:00 PM (https://example.test/usage).";
    draw(
      foldedTranscript([
        entryEvent(
          noticeEvent(
            "n1",
            "Codex でエラーが起きました。",
            "error",
            'codex reported an error\n\n{\n  "code": "usage_limit"\n}',
            said,
          ),
        ),
        entryEvent(noticeEvent("n2", "API へのリクエストを再試行しています。")),
      ]),
    );
    const quoted = entry("n1").querySelector(".conversation-notice-quoted");
    expect(quoted?.tagName).toBe("BLOCKQUOTE");
    expect(quoted?.textContent).toBe(said);
    expect(entry("n1")).not.toHaveTextContent("usage_limit");
    expect(entry("n2").querySelector(".conversation-notice-quoted")).toBeNull();
  });

  it("draws a notice at its level; what the program said of it is never drawn, only copied by 「詳細をコピー」", async () => {
    const detail = 'claude printed a "foo" event\n\n{\n  "type": "foo"\n}';
    const { actions } = draw(
      foldedTranscript([
        entryEvent(noticeEvent("n1", "API へのリクエストを再試行しています。")),
        entryEvent(
          noticeEvent(
            "n2",
            "読み取れない知らせが届きました。",
            "warning",
            detail,
          ),
        ),
        entryEvent(
          noticeEvent("n3", "API がリクエストを拒否しました。", "error"),
        ),
      ]),
    );
    expect(entry("n1").firstElementChild).toHaveAttribute("data-level", "info");
    // A notice with no detail offers nothing to copy.
    expect(within(entry("n1")).queryByRole("button")).toBeNull();
    expect(entry("n2")).not.toHaveTextContent("foo");
    expect(entry("n2").querySelector("details")).toBeNull();
    const copy = within(entry("n2")).getByRole("button", {
      name: COPY_DETAIL_LABEL,
    });
    expect(copy).toHaveClass("mac-button");
    fireEvent.click(copy);
    expect(actions.writeClipboard).toHaveBeenCalledWith(detail);
    expect(
      await within(entry("n2")).findByRole("button", {
        name: "コピーしました",
      }),
    ).toBe(copy);
    expect(within(entry("n3")).getByRole("alert")).toHaveTextContent(
      "API がリクエストを拒否しました。",
    );
  });

  it("draws nothing for a completed turn, and how and why a turn that did not complete ended", () => {
    draw(
      foldedTranscript([
        entryEvent(turnEnd("e1")),
        entryEvent(
          turnEnd("e2", "failed", {
            detail: "The API refused the request.",
            durationMs: 65_000,
          }),
        ),
      ]),
    );
    expect(document.querySelector('[data-entry-id="e1"]')).toBeNull();
    expect(within(entry("e2")).getByRole("separator")).toHaveAttribute(
      "data-outcome",
      "failed",
    );
    expect(entry("e2")).toHaveTextContent(
      /^ターンが失敗The API refused the request\.続ける$/u,
    );
  });

  it("offers to go on from the turn it stands at, cut or failed, past what is typed", async () => {
    const cut = turnEnd("x", "interrupted", { stopped: { kind: "cut" } });
    const failed = turnEnd("e1", "failed");
    const { actions, unmount } = draw(foldedTranscript([entryEvent(failed)]));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "half a line" },
    });
    fireEvent.click(screen.getByRole("button", { name: GO_ON_LABEL }));
    await waitFor(() =>
      expect(actions.send).toHaveBeenCalledWith(
        "続けてください。",
        [],
        expect.objectContaining({ words: "half a line" }),
      ),
    );
    expect(screen.getByRole("textbox")).toHaveValue("half a line");
    unmount();
    const offered = (...entries: Parameters<typeof entryEvent>[0][]) => {
      const { unmount: gone } = draw(
        foldedTranscript(entries.map((one) => entryEvent(one))),
      );
      const there = screen.queryByRole("button", { name: GO_ON_LABEL });
      gone();
      return there !== null;
    };
    expect(offered(cut)).toBe(true);
    expect(offered(turnEnd("e1", "interrupted"))).toBe(false);
    expect(offered(failed, turnEnd("e2"))).toBe(false);
  });

  it("says when DevHub goes on by itself from the limit the turn stopped at", () => {
    const at = new Date(2026, 6, 20, 16, 50).getTime();
    vi.useFakeTimers({ toFake: ["Date"], now: at - 60_000 });
    try {
      draw(
        foldedTranscript([
          entryEvent(turnEnd("e1", "failed", { detail: "Limit reached." })),
          { type: "limit-resume", resume: { kind: "scheduled", at } },
        ]),
      );
      expect(entry("e1")).toHaveTextContent(
        `ターンが失敗Limit reached.使用上限に到達 — 16:50 に再開${GO_ON_LABEL}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("says a failed turn's message in words, the provider's reply kept for copying", async () => {
    const detail =
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
    const { actions } = draw(
      foldedTranscript([entryEvent(turnEnd("e1", "failed", { detail }))]),
    );
    expect(entry("e1")).toHaveTextContent(
      `ターンが失敗API Error: 529 Overloaded${GO_ON_LABEL}${COPY_DETAIL_LABEL}`,
    );
    fireEvent.click(
      within(entry("e1")).getByRole("button", { name: COPY_DETAIL_LABEL }),
    );
    await waitFor(() =>
      expect(actions.writeClipboard).toHaveBeenCalledWith(detail),
    );
  });
});

describe("pending requests", () => {
  it("draws the card under its tool call, one button per choice, and answers with the one pressed", async () => {
    const { actions } = draw(
      foldedTranscript([
        entryEvent(tool("t1", "Bash: npm test", { status: "running" })),
        entryEvent(tool("t2", "Bash: ls")),
        opened(toolRequest("r1", "t1")),
      ]),
    );
    const card = within(entry("t1")).getByRole("group", {
      name: "エージェントが回答を待っている",
    });
    expect(entry("t2").querySelector(".conversation-request")).toBeNull();
    expect(
      within(card)
        .getAllByRole("button")
        .map((button) => [button.textContent, button.title]),
    ).toEqual([
      ["Always allow Bash(npm test:*)", "Always allow Bash(npm test:*)（2）"],
      ["Deny…", "Deny（3）"],
      ["Allow once", "Allow once（1）"],
    ]);
    fireEvent.click(within(card).getByRole("button", { name: "Allow once" }));
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("r1", {
        kind: "choice",
        choiceId: "allow-once",
        text: undefined,
      }),
    );
  });

  it("opens a field for a choice that takes text, and sends what was typed", async () => {
    const { actions } = draw(
      foldedTranscript([
        entryEvent(tool("t1", "Bash: rm -rf build", { status: "running" })),
        opened(toolRequest("r1", "t1")),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Deny…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Deny" }), {
      target: { value: "use the clean script instead" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("r1", {
        kind: "choice",
        choiceId: "deny",
        text: "use the clean script instead",
      }),
    );
  });

  it("draws a request about no tool call after the last entry", () => {
    draw(
      foldedTranscript([
        entryEvent(user("u1", "hi")),
        opened(toolRequest("r1", undefined)),
      ]),
    );
    const last = topLevel().at(-1);
    expect(last).toHaveAttribute("data-entry-id", "request:r1");
    expect(last).toHaveTextContent("Allow once");
  });

  it("answers a question with the options picked and the text typed", async () => {
    const { actions } = draw(
      foldedTranscript([
        opened({
          id: "q1" as never,
          entry: undefined,
          subject: {
            kind: "question",
            questions: [
              {
                id: "lang",
                header: "Language",
                text: "Which language?",
                options: [
                  { label: "TypeScript", description: "", preview: undefined },
                  { label: "Rust", description: "fast", preview: undefined },
                ],
                multiSelect: false,
                allowsOther: false,
              },
              {
                id: "targets",
                header: "Targets",
                text: "Where should it run?",
                options: [
                  { label: "macOS", description: "", preview: undefined },
                  { label: "Linux", description: "", preview: undefined },
                ],
                multiSelect: true,
                allowsOther: true,
              },
            ],
          },
          choices: [],
        }),
      ]),
    );
    fireEvent.click(screen.getByRole("radio", { name: /Rust/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "macOS" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Linux" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Targets: その他" }), {
      target: { value: "FreeBSD" },
    });
    fireEvent.click(screen.getByRole("button", { name: "回答を送信" }));
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("q1", {
        kind: "answers",
        values: { lang: "Rust", targets: ["macOS", "Linux", "FreeBSD"] },
      }),
    );
  });

  it("hands an answer that did not reach the Agent to the page's root, and keeps the card", async () => {
    const refused = new Error("the host did not answer");
    const actions = fakeActions({
      answer: vi.fn(() => Promise.reject(refused)),
    });
    draw(
      foldedTranscript([
        entryEvent(tool("t1", "Bash: npm test", { status: "running" })),
        opened(toolRequest("r1", "t1")),
      ]),
      actions,
    );
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(refused),
    );
    expect(screen.getByRole("button", { name: "Allow once" })).toBeEnabled();
  });
});

describe("copy", () => {
  const ANSWER =
    "Run this:\n\n```ts\nconst answer = 42;\n```\n\nThen **commit**.";

  it("copies an answer's Markdown source, and says Copied for a moment once it has, as an icon and nothing else", async () => {
    // The clock moves only when told to, and the write lands inside `act`,
    // so "Copied" and the timer that takes it back are both in place before
    // the clock moves — whatever the scheduler of a busy machine does.
    vi.useFakeTimers();
    const { actions } = draw(
      foldedTranscript([entryEvent(assistant("a1", ANSWER))]),
    );
    const button = screen.getByRole("button", { name: "回答をコピー" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(actions.writeClipboard).toHaveBeenCalledWith(ANSWER);
    // "Copied" is said to assistive technology and in the tooltip; on screen
    // the icon is a check.
    expect(button).toHaveTextContent("コピーしました");
    expect(button).toHaveAttribute("title", "コピーしました");
    expect(button).toHaveAttribute("data-copied");
    act(() => {
      vi.advanceTimersByTime(COPIED_SHOWN_MS - 1);
    });
    expect(button).toHaveTextContent("コピーしました");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button).toHaveTextContent("");
    expect(button).not.toHaveAttribute("data-copied");
    expect(button).toHaveAttribute("title", "回答をコピー");
    expect(button).toHaveAccessibleName("回答をコピー");
  });

  it("copies an answer of several text blocks as one document", () => {
    const { actions } = draw(
      foldedTranscript([
        entryEvent(
          assistant("a1", [
            { kind: "text", markdown: "first" },
            { kind: "thinking", text: "not this" },
            { kind: "text", markdown: "second" },
          ]),
        ),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "回答をコピー" }));
    expect(actions.writeClipboard).toHaveBeenCalledWith("first\n\nsecond");
  });

  it("has one copy for a turn, of every piece of its answer, on the last", () => {
    const { actions } = draw(
      foldedTranscript([
        entryEvent(assistant("a1", "looking")),
        entryEvent(turnEnd("e1")),
        entryEvent(assistant("a2", "first")),
        entryEvent(assistant("a3", "second")),
      ]),
    );
    const buttons = screen.getAllByRole("button", { name: "回答をコピー" });
    expect(
      buttons.map(
        (one) =>
          one.closest<HTMLElement>("[data-entry-id]")?.dataset["entryId"],
      ),
    ).toEqual(["a1", "a3"]);
    fireEvent.click(buttons[1]!);
    expect(actions.writeClipboard).toHaveBeenCalledWith("first\n\nsecond");
  });

  it("copies a code block's contents and nothing else", () => {
    const { actions } = draw(
      foldedTranscript([entryEvent(assistant("a1", ANSWER))]),
    );
    fireEvent.click(screen.getByRole("button", { name: "コードをコピー" }));
    expect(actions.writeClipboard).toHaveBeenCalledWith("const answer = 42;");
  });

  it("hands a copy that failed to the page's root, and never says Copied", async () => {
    const denied = new Error("the pasteboard refused the write");
    const actions = fakeActions({
      writeClipboard: vi.fn(() => Promise.reject(denied)),
    });
    draw(foldedTranscript([entryEvent(assistant("a1", ANSWER))]), actions);
    const button = screen.getByRole("button", { name: "コードをコピー" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(denied),
    );
    expect(button).not.toHaveTextContent("コピーしました");
    expect(button).not.toHaveAttribute("data-copied");
  });
});

describe("streaming", () => {
  const code = (id: string) =>
    entry(id).querySelectorAll<HTMLPreElement>(".conversation-code pre");

  it("colours a code block once its fence has closed, and not before", async () => {
    let transcript = foldedTranscript([
      entryEvent(
        assistant("a1", "Intro.\n\n```ts\nconst a = 1;\n", { streaming: true }),
      ),
    ]);
    const { redraw } = draw(transcript);
    // Open fence: drawn, plain.
    expect(code("a1")).toHaveLength(1);
    expect(code("a1")[0]).toHaveTextContent("const a = 1;");
    expect(code("a1")[0]).not.toHaveAttribute("data-highlighted");

    transcript = foldedTranscript([
      entryEvent(
        assistant("a1", "Intro.\n\n```ts\nconst a = 1;\n", { streaming: true }),
      ),
      delta("a1", "```\n\nNext:\n\n```python\nx = 1\n"),
    ]);
    redraw(transcript);
    // The first fence closed; the second is still open.
    await waitFor(() =>
      expect(code("a1")[0]).toHaveAttribute("data-highlighted", "true"),
    );
    expect(code("a1")[0]!.querySelector("span[style]")).not.toBeNull();
    expect(code("a1")[1]).toHaveTextContent("x = 1");
    expect(code("a1")[1]).not.toHaveAttribute("data-highlighted");

    // Finished: every block is final, and every block is coloured.
    redraw(
      foldedTranscript([
        entryEvent(
          assistant(
            "a1",
            "Intro.\n\n```ts\nconst a = 1;\n```\n\nNext:\n\n```python\nx = 1\n```",
          ),
        ),
      ]),
    );
    await waitFor(() =>
      expect(code("a1")[1]).toHaveAttribute("data-highlighted", "true"),
    );
    expect(code("a1")[0]).toHaveAttribute("data-highlighted", "true");
    expect(entry("a1").firstElementChild).not.toHaveAttribute("data-streaming");
  });

  it("leaves a block in a language this build does not colour as plain text", async () => {
    draw(
      foldedTranscript([
        entryEvent(assistant("a1", "```cobol\nDISPLAY 'HI'.\n```")),
      ]),
    );
    expect(code("a1")[0]).toHaveTextContent("DISPLAY 'HI'.");
    // Nothing is loading for it; give a coloured block the same time to land.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(code("a1")[0]).not.toHaveAttribute("data-highlighted");
  });
});

describe("size", () => {
  // The conversation is set in the design language's type scale
  // (`docs/design-language.md`, "Type and icons"): no size of its own, in
  // `em` or in pixels, and no weight written as a number.
  const sheet = readSheet(join(__dirname, "conversation.css")).replace(
    /\/\*[\s\S]*?\*\//gu,
    "",
  );

  it("takes every type size and weight from a token", () => {
    const off = [...sheet.matchAll(/font-(size|weight):\s*([^;]+);/gu)]
      .map((found) => found[2]!)
      .filter(
        (value) =>
          value !== "inherit" &&
          !/^var\(--(text|weight)-[a-z]+\)$/u.test(value),
      );
    expect(off).toEqual([]);
  });

  it("sets its prose at the body size on the body's leading", () => {
    const surface = /\.conversation-surface \{([^}]*)\}/u.exec(sheet)?.[1];
    expect(surface).toContain("font-size: var(--text-body);");
    expect(surface).toContain("line-height: var(--leading);");
  });
});

/** The composer's own wait, for its profiles, is over. */
const profilesRead = () => act(async () => {});

describe("a conversation that could not be read", () => {
  const unread = (events: Parameters<typeof foldedTranscript>[0]) => {
    const again = vi.fn();
    draw(
      foldedTranscript(events),
      fakeActions(),
      false,
      "",
      undefined,
      undefined,
      {
        reason: "the machine did not answer",
        again,
      },
    );
    return again;
  };

  it("says why where it was waited for, and reads it again when asked", async () => {
    const again = unread([{ type: "restoring", restoring: true }]);
    await profilesRead();
    const said = screen.getByRole("alert");
    expect(said).toHaveTextContent("会話を読み込めませんでした");
    expect(said).toHaveTextContent("the machine did not answer");
    expect(said.closest(".conversation-transcript")).toBeNull();
    expect(document.querySelector(".mac-wait")).toBeNull();
    expect(document.querySelector(".conversation-empty")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(again).toHaveBeenCalledOnce();
  });

  it("says it at the end of what is drawn, which no longer follows the Agent", () => {
    unread([entryEvent(user("u1", "hello"))]);
    expect(
      screen.getByRole("alert").closest(".conversation-transcript"),
    ).not.toBeNull();
    expect(entry("u1")).toHaveTextContent("hello");
  });
});

describe("an Agent whose CLI takes no more input", () => {
  const broken = (
    events: Parameters<typeof foldedTranscript>[0],
    around: { readonly stopped?: Stopped },
  ) =>
    draw(
      foldedTranscript([
        ...events,
        {
          type: "state",
          state: {
            phase: "broken",
            failure: { code: "not_signed_in", detail: "Please run /login" },
          },
        },
      ]),
      fakeActions(),
      false,
      "",
      undefined,
      undefined,
      undefined,
      around,
    );
  const stopped: Stopped = {
    summary: "認証に失敗しました",
    detail: "Please run /login",
    remedies: [{ remedy: "restart", label: "再試行" }],
    answer: () => undefined,
  };

  it("says why where it asked what to do, the way on under the keys", () => {
    broken([], { stopped });
    expect(screen.getByRole("alert")).toHaveTextContent("Please run /login");
    expect(document.querySelector(".conversation-empty")).toBeNull();
    expect(screen.getByRole("button", { name: "再試行" })).toHaveAttribute(
      "data-focus-home",
      "answer",
    );
  });

  it("says it at the end of what was said", () => {
    broken([entryEvent(user("u1", "hello"))], { stopped });
    expect(
      screen.getByRole("alert").closest(".conversation-transcript"),
    ).not.toBeNull();
  });

  it("asks for nothing while why is still to come", () => {
    broken([], {});
    expect(document.querySelector(".conversation-empty")).toBeNull();
  });
});

describe("an Agent that has not started", () => {
  const unstarted = (
    notStarted: NotStarted,
    around: { readonly stopped?: Stopped } = {},
  ) =>
    draw(
      foldedTranscript([{ type: "state", state: { phase: "connecting" } }]),
      fakeActions(),
      false,
      "",
      undefined,
      notStarted,
      undefined,
      around,
    );

  it("says what its launch waits for where its conversation will be, and takes words", () => {
    unstarted({ wait: "Codex を起動中…" });
    expect(screen.getByText("Codex を起動中…")).toBeInTheDocument();
    expect(document.querySelector(".conversation-empty")).toBeNull();
    expect(screen.getByRole("textbox")).toBeEnabled();
  });

  it("draws a conversation known to be empty with its page, the wait in its room", () => {
    unstarted({ wait: "Codex を起動中…", blank: true });
    expect(document.querySelector(".conversation-empty")).toHaveTextContent(
      "エージェントに何をさせますか？",
    );
    expect(
      document.querySelector(".conversation-empty-wait"),
    ).toHaveTextContent("Codex を起動中…");
  });

  it("says why its launch failed for as long as it has, with the notice's answers, and leaves the keys to the composer", async () => {
    const answer = vi.fn();
    unstarted(
      {},
      {
        stopped: {
          summary: "起動できませんでした",
          detail: "the command was not found",
          remedies: [
            { remedy: "start_again", label: "再試行" },
            { remedy: "close", label: "エージェントを閉じる" },
          ],
          answer,
        },
      },
    );
    await profilesRead();
    const said = screen.getByRole("alert");
    expect(said).toHaveTextContent("起動できませんでした");
    expect(said).toHaveTextContent("the command was not found");
    expect(said.querySelector("[data-focus-home]")).toBeNull();
    expect(screen.getByRole("textbox")).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    fireEvent.click(
      screen.getByRole("button", { name: "エージェントを閉じる" }),
    );
    expect(answer.mock.calls).toEqual([["start_again"], ["close"]]);
  });

  it("draws neither a wait nor an empty conversation once its launch failed", async () => {
    unstarted({});
    await profilesRead();
    expect(document.querySelector(".mac-wait")).toBeNull();
    expect(document.querySelector(".conversation-empty")).toBeNull();
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      expect.stringContaining("再試行"),
    );
  });
});
