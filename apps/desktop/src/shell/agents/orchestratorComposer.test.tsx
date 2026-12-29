// @vitest-environment jsdom

/**
 * The one composer under what is asked and at a task's foot: the answer, its
 * options and pictures, and the instruction.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { lessMotion } from "../motion.testKit";
import { anAgentId } from "../../model/ids.testKit";
import { taskId, troubleId } from "../../model/orchestrationIds";
import { regrouped, tasksIn } from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";
import { draftHere } from "../draftBook";
import { memory } from "./orchestratorMemory";
import { askingTask, questionWire } from "./task.fixture";
import {
  BOARD,
  LOCAL,
  NOW,
  answerEscalation,
  endDirectTalk,
  mount,
  openFull,
  sendOrchestratorInstruction,
  toGraph,
} from "./orchestratorBoard.testKit";
import { PLAN, richQuestion } from "./orchestratorPlan.testKit";
import { readSheet } from "../../../test/sheet";

describe("the Orchestrator board", () => {
  it("sends an option pressed with words written as both: the option, and the words as its supplement", async () => {
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: /!1 への回答/u });
    fireEvent.change(field, { target: { value: "ただし staging で先に流す" } });
    // Nothing says the words go along: they just do.
    const option = screen.getByRole("button", { name: /^保留/u });
    expect(option).toHaveTextContent(/^保留$/u);
    expect(document.body).not.toHaveTextContent("補足");
    fireEvent.click(option);
    expect(answerEscalation).toHaveBeenCalledWith(
      1,
      "ただし staging で先に流す",
      "保留",
      [],
    );
    await act(async () => {
      await Promise.resolve();
    });
  });
});

describe("the answer composer", () => {
  function open() {
    lessMotion();
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    return screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "!1 への回答",
    });
  }

  /**
   * A question with no options and no recommendation still has one quick
   * reply, 「OK」: one press answers it, and
   * the field still takes words.
   */
  it("offers 「OK」 as the one quick reply of a question with no options", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            title: "本番マイグレーションの実行承認",
            escalations: [
              questionWire({ question: { markdown: "どうする?", at: NOW } }),
            ],
          }),
        ],
      }),
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const row = document.querySelector(
      ".orchestrator-composer > .orchestrator-options",
    );
    expect(row).not.toBeNull();
    expect(row).not.toHaveAttribute("data-empty");
    expect(
      [...row!.querySelectorAll(".orchestrator-option")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["OK"]);
    expect(
      screen.getByRole("textbox", { name: "!1 への回答" }),
    ).toBeInTheDocument();
  });

  it("offers one obvious button for what is recommended: the option itself, marked 推奨, never a separate yes beside すすめてよい", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            title: "ログイン修正のレビュー公開",
            escalations: [
              questionWire({
                kind: "question",
                recommendation: {
                  text: "レビューに公開する",
                  option: "すすめてよい",
                  reversible: true,
                },
                question: {
                  markdown: "公開してよいか",
                  at: NOW,
                  options: ["すすめてよい", "直してほしい"],
                },
              }),
            ],
          }),
        ],
      }),
    });
    openFull(
      screen.getByRole("button", { name: /ログイン修正のレビュー公開/u }),
    );
    const row = screen.getByLabelText("クイック返信");
    // The recommended option is the default answer: last (`Answers`).
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "直してほしい",
      "すすめてよい",
    ]);
    expect(row).not.toHaveTextContent("はい（推奨どおり）");
    // The recommendation is the primary fill and nothing drawn on it;
    // its description says it to a screen reader.
    const recommended = row.lastElementChild!;
    expect(recommended).toHaveAttribute("data-kind", "primary");
    expect(recommended.querySelector(".orchestrator-option-tag")).toBeNull();
    expect(recommended.getAttribute("aria-description")).toMatch(/^推奨: /u);
    expect(row.firstElementChild).not.toHaveAttribute("data-kind");
  });

  it("offers an approval its approving answer as the one that goes on, on its page and in its details", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            title: "本番に出してよいか",
            escalations: [
              questionWire({
                kind: "approval",
                recommendation: undefined,
                question: {
                  markdown: "出してよいか",
                  at: NOW,
                  // Its kind's buttons, as a release gives them.
                  options: ["すすめてよい", "直してほしい"],
                },
              }),
            ],
          }),
        ],
      }),
    });
    const node = () =>
      screen.getByRole("button", { name: /本番に出してよいか/u });
    const labels = () =>
      [...screen.getByLabelText("クイック返信").children].map(
        (one) => one.textContent,
      );
    // In its details over the diagram.
    fireEvent.click(node());
    expect(labels()).toEqual(["直してほしい", "すすめてよい"]);
    fireEvent.keyDown(document.querySelector(".orchestrator-graph-popover")!, {
      key: "Escape",
    });
    // And on its page.
    openFull(node());
    expect(labels()).toEqual(["直してほしい", "すすめてよい"]);
    fireEvent.click(screen.getByRole("button", { name: "すすめてよい" }));
    expect(answerEscalation).toHaveBeenCalledWith(
      1,
      "すすめてよい",
      "すすめてよい",
      [],
    );
  });

  it("ends a direct talk from the task's details, beside the agent it is with, in the page's own words", () => {
    lessMotion();
    const agent = (directTalk: number | undefined) => ({
      agentId: anAgentId("agent-7"),
      name: "member-7",
      live: true,
      resumable: false,
      status: "idle",
      ...(directTalk === undefined ? {} : { directTalk }),
    });
    for (const talking of [true, false]) {
      mount({
        ...BOARD,
        tasks: regrouped(BOARD, {
          answer: [
            askingTask(taskId(1), {
              title: "直接話している",
              agents: [agent(talking ? NOW : undefined)] as TaskWire["agents"],
            }),
          ],
        }),
      });
      fireEvent.click(screen.getByRole("button", { name: /直接話している/u }));
      const popover = screen.getByRole("dialog", { name: /直接話している/u });
      const end = within(popover).queryByRole("button", {
        name: "直接会話を終了",
      });
      if (!talking) {
        expect(end).toBeNull();
      } else {
        // Among its places, never among the answers to the question.
        expect(end?.closest(".orchestrator-popover-places")).not.toBeNull();
        expect(end?.closest(".mac-answers")).toBeNull();
        fireEvent.click(end!);
        // It ends the talk without sending the composer's words, which the
        // board does not show: main keeps them and says so.
        expect(endDirectTalk).toHaveBeenCalledWith("agent-7");
      }
      cleanup();
    }
  });

  it("reads a completion's buttons as 完了 and 直してほしい: never 承認 nor approve", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            title: "ログイン修正の完了の報告",
            escalations: [
              questionWire({
                kind: "done",
                question: {
                  markdown: "直した。証拠は PR に",
                  at: NOW,
                  options: ["完了", "直してほしい"],
                },
              }),
            ],
          }),
        ],
      }),
    });
    openFull(screen.getByRole("button", { name: /ログイン修正の完了の報告/u }));
    const row = screen.getByLabelText("クイック返信");
    // 「完了」 approves it: the answer that goes on, last (`Answers`).
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "直してほしい",
      "完了",
    ]);
    const reading = document.querySelector(".orchestrator-reading")!;
    expect(reading).not.toHaveTextContent("承認");
    expect(reading).not.toHaveTextContent(/approv/iu);
  });

  it("promises no pictures on 完了 or a DevHub rule's リトライ, and says why on a press, sending nothing", async () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            title: "ログイン修正の完了の報告",
            escalations: [
              questionWire({
                kind: "done",
                question: {
                  markdown: "直した。証拠は PR に",
                  at: NOW,
                  options: ["完了", "直してほしい"],
                },
              }),
            ],
          }),
        ],
      }),
    });
    openFull(screen.getByRole("button", { name: /ログイン修正の完了の報告/u }));
    const field = screen.getByRole("textbox", { name: /!1 への回答/u });
    fireEvent.paste(field, {
      clipboardData: {
        files: [
          new File(
            [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
            "shot.png",
            { type: "image/png" },
          ),
        ],
      },
    });
    await screen.findByRole("button", { name: "shot.png を削除" });
    const row = screen.getByLabelText("クイック返信");
    // 直してほしい goes back to work with them; 完了 only closes the task.
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "直してほしい",
      "完了",
    ]);
    fireEvent.click(within(row).getByRole("button", { name: /^完了/u }));
    expect(answerEscalation).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "「完了」は DevHub が決まったとおりに済ませるので、画像はだれにも読まれません",
    );
    expect(
      screen.getByRole("button", { name: "shot.png を削除" }),
    ).toBeInTheDocument();
  });

  it("names a yes with no options by what it does", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            title: "本番マイグレーションの実行承認",
            escalations: [
              questionWire({
                recommendation: {
                  text: "金曜の夜にマイグレーションを流す",
                  reversible: true,
                },
                question: { markdown: "どうする?", at: NOW },
              }),
            ],
          }),
        ],
      }),
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const row = screen.getByLabelText("クイック返信");
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "金曜の夜にマイグレーションを流す",
    ]);
  });

  it("puts the replies in that row, before the field", () => {
    open();
    const row = screen.getByLabelText("クイック返信");
    expect(row.parentElement?.firstElementChild).toBe(row);
    expect(row).not.toHaveAttribute("data-empty");
    expect(row.children).toHaveLength(2);
  });

  it("draws no hint line, only the field, the quick replies and Send", () => {
    open();
    const composer = document.querySelector(".orchestrator-composer")!;
    expect(composer).not.toHaveTextContent(/Markdown|to send|relays/u);
    expect(composer.querySelector(".orchestrator-composer-hint")).toBeNull();
    expect(
      screen.getByRole("button", { name: "!1 に回答を送信" }),
    ).toBeInTheDocument();
  });

  it("a press on the box's padding or the frame lands in the field, at the end", () => {
    const field = open();
    fireEvent.change(field, { target: { value: "実行して" } });
    for (const selector of [
      ".conversation-composer-box",
      ".orchestrator-composer",
      ".orchestrator-options",
    ]) {
      screen.getByRole("button", { name: "グラフ に戻る" }).focus();
      expect(fireEvent.mouseDown(document.querySelector(selector)!)).toBe(
        false,
      );
      expect(field).toHaveFocus();
      expect(field.selectionStart).toBe(4);
    }
  });

  it("a press on a quick reply does not take the keyboard into the field", () => {
    const field = open();
    const back = screen.getByRole("button", {
      name: "グラフ に戻る",
    });
    back.focus();
    const reply = screen.getByRole("button", { name: "保留" });
    expect(fireEvent.mouseDown(reply)).toBe(true);
    expect(field).not.toHaveFocus();
    expect(
      fireEvent.mouseDown(
        screen.getByRole("button", { name: "!1 に回答を送信" }),
      ),
    ).toBe(true);
    expect(field).not.toHaveFocus();
  });
});

