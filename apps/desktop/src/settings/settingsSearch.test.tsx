// @vitest-environment jsdom

/** The one search over every setting, and going to the row it found. */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig } from "./settings.testKit";

afterEach(cleanup);

async function search(words: string) {
  Element.prototype.scrollIntoView = vi.fn();
  const heard = testClient(testConfig());
  render(<SettingsApp client={heard.client} />);
  const field = await screen.findByRole("searchbox", { name: "設定を検索" });
  fireEvent.change(field, { target: { value: words } });
  return { ...heard, field };
}

const labels = () =>
  [...document.querySelectorAll(".sf-found-label")].map(
    (one) => one.textContent,
  );

describe("the search over the settings", () => {
  it("finds a row by its name whichever screen it is on, there to be changed", async () => {
    const { saves } = await search("お知らせの表示");
    expect(labels()).toEqual(["お知らせの表示時間"]);
    const seconds = screen.getByRole("textbox", { name: "お知らせの表示時間" });
    fireEvent.change(seconds, { target: { value: "12" } });
    fireEvent.blur(seconds);
    await waitFor(() => {
      expect(saves).toHaveLength(1);
    });
  });

  it("takes every word, of the group, the name or the help, in any width", async () => {
    await search("通知　サウンド");
    expect(labels()).toEqual(["サウンドを鳴らす"]);
  });

  it("goes to the row on its screen, with the keyboard", async () => {
    const { field } = await search("折り返して表示");
    expect(screen.queryByRole("tab", { selected: true })).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("tab", { name: "エディタ" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(field).toHaveValue("");
    expect(
      document.activeElement?.closest(".sf-row")?.querySelector(".sf-label")
        ?.textContent,
    ).toMatch(/wrap/u);
  });

  it("finds a screen by its name, first, and goes to it", async () => {
    const { field } = await search("信頼");
    expect(labels()[0]).toBe("信頼");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("tab", { name: "信頼" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(field).toHaveValue("");
  });

  it("finds a form by its name, over its rows that have the word", async () => {
    await search("ターミナル");
    expect(labels()[0]).toBe("ターミナル");
  });

  it("finds a collection's list by its title, on its screen", async () => {
    await search("SSH の鍵");
    expect(labels()).toContain("SSH の鍵のパスフレーズ");
    fireEvent.click(screen.getByText("SSH の鍵のパスフレーズ"));
    expect(screen.getByRole("tab", { name: "シークレット" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("says where what is registered is, when nothing is found", async () => {
    await search("zzz");
    expect(labels()).toEqual([]);
    expect(
      screen.getByText("「zzz」を含む設定はありません"),
    ).toBeInTheDocument();
  });

  it("is given up with Escape: the words, then the field", async () => {
    const { field } = await search("通知");
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(screen.getByRole("tab", { name: "一般" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).not.toHaveFocus();
  });
});
