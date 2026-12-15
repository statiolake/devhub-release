// @vitest-environment jsdom

/**
 * An MCP server's elicitation, on the request card: accepted by submitting
 * its form — a plain confirmation when it has no fields — or declined or
 * cancelled with the adapter's choices.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { requestId, type RequestChoice } from "../../model/conversation";
import type { FormField } from "../../model/elicitationForm";
import { draw, installResizeObserver } from "./surfaceTestKit";
import { opened, transcriptOf } from "./transcriptFixtures";

beforeAll(installResizeObserver);

afterEach(cleanup);

const CHOICES: readonly RequestChoice[] = [
  { id: "decline", label: "拒否", tone: "deny", takesText: false },
  { id: "cancel", label: "キャンセル", tone: "neutral", takesText: false },
];

function elicitation(
  fields: readonly FormField[],
  url?: string,
  choices: readonly RequestChoice[] = CHOICES,
) {
  return transcriptOf([
    opened({
      id: requestId("e1"),
      entry: undefined,
      subject: {
        kind: "elicitation",
        server: "desktop",
        message: 'Allow Computer Use to use "Notes"?',
        url,
        fields,
      },
      choices,
    }),
  ]);
}

function card(): HTMLElement {
  return screen.getByRole("group", {
    name: "エージェントが回答を待っている",
  });
}

const TITLE: FormField = {
  key: "title",
  label: "Title",
  description: "A line for the list",
  required: true,
  input: {
    kind: "text",
    format: undefined,
    minLength: undefined,
    maxLength: undefined,
    default: undefined,
  },
};

const COUNT: FormField = {
  key: "count",
  label: "Count",
  description: undefined,
  required: false,
  input: {
    kind: "number",
    integer: true,
    minimum: 1,
    maximum: undefined,
    default: undefined,
  },
};

describe("an elicitation with no fields", () => {
  it("is a confirmation: Accept, Decline and Cancel, numbered in that order, and no schema", () => {
    draw(elicitation([]));
    const buttons = [...card().querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "承認",
      "拒否",
      "キャンセル",
    ]);
    // The order is the digits': each is told with its key.
    expect(
      buttons.map((button) => button.getAttribute("aria-keyshortcuts")),
    ).toEqual(["1", "2", "3"]);
    expect(card()).toHaveTextContent('Allow Computer Use to use "Notes"?');
    expect(card().querySelector(".conversation-json")).toBeNull();
  });

  it("accepts with nothing filled in", async () => {
    const { actions } = draw(elicitation([]));
    fireEvent.click(screen.getByRole("button", { name: "承認" }));
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("e1", {
        kind: "answers",
        values: {},
      }),
    );
  });

  it("accepts from the keyboard with 1", async () => {
    const { actions } = draw(elicitation([]));
    fireEvent.keyDown(card(), { key: "1" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("e1", {
        kind: "answers",
        values: {},
      }),
    );
  });

  it.each([
    ["拒否", "decline"],
    ["キャンセル", "cancel"],
  ])("answers %s with that choice", async (label, choiceId) => {
    const { actions } = draw(elicitation([]));
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("e1", {
        kind: "choice",
        choiceId,
        text: undefined,
      }),
    );
  });
});

describe("a confirmation that offers to remember its acceptance", () => {
  const REMEMBERING: readonly RequestChoice[] = [
    {
      id: "remember:session",
      label: "このセッションで承認",
      tone: "allow",
      takesText: false,
    },
    {
      id: "remember:always",
      label: "常に承認",
      tone: "allow",
      takesText: false,
    },
    ...CHOICES,
  ];

  it("offers each way of remembering after Accept and before Decline", () => {
    draw(elicitation([], undefined, REMEMBERING));
    expect(
      [...card().querySelectorAll("button")].map(
        (button) => button.textContent,
      ),
    ).toEqual([
      "承認",
      "このセッションで承認",
      "常に承認",
      "拒否",
      "キャンセル",
    ]);
  });

  it("answers a way of remembering with that choice", async () => {
    const { actions } = draw(elicitation([], undefined, REMEMBERING));
    fireEvent.keyDown(card(), { key: "3" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("e1", {
        kind: "choice",
        choiceId: "remember:always",
        text: undefined,
      }),
    );
  });
});

describe("an elicitation with fields", () => {
  it("draws a control for each field and does not accept until what is required is there", async () => {
    const { actions } = draw(elicitation([TITLE, COUNT]));
    const title = screen.getByRole("textbox", { name: "Title *" });
    expect(title).toHaveAccessibleDescription("A line for the list");
    fireEvent.click(screen.getByRole("button", { name: "承認" }));
    expect(await screen.findByText("必須")).toBeInTheDocument();
    expect(title).toHaveAttribute("aria-invalid", "true");
    expect(actions.answer).not.toHaveBeenCalled();

    fireEvent.change(title, { target: { value: "Groceries" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Count" }), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "承認" }));
    expect(await screen.findByText("1 以上")).toBeInTheDocument();
    expect(actions.answer).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("spinbutton", { name: "Count" }), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "承認" }));
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("e1", {
        kind: "answers",
        values: { title: "Groceries", count: "3" },
      }),
    );
  });

  it("fills a yes/no and a choice", async () => {
    const { actions } = draw(
      elicitation([
        {
          key: "notify",
          label: "Notify",
          description: undefined,
          required: false,
          input: { kind: "boolean", default: undefined },
        },
        {
          key: "list",
          label: "List",
          description: undefined,
          required: true,
          input: {
            kind: "choice",
            multiple: false,
            options: [
              { value: "home", label: "Home" },
              { value: "work", label: "Work" },
            ],
            minItems: undefined,
            maxItems: undefined,
            default: [],
          },
        },
      ]),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Notify" }));
    fireEvent.click(screen.getByRole("radio", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "承認" }));
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("e1", {
        kind: "answers",
        values: { notify: "true", list: "work" },
      }),
    );
  });
});

describe("a URL elicitation", () => {
  it("shows the page to visit and opens it outside DevHub", () => {
    const { actions } = draw(
      elicitation([], "https://tracker.example.com/auth"),
    );
    fireEvent.click(
      screen.getByRole("link", { name: "https://tracker.example.com/auth" }),
    );
    expect(actions.openLink).toHaveBeenCalledWith(
      "https://tracker.example.com/auth",
    );
    expect(screen.getByRole("button", { name: "承認" })).toBeEnabled();
  });

  it("draws an address of any scheme an Agent's Markdown may not link as its text, never a link", () => {
    for (const url of [
      "file:///Users/me/.ssh/id_ed25519",
      "javascript:alert(1)",
      "data:text/html,<p>x</p>",
    ]) {
      const { actions } = draw(elicitation([], url));
      expect(screen.queryByRole("link", { name: url })).toBeNull();
      expect(card()).toHaveTextContent(url);
      expect(actions.openLink).not.toHaveBeenCalled();
      cleanup();
    }
  });
});
