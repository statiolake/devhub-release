/**
 * An extension's page drawn (XT6): the part's regions top to bottom, from
 * the model (`model.ts`) its surface keeps (`surface.ts`). The same view in
 * an Editor's `page` window and in a right-area tab. A `list` is drawn here,
 * in Explorer's look (`List.tsx`), a `toolbar` and `empty` in `Toolbar.tsx`,
 * a `form` in `Form.tsx`, a `table` in `Table.tsx`, the display components in
 * `Display.tsx`, a `split` here, a `codeView` and a `diffView` in
 * `CodeView.tsx` and `DiffView.tsx` (XT9: the Editor's Monaco, loaded with
 * them, so a right area loads Monaco only once it draws one), a `frame` in
 * `Frame.tsx` (XT14: a sandboxed iframe): every component.
 *
 * The keys are not this view's: the surface's listener routes them to the
 * page (`ExtensionPage.key`). A click focuses a row; a double-click
 * activates it, as `<CR>` does.
 */

import { lazy, Suspense, useSyncExternalStore } from "react";
import type { PageNode } from "../../../../../../packages/extension-api/devhub";
import {
  BadgeView,
  KbdView,
  MarkdownView,
  ProgressView,
  TextView,
} from "./Display";
import { ChartView } from "./Chart";
import { FormView } from "./Form";
import { FrameView } from "./Frame";
import { ListRegion } from "./List";
import "./page.css";
import { TableView } from "./Table";
import { EmptyView, Toolbar } from "./Toolbar";
import { EMPTY_FORM } from "./formModel";
import { childKey, refusedActions, regionKey, type PageState } from "./model";
import { EMPTY_TABLE } from "./tableModel";
import type { ExtensionPage } from "./surface";

const CodeView = lazy(() => import("./CodeView"));
const DiffView = lazy(() => import("./DiffView"));

export function ExtensionPageView({
  page,
  title,
  keys,
}: {
  readonly page: ExtensionPage;
  /** The page's title, for its status and its region's label. */
  readonly title: string;
  /** The page has the keys: its focused row takes the accent. */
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
  return (
    <div
      className="devhub-extension-page"
      role="region"
      aria-label={title}
      data-keys={keys ? "" : undefined}
      data-extension={page.extension}
    >
      {status.kind === "starting" ? (
        <div className="devhub-extension-page-status" role="status">
          Starting {title}…
        </div>
      ) : null}
      {status.kind === "failed" ? (
        <div
          className="devhub-extension-page-status"
          data-kind="failed"
          role="alert"
        >
          {title} could not be opened: {status.message}
        </div>
      ) : null}
      {status.kind === "ready" && refused.length > 0 ? (
        <div
          className="devhub-extension-page-status"
          data-kind="failed"
          role="alert"
        >
          {title} binds keys a page may not take, so they do nothing here:{" "}
          {refused.join(", ")}
        </div>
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
            />
          ))
        : null}
    </div>
  );
}

/** One node: a `split` its two panes (each node of the page has a path), anything else its region. */
function NodeView({
  page,
  state,
  node,
  path,
  title,
}: {
  readonly page: ExtensionPage;
  readonly state: PageState;
  readonly node: PageNode;
  readonly path: string;
  readonly title: string;
}) {
  if (node.type === "split") {
    const size = Math.max(0.05, Math.min(0.95, node.size ?? 0.5));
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
            />
          </div>
        ))}
      </div>
    );
  }
  const current = path === state.region;
  return (
    <div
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
          label={title}
        />
      ) : node.type === "toolbar" ? (
        <Toolbar
          page={page}
          region={path}
          node={node}
          focused={current ? (state.strips.get(path) ?? 0) : undefined}
        />
      ) : node.type === "empty" ? (
        <EmptyView
          page={page}
          region={path}
          node={node}
          focused={current ? (state.strips.get(path) ?? 0) : undefined}
        />
      ) : node.type === "form" ? (
        <FormView
          page={page}
          region={path}
          node={node}
          form={state.forms.get(path) ?? EMPTY_FORM}
          focused={current}
        />
      ) : node.type === "table" ? (
        <TableView
          page={page}
          region={path}
          node={node}
          table={state.tables.get(path) ?? EMPTY_TABLE}
          focused={current}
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
      ) : node.type === "chart" ? (
        <ChartView node={node} />
      ) : node.type === "frame" ? (
        <FrameView page={page} region={path} node={node} />
      ) : node.type === "codeView" ? (
        <Suspense fallback={null}>
          <CodeView page={page} region={path} node={node} />
        </Suspense>
      ) : node.type === "diffView" ? (
        <Suspense fallback={null}>
          <DiffView page={page} region={path} node={node} />
        </Suspense>
      ) : (
        // A node no component is (the part's tree is not checked).
        <div className="devhub-extension-page-later">
          A {String((node as { type?: unknown }).type)} is not a component
          DevHub draws.
        </div>
      )}
    </div>
  );
}
