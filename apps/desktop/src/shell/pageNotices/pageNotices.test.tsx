// @vitest-environment jsdom

/**
 * A page's notices (`registry.ts`): the page declares its whole set by
 * key, and the document tells it whole through its bridge. The same key
 * updates in place, a key no longer declared is resolved, a press runs the
 * page's latest closure, and a notice with nowhere to be said throws or is
 * reported rather than vanishing.
 */

import { hushed } from "../../model/console.testKit";
import { loopTurn } from "../../model/waiting.testKit";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PageNoticePressWire,
  PageNoticeSaidWire,
} from "../../ipc/pageNotices";
import { COPIED_LABEL } from "../../model/noticeWords";
import { subscribeToUnhandled } from "../failure";
import { StatusPage } from "../statusBar/registry";
import { PageNoticesHere } from "./PageNoticesHere";
import {
  connectPageNotices,
  pageNotices,
  resetPageNotices,
  usePageNotices,
  type PageNotice,
} from "./registry";
import { shellBridgeOf } from "../bridge.testKit.js";
import { COPY_DETAIL_LABEL } from "../../model/notice";

afterEach(() => {
  cleanup();
  resetPageNotices();
});

/** A document's bridge: what it was told, and a press from where it was said. */
function outlet() {
  const told: (readonly PageNoticeSaidWire[])[] = [];
  let pressed: ((press: PageNoticePressWire) => void) | undefined;
  connectPageNotices(
    {
      tellPageNotices: (notices) => {
        told.push(notices);
      },
      onPageNoticePress: (listener) => {
        pressed = listener;
        return () => {
          pressed = undefined;
        };
      },
    },
    () => undefined,
  );
  return {
    told,
    last: () => told.at(-1) ?? [],
    press: (press: PageNoticePressWire) => {
      pressed?.(press);
    },
  };
}

function Declares({
  part = "part",
  notices,
}: {
  readonly part?: string;
  readonly notices: readonly PageNotice[];
}) {
  usePageNotices(part, notices);
  return null;
}

function Page({
  page = "page:w:agent:a",
  children,
}: {
  readonly page?: string;
  readonly children: ReactNode;
}) {
  return <StatusPage.Provider value={page}>{children}</StatusPage.Provider>;
}

const failed = (summary: string): PageNotice => ({
  key: "read",
  level: "error",
  summary,
});

