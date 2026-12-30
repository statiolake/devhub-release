/**
 * An extension's page drawn: the part's regions top to bottom, from the model
 * its surface keeps. The two code views are loaded only once one is drawn, and
 * the Editor's Monaco with them.
 *
 * The keys are not this view's: the surface's listener routes them to the page
 * (`ExtensionPage.key`).
 */

import { clamp } from "../../../model/clamp";
import { RETRY_LABEL } from "../../../model/noticeWords";
import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from "react";
import type { PageNode } from "../../../../../../packages/extension-api/devhub";
import {
  BadgeView,
  KbdView,
  MarkdownView,
  ProgressView,
  TextView,
} from "./Display";
import { FormView } from "./Form";
import { FrameView } from "./Frame";
import { ListRegion } from "./List";
import "./page.css";
import { TableView } from "./Table";
import { EmptyView, Toolbar } from "./Toolbar";
import {
  formIn,
  tableIn,
  childKey,
  refusedActions,
  regionKey,
  type ExtensionPageState,
  stripAt,
} from "./model";
import type { ExtensionPage } from "./surface";
import { usePageNotices } from "../../../shell/pageNotices/registry";
import { Failure, Waiting } from "../../../shell/components/shell/SurfaceState";

const CodeView = lazy(() => import("./CodeView"));
const DiffView = lazy(() => import("./DiffView"));

export function ExtensionPageView({
  page,
  title,
  keys,
}: {
  readonly page: ExtensionPage;
  readonly title: string;
  /** The page has the keys: its focused item is drawn with them. */
  readonly keys: boolean;
}) {
  const state = useSyncExternalStore(
    (listener) => page.subscribe(listener),
    () => page.state,
  );
  const status = useSyncExternalStore(
    (listener) => page.subscribe(listener),
    () => page.status,
  );
  const refused = refusedActions(state);
  const told = useSyncExternalStore(
    (listener) => page.subscribe(listener),
    () => page.notices,
  );
  usePageNotices(
    "extension-page",
    status.kind === "ready"
      ? [
          ...(refused.length > 0
            ? [
                {
                  key: "refused-keys",
                  level: "error" as const,
                  summary: `${title} はページが使えないキーを割り当てているため、ここでは何もしません。`,
                  detail: refused.join(", "),
                },
              ]
            : []),
          ...told,
        ]
      : [],
  );
  return (
    <div
      className="devhub-extension-page"
      role="region"
      aria-label={title}
      data-extension={page.repository}
    >
      {status.kind === "starting" ? (
        <Waiting label={`${title} を起動中…`} />
      ) : null}
      {status.kind === "failed" ? (
        <Failure
          summary={`${title} を開けませんでした。`}
          detail={status.detail}
          technical={status.technical}
          // The keys stay the page's, which has none of its own yet.
          actions={{
            quiet: {
              label: RETRY_LABEL,
              run: () => {
                page.openAgain();
              },
            },
          }}
        />
      ) : null}
      {status.kind === "ready"
        ? state.regions.map((node, index) => (
            <NodeView
              key={regionKey(node, index)}
              page={page}
              state={state}
              node={node}
              path={regionKey(node, index)}
              title={title}
              keys={keys}
            />
          ))
        : null}
    </div>
  );
}

function NodeView({
  page,
  state,
  node,
  path,
  title,
  keys,
}: {
  readonly page: ExtensionPage;
  readonly state: ExtensionPageState;
  readonly node: PageNode;
  readonly path: string;
  readonly title: string;
  readonly keys: boolean;
}) {
  const current = path === state.region;
  const focused = keys && current;
  const strip = focused ? stripAt(state, path) : undefined;
  // A page taller than its place scrolls: the region the keys act on is seen.
  const region = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (focused) region.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  if (node.type === "split") {
    const size = clamp(node.size ?? 0.5, 0.05, 0.95);
    return (
      <div
        className="devhub-extension-page-split"
        data-direction={node.direction}
      >
        {node.panes.map((pane, index) => (
          <div
            key={childKey(path, pane, index)}
            className="devhub-extension-page-pane"
            style={{ flexGrow: index === 0 ? size : 1 - size }}
          >
            <NodeView
              page={page}
              state={state}
              node={pane}
              path={childKey(path, pane, index)}
              title={title}
              keys={keys}
            />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div
      ref={region}
      className="devhub-extension-page-region"
      data-type={node.type}
      data-current={current ? "" : undefined}
    >
      {node.type === "list" ? (
        <ListRegion
          page={page}
          region={path}
          node={node}
          list={state.lists.get(path)}
          filtering={current && state.filtering}
          focused={focused}
          label={title}
        />
      ) : node.type === "toolbar" ? (
        <Toolbar page={page} region={path} node={node} focused={strip} />
      ) : node.type === "empty" ? (
        <EmptyView page={page} region={path} node={node} focused={strip} />
      ) : node.type === "form" ? (
        <FormView
          page={page}
          region={path}
          node={node}
          form={formIn(state, path)}
          focused={focused}
        />
      ) : node.type === "table" ? (
        <TableView
          page={page}
          region={path}
          node={node}
          table={tableIn(state, path)}
          focused={focused}
        />
      ) : node.type === "markdown" ? (
        <MarkdownView node={node} />
      ) : node.type === "text" ? (
        <TextView node={node} />
      ) : node.type === "badge" ? (
        <BadgeView node={node} />
      ) : node.type === "progress" ? (
        <ProgressView node={node} />
      ) : node.type === "kbd" ? (
        <KbdView node={node} />
      ) : node.type === "frame" ? (
        <FrameView page={page} region={path} node={node} current={current} />
      ) : node.type === "codeView" ? (
        <Suspense fallback={null}>
          <CodeView page={page} region={path} node={node} focused={focused} />
        </Suspense>
      ) : node.type === "diffView" ? (
        <Suspense fallback={null}>
          <DiffView page={page} region={path} node={node} focused={focused} />
        </Suspense>
      ) : (
        // The part's tree is not checked: a node no component is.
        <div className="devhub-extension-page-later">
          {String((node as { type?: unknown }).type)} は DevHub
          が描画するコンポーネントではありません。
        </div>
      )}
    </div>
  );
}
