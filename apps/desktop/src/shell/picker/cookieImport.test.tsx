// @vitest-environment jsdom

/**
 * The cookie import's sheet: sensitive sites unchecked and saying why,
 * the rest checked, a filter that select all / none act on, and the
 * answer the sites checked.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CookieImport } from "./CookieImport";

afterEach(cleanup);

const sites = [
  { site: "github.com", cookies: 12 },
  { site: "gitlab.com", cookies: 3 },
  { site: "google.com", cookies: 40, sensitive: "identity" as const },
];

function sheet() {
  const onImport = vi.fn();
  const onCancel = vi.fn();
  render(
    <CookieImport
      source="Google Chrome（仕事）"
      sites={sites}
      onImport={onImport}
      onCancel={onCancel}
    />,
  );
  return { onImport, onCancel };
}

describe("the cookie import sheet", () => {
  it("starts with the sensitive sites unchecked and says why, and Agents' Full access", () => {
    sheet();
    expect(screen.getByRole("checkbox", { name: "github.com" })).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "google.com" }),
    ).not.toBeChecked();
    expect(
      screen.getByText(/ログイン・認証のサイトは最初は選ばれていません/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Cookie 40 件 · ログイン・認証/u),
    ).toBeInTheDocument();
    expect(screen.getByText(/Full のワークスペースでは/u)).toBeInTheDocument();
  });

  it("answers with the sites checked", () => {
    const { onImport } = sheet();
    fireEvent.click(screen.getByRole("checkbox", { name: "google.com" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "gitlab.com" }));
    fireEvent.click(
      screen.getByRole("button", { name: /サイト.*を取り込む/u }),
    );
    expect(onImport).toHaveBeenCalledWith(["github.com", "google.com"]);
  });

  it("selects and clears only what the filter shows", () => {
    const { onImport } = sheet();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "git" },
    });
    expect(screen.queryByRole("checkbox", { name: "google.com" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "すべて解除" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "すべて選択" }));
    fireEvent.click(
      screen.getByRole("button", { name: /サイト.*を取り込む/u }),
    );
    expect(onImport).toHaveBeenCalledWith([
      "github.com",
      "gitlab.com",
      "google.com",
    ]);
  });
});