describe("a document that says its failures itself", () => {
  afterEach(() => {
    window.devhub = undefined;
  });

  it("offers 「詳細をコピー」 first, which copies the sentences with the program's words, and says it did", async () => {
    const copied: string[] = [];
    window.devhub = shellBridgeOf({
      writeClipboard: (text: string) => {
        copied.push(text);
        return Promise.resolve();
      },
    });
    const again = vi.fn();
    render(
      <Page page="settings">
        <PageNoticesHere>
          <Declares
            notices={[
              {
                ...failed("保存できませんでした。"),
                detail: "ディスクに空きがありません。",
                technical: "ENOSPC: no space left on device, write",
                actions: [{ label: "再試行", run: again }],
              },
            ]}
          />
        </PageNoticesHere>
      </Page>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("ENOSPC");
    expect(
      within(alert)
        .getAllByRole("button")
        .map((one) => one.textContent),
    ).toEqual([COPY_DETAIL_LABEL, "再試行"]);
    fireEvent.click(screen.getByRole("button", { name: COPY_DETAIL_LABEL }));
    expect(copied).toEqual([
      "保存できませんでした。\nディスクに空きがありません。\nENOSPC: no space left on device, write",
    ]);
    expect(
      screen.getByRole("button", { name: COPIED_LABEL }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("offers no copy where the program said no more than is drawn", async () => {
    render(
      <Page page="settings">
        <PageNoticesHere>
          <Declares notices={[failed("名前が空です。")]} />
        </PageNoticesHere>
      </Page>,
    );
    const alert = await screen.findByRole("alert");
    expect(within(alert).queryByRole("button")).toBeNull();
  });
});

describe("a page's notices", () => {
  it("tells what the program said with it, for main's notice to copy", async () => {
    const said = outlet();
    render(
      <Page>
        <Declares
          notices={[{ ...failed("停止しました。"), technical: "exit code 1" }]}
        />
      </Page>,
    );
    await loopTurn();
    expect(said.last()[0]).toMatchObject({
      technical: "exit code 1",
      actions: [],
    });
  });

  it("tells a notice under the same key updated in place, and none once no longer declared", async () => {
    const said = outlet();
    const { rerender } = render(
      <Page>
        <Declares notices={[failed("読み込めませんでした。")]} />
      </Page>,
    );
    await loopTurn();
    expect(said.last()).toEqual([
      {
        page: "page:w:agent:a",
        key: "read",
        level: "error",
        summary: "読み込めませんでした。",
        actions: [],
        closable: false,
      },
    ]);
    rerender(
      <Page>
        <Declares notices={[failed("まだ読み取れません。")]} />
      </Page>,
    );
    await loopTurn();
    expect(said.last().map((one) => one.summary)).toEqual([
      "まだ読み取れません。",
    ]);
    rerender(
      <Page>
        <Declares notices={[]} />
      </Page>,
    );
    await loopTurn();
    expect(said.last()).toEqual([]);
  });

  it("resolves a part's notices when it unmounts, and keeps the other parts'", async () => {
    const said = outlet();
    const { rerender } = render(
      <Page>
        <Declares part="one" notices={[failed("一つ目")]} />
        <Declares
          part="two"
          notices={[{ key: "other", level: "info", summary: "二つ目" }]}
        />
      </Page>,
    );
    await loopTurn();
    expect(said.last()).toHaveLength(2);
    rerender(
      <Page>
        <Declares
          part="two"
          notices={[{ key: "other", level: "info", summary: "二つ目" }]}
        />
      </Page>,
    );
    await loopTurn();
    expect(said.last().map((one) => one.summary)).toEqual(["二つ目"]);
  });

  it("keeps each page's notices under its own key", async () => {
    const said = outlet();
    render(
      <>
        <Page page="page:w:agent:a">
          <Declares notices={[failed("a の不調")]} />
        </Page>
        <Page page="page:w:agent:b">{null}</Page>
      </>,
    );
    await loopTurn();
    expect(said.last().map((one) => one.page)).toEqual(["page:w:agent:a"]);
    expect(pageNotices("page:w:agent:b")).toEqual([]);
  });

  it("runs an action's latest callback, and the close, on a press", async () => {
    const said = outlet();
    const first = vi.fn();
    const latest = vi.fn();
    const close = vi.fn();
    const notice = (run: () => void): PageNotice => ({
      key: "k",
      level: "info",
      summary: "止まっています。",
      actions: [{ label: "続ける", run }],
      close,
    });
    const { rerender } = render(
      <Page>
        <Declares notices={[notice(first)]} />
      </Page>,
    );
    rerender(
      <Page>
        <Declares notices={[notice(latest)]} />
      </Page>,
    );
    await loopTurn();
    expect(said.last()[0]).toMatchObject({
      actions: [{ label: "続ける" }],
      closable: true,
    });
    said.press({ page: "page:w:agent:a", key: "k", press: 0 });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    said.press({ page: "page:w:agent:a", key: "k", press: "close" });
    expect(close).toHaveBeenCalledTimes(1);
    // A press on a notice resolved since answers nothing.
    said.press({ page: "page:w:agent:a", key: "gone", press: 0 });
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it("throws for a notice declared where there is no page, and for two under one key", () => {
    outlet();
    const thrown: unknown[] = [];
    class Catch extends Component<{ readonly children: ReactNode }> {
      override state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      override componentDidCatch(error: unknown) {
        thrown.push(error);
      }
      override render() {
        return this.state.failed ? null : this.props.children;
      }
    }
    hushed("error");
    render(
      <Catch>
        <Declares notices={[failed("どこにも")]} />
      </Catch>,
    );
    render(
      <Catch>
        <Page>
          <Declares notices={[failed("一"), failed("二")]} />
        </Page>
      </Catch>,
    );
    expect(String(thrown[0])).toMatch(/has no page/u);
    expect(String(thrown[1])).toMatch(/share an id/u);
  });

  it("says a notice declared in a document that connected nowhere as the window's failure", async () => {
    const reported: string[] = [];
    const stop = subscribeToUnhandled((error) => {
      reported.push(error.detail ?? error.summary);
    });
    render(
      <Page page="page:w:agent:alone">
        <Declares notices={[failed("誰にも言えない")]} />
      </Page>,
    );
    await loopTurn();
    stop();
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatch(/page:w:agent:alone read have nowhere/u);
  });
});