/**
 * The last thing a popover holds: its close button, drawn when it covers the
 * pane (as it always does here, where nothing has a size), stands at the
 * top corner whatever its place in the document.
 */
const lastOf = (popover: HTMLElement) =>
  [...popover.querySelectorAll("*")]
    .filter((one) => one.closest(".orchestrator-popover-close") === null)
    .at(-1)!;

describe("the グラフ tab", () => {
  it("holds the answer — its options and its words together — at the popover's foot while the question scrolls above it", () => {
    lessMotion();
    mount(richQuestion(), [
      {
        id: "w-pay",
        label: "payments",
        root: "/w/payments",
        location: LOCAL,
        agents: [{ id: "a1" }],
      },
    ]);
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const popover = screen.getByRole("dialog");
    const footer = popover.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    // The options and the field, together in it; the way to the full view
    // is not (it scrolls with the question).
    expect(
      within(footer).getByRole("textbox", { name: "!1 への回答" }),
    ).toBeVisible();
    expect(within(footer).getAllByRole("button").length).toBeGreaterThan(1);
    expect(within(footer).queryByRole("button", { name: /^Open/u })).toBeNull();
    // Last in the popover (what scrolls), held at its foot on the sticky
    // layer of the z-index scale, never a literal.
    const last = lastOf(popover);
    expect(footer.contains(last)).toBe(true);
    const css = readSheet("src/shell/agents/orchestrator.css").replace(
      /\/\*[\s\S]*?\*\//gu,
      "",
    );
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].find(
      ([, selector]) => selector?.trim() === ".orchestrator-popover-foot",
    )![2]!;
    expect(rule).toMatch(/position:\s*sticky/u);
    expect(rule).toMatch(/bottom:/u);
    expect(rule).toMatch(/background:/u);
    expect(rule).toMatch(/z-index:\s*var\(--z-sticky\)/u);
    // The composer keeps its own room above its answers there, as
    // everywhere: the question scrolls under the foot, and the recommended
    // answer must not touch it.
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)];
    const own = rules.find(
      ([, selector]) =>
        selector?.trim() === ".orchestrator-composer.conversation-composer",
    )![2]!;
    expect(own).toMatch(/padding:\s*var\(--space-2\)/u);
    const inFoot = rules.find(
      ([, selector]) =>
        selector?.trim() ===
        ".orchestrator-popover-foot .orchestrator-composer.conversation-composer",
    )![2]!;
    expect(inFoot).not.toMatch(/padding(?:-top)?:/u);
  });

  /** A PNG as the clipboard or a drop hands it over. */
  const shot = () =>
    new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7])],
      "shot.png",
      { type: "image/png" },
    );

  // The composer names whom the words go to, as main says.
  it.each([
    ["member", "%3 のメンバーに指示"],
    ["leader", "%3 のリーダーに指示"],
  ] as const)(
    "names the instruction's recipient as main decides it: %s",
    (to, placeholder) => {
      mount({
        ...PLAN,
        tasks: regrouped(PLAN, {
          waiting: tasksIn(PLAN, "waiting").map((one) => ({
            ...one,
            instructTo: to,
          })),
        }),
      });
      toGraph();
      fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
      const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
      expect(
        within(popover).getByRole("textbox", { name: "%3 についての指示" }),
      ).toHaveAttribute("placeholder", placeholder);
    },
  );

  it("ends a task's popover with the instruction's composer: words and pictures, sent with ⌘Return, no Instruct button", async () => {
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
    expect(
      within(popover).queryByRole("button", { name: /Instruct/u }),
    ).toBeNull();
    // No question: no modes, the instruction alone.
    expect(within(popover).queryByRole("radiogroup")).toBeNull();
    const foot = popover.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const last = lastOf(popover);
    expect(foot.contains(last)).toBe(true);
    const field = within(foot).getByRole("textbox", {
      name: "%3 についての指示",
    });
    // A pasted picture: a thumbnail over the field, with its own Remove,
    // and placed in the words by its name, where the person moves it.
    fireEvent.paste(field, { clipboardData: { files: [shot()] } });
    const remove = await within(foot).findByRole("button", {
      name: "shot.png を削除",
    });
    expect(field).toHaveValue("![shot](shot.png)\n");
    // Removed from the keyboard: the keys go back to the field, and its
    // place in the words goes with it.
    remove.focus();
    fireEvent.click(remove);
    expect(
      within(foot).queryByRole("button", { name: "shot.png を削除" }),
    ).toBeNull();
    expect(field).toHaveFocus();
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "この画面の崩れを先に" } });
    fireEvent.paste(field, { clipboardData: { files: [shot()] } });
    await within(foot).findByRole("button", { name: "shot.png を削除" });
    expect(field).toHaveValue("この画面の崩れを先に\n\n![shot](shot.png)\n");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      await Promise.resolve();
    });
    expect(sendOrchestratorInstruction).toHaveBeenCalledWith(
      3,
      "この画面の崩れを先に\n\n![shot](shot.png)",
      [{ name: "shot.png", bytes: expect.any(Uint8Array) }],
    );
    const [[, , pictures]] = sendOrchestratorInstruction.mock
      .calls as unknown as [[number, string, { bytes: Uint8Array }[]]];
    expect([...pictures[0]!.bytes.subarray(0, 4)]).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    expect(within(foot).getByRole("status")).toHaveTextContent("送信しました");
    expect(field).toHaveValue("");
    expect(
      within(foot).queryByRole("button", { name: "shot.png を削除" }),
    ).toBeNull();
  });

  it("says main's refusal in its words, not the wire it crossed IPC in, and keeps what was written", async () => {
    sendOrchestratorInstruction.mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'devhub:send-orchestrator-instruction': NamedFailure: ${JSON.stringify(
          {
            code: "request_refused",
            summary: "その操作はできません。",
            module: "app",
            timestampMs: 1,
            runtimeVersion: "0.1.0",
            actions: ["retry"],
            detail: "%3 は終わっている。",
          },
        )}`,
      ),
    );
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const foot = screen
      .getByRole("dialog", { name: /%3 リリース/u })
      .querySelector<HTMLElement>(".orchestrator-popover-foot")!;
    const field = within(foot).getByRole("textbox", {
      name: "%3 についての指示",
    });
    fireEvent.change(field, { target: { value: "先にこれ" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      await Promise.resolve();
    });
    const alert = await within(foot).findByRole("alert");
    expect(alert).toHaveTextContent(
      // The one composer's line, an answer's and an instruction's alike.
      "送信できませんでした: %3 は終わっている。",
    );
    expect(alert.textContent).not.toMatch(/NamedFailure|\{/u);
    expect(field).toHaveValue("先にこれ");
    expect(draftHere({ kind: "instruction", task: taskId(3) }).words).toBe(
      "先にこれ",
    );
  });

  it("holds no instruction for unsent once it is on its way: one that ends its task is not said to be left", () => {
    sendOrchestratorInstruction.mockReturnValueOnce(new Promise(() => {}));
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const field = screen.getByRole("textbox", { name: "%3 についての指示" });
    fireEvent.change(field, { target: { value: "もう閉じて" } });
    expect(draftHere({ kind: "instruction", task: taskId(3) }).words).toBe(
      "もう閉じて",
    );
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(sendOrchestratorInstruction).toHaveBeenCalledOnce();
    expect(draftHere({ kind: "instruction", task: taskId(3) }).words).toBe("");
  });

  it("ends no draft but the one it sent: what was begun in the field meanwhile stays", async () => {
    let went: () => void = () => undefined;
    sendOrchestratorInstruction.mockReturnValueOnce(
      new Promise((done) => {
        went = () => done(undefined);
      }),
    );
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const field = screen.getByRole("textbox", { name: "%3 についての指示" });
    fireEvent.change(field, { target: { value: "先にこれ" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    fireEvent.change(field, { target: { value: "次はこれ" } });
    await act(async () => {
      went();
      await Promise.resolve();
    });
    expect(field).toHaveValue("次はこれ");
    expect(draftHere({ kind: "instruction", task: taskId(3) }).words).toBe(
      "次はこれ",
    );
  });

  it("holds no picture for unsent while it is on its way, and has it back when it did not go", async () => {
    let refuse: (error: Error) => void = () => undefined;
    sendOrchestratorInstruction.mockReturnValueOnce(
      new Promise((_done, reject) => {
        refuse = reject;
      }),
    );
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const field = screen.getByRole("textbox", { name: "%3 についての指示" });
    fireEvent.paste(field, { clipboardData: { files: [shot()] } });
    await screen.findByRole("button", { name: "shot.png を削除" });
    expect(
      draftHere({ kind: "instruction", task: taskId(3) }).pictures,
    ).toHaveLength(1);
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(
      draftHere({ kind: "instruction", task: taskId(3) }).pictures,
    ).toEqual([]);
    await act(async () => {
      refuse(new Error("disk full"));
      await Promise.resolve();
    });
    expect(
      draftHere({ kind: "instruction", task: taskId(3) }).pictures,
    ).toHaveLength(1);
  });

  it("refuses a file that is not a picture, saying so, attaching nothing", async () => {
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const foot = document.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const field = within(foot).getByRole("textbox", {
      name: "%3 についての指示",
    });
    fireEvent.paste(field, {
      clipboardData: {
        files: [new File(["a log"], "shot.png", { type: "image/png" })],
      },
    });
    expect(await within(foot).findByRole("alert")).toHaveTextContent(
      "shot.png は画像として扱えません",
    );
    expect(
      within(foot).queryByRole("list", { name: "添付した画像" }),
    ).toBeNull();
  });

  it("with a question pending, ends the popover in its answer alone: no modes, no instruction", () => {
    mount(richQuestion());
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const foot = screen
      .getByRole("dialog")
      .querySelector<HTMLElement>(".orchestrator-popover-foot")!;
    expect(within(foot).queryByRole("radiogroup")).toBeNull();
    expect(
      within(foot).getByRole("textbox", { name: "!1 への回答" }),
    ).toBeVisible();
    expect(
      within(foot).queryByRole("textbox", { name: "%1 についての指示" }),
    ).toBeNull();
    expect(foot).not.toHaveTextContent(/回答|指示/u);
  });

  it("says an instruction went, until the next is written", async () => {
    const asking = richQuestion();
    mount({
      ...asking,
      tasks: regrouped(asking, {
        answer: [],
        moving: tasksIn(asking, "answer").map((task) => ({
          ...task,
          state: { kind: "processing" as const },
          escalations: task.escalations.map((one) => ({
            ...one,
            state: "withdrawn" as const,
          })),
        })),
      }),
    } as OrchestratorBoardWire);
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const foot = document.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const field = within(foot).getByRole("textbox", {
      name: "%1 についての指示",
    });
    fireEvent.change(field, { target: { value: "先にステージングで" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      await Promise.resolve();
    });
    expect(within(foot).getByRole("status")).toHaveTextContent(
      /^送信しました$/u,
    );
    fireEvent.change(field, { target: { value: "次" } });
    expect(within(foot).queryByRole("status")).toBeNull();
  });

  it("does not say that an instruction went under a trouble raised since", () => {
    const board = (troubles: readonly number[]) => {
      const asking = richQuestion();
      return {
        ...asking,
        tasks: regrouped(asking, {
          answer: [],
          moving: tasksIn(asking, "answer").map((task) => ({
            ...task,
            escalations: [],
            troubles: troubles.map((id) => ({
              id: troubleId(id),
              blocking: true,
              origin: "devhub" as const,
              ranOut: true as const,
              title: `trouble ${String(id)}`,
              markdown: "x",
              at: NOW,
            })),
          })),
        }),
      } as OrchestratorBoardWire;
    };
    const said = (troubles: readonly number[]) => {
      memory.instructed.set(taskId(1), new Set([troubleId(21)]));
      mount(board(troubles));
      toGraph();
      fireEvent.click(
        screen.getByRole("button", {
          name: /%1 本番マイグレーションの実行承認/u,
        }),
      );
      const there = screen.queryByText("送信しました") !== null;
      cleanup();
      return there;
    };
    expect(said([21])).toBe(true);
    expect(said([])).toBe(true);
    expect(said([22])).toBe(false);
  });

  it("sends an option pressed with only pictures attached: the option, the pictures placed as its supplement", async () => {
    mount(richQuestion());
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const foot = document.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const field = within(foot).getByRole("textbox", {
      name: "!1 への回答",
    });
    fireEvent.paste(field, { clipboardData: { files: [shot()] } });
    await within(foot).findByRole("button", { name: "shot.png を削除" });
    const option = within(
      within(foot).getByLabelText("クイック返信"),
    ).getAllByRole("button")[0]!;
    fireEvent.click(option);
    const [call] = answerEscalation.mock.calls as unknown as [
      [number, string, string, { name: string }[]],
    ];
    expect(call[0]).toBe(1);
    // The words are the picture's place; the option goes as the answer.
    expect(call[1]).toBe("![shot](shot.png)\n");
    expect(call[2]).toEqual(expect.any(String));
    expect(call[3]).toEqual([
      { name: "shot.png", bytes: expect.any(Uint8Array) },
    ]);
  });
});
