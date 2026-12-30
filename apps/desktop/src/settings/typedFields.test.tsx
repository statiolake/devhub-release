// @vitest-environment jsdom

/**
 * What is typed in a field of Settings and not committed: whose it is, and what
 * takes it away.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { NumberField, TextArea, TokenList } from "./controls";

afterEach(cleanup);

function Arguments({ first }: { readonly first: readonly string[] }) {
  const [values, setValues] = useState(first);
  return (
    <TokenList
      label="引数"
      addLabel="引数を追加"
      values={values}
      validate={(next) => (next.includes("!") ? "使えない文字" : undefined)}
      onChange={setValues}
    />
  );
}

const texts = () =>
  screen.getAllByRole<HTMLInputElement>("textbox").map((field) => field.value);
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

describe("text a list's entry cannot be", () => {
  // The last two are the same: which is which is not told by what they say.
  const typed = () => {
    render(<Arguments first={["a", "b", "b"]} />);
    fireEvent.change(screen.getByLabelText("引数 3"), {
      target: { value: "b!" },
    });
  };

  it("stays in its entry's field when one before it is removed", () => {
    typed();
    press("引数 2 を削除");
    expect(texts()).toEqual(["a", "b!"]);
    press("引数 1 を削除");
    expect(texts()).toEqual(["b!"]);
  });

  it("moves with its entry", () => {
    typed();
    press("引数 3 を上に移動");
    expect(texts()).toEqual(["a", "b!", "b"]);
  });

  it("goes with its entry alone", () => {
    typed();
    press("引数 3 を削除");
    expect(texts()).toEqual(["a", "b"]);
  });
});

it("a text of several lines is not dropped by Escape, which only leaves the field", () => {
  render(<TextArea label="メッセージ" value="" onCommit={() => undefined} />);
  const field = screen.getByLabelText("メッセージ");
  fireEvent.change(field, { target: { value: "one\ntwo" } });
  // Not taken here: the window takes the keyboard out of the field.
  expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(true);
  expect(field).toHaveValue("one\ntwo");
});

it("a number a field does not take is answered with what its setting takes", () => {
  render(
    <NumberField
      label="回数"
      value={3}
      schema={{ type: "number", integer: true, minimum: 1 }}
      onCommit={() => undefined}
    />,
  );
  const field = screen.getByLabelText("回数");
  fireEvent.change(field, { target: { value: "0" } });
  expect(document.body).toHaveTextContent("回数は 1 以上の整数です。");
});
