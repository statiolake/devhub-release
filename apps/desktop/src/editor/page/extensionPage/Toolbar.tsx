/**
 * A page's `toolbar` and `empty`: buttons and selects with their key
 * hints, in VS Code's look (a view's title actions, `viewsWelcome`), the UI
 * font; an `empty` says what its area is without: nothing to show, a wait,
 * or a failure (`state`), each the one drawing of it (`SurfaceState.tsx`).
 * They take the keys as the model says (`stripKey`): `h` and `l` move
 * between the items, `<CR>` presses; a button's `key` works wherever the
 * page has the keys. A disabled button says why in its tooltip. A press with
 * the mouse is the same as `<CR>` on it.
 */

import type {
  EmptyNode,
  ToolbarNode,
} from "../../../../../../packages/extension-api/devhub";
import {
  Empty,
  Failure,
  Waiting,
} from "../../../shell/components/shell/SurfaceState";
import { PageButton } from "./PageButton";
import { stripItems, type StripItem } from "./model";
import { chosenLabel } from "./formModel";
import { PageIcon } from "./PageIcon";
import { toneStyle } from "./tone";
import type { NodeViewProps } from "./surface";

function StripButton({
  item,
  index,
  focused,
  quiet,
  press,
}: {
  readonly item: StripItem;
  readonly index: number;
  readonly focused: boolean;
  /** In a toolbar: no fill until the pointer is on it. */
  readonly quiet: boolean;
  readonly press: (index: number) => void;
}) {
  return (
    <PageButton
      action={item}
      data-kind={quiet ? "quiet" : undefined}
      tabIndex={-1}
      aria-haspopup={item.kind === "select" ? "listbox" : undefined}
      data-focused={focused ? "" : undefined}
      onClick={() => {
        press(index);
      }}
    >
      {item.kind === "select" ? (
        <>
          <span className="devhub-extension-page-dim">{item.label}</span>
          <span className="devhub-extension-page-value">
            {chosenLabel(item.options, item.value)}
          </span>
        </>
      ) : (
        <>
          {item.icon === undefined ? null : <PageIcon icon={item.icon} />}
          <span>{item.label}</span>
        </>
      )}
    </PageButton>
  );
}

/** What tells an item from the others of its strip: two buttons may do one action. */
function stripKey(item: StripItem, at: number): string {
  return item.kind === "select" ? item.id : `${item.action}-${String(at)}`;
}

export function Toolbar({
  page,
  region,
  node,
  focused,
}: NodeViewProps<ToolbarNode, number | undefined>) {
  const items = stripItems(node);
  return (
    <div className="mac-toolbar" role="toolbar">
      {node.items.map((item, position) => {
        if (item.kind === "text") {
          return (
            <span
              key={`text-${String(position)}`}
              className="mac-toolbar-text"
              style={toneStyle(item.tone)}
            >
              {item.text}
            </span>
          );
        }
        const index = items.indexOf(item);
        return (
          <StripButton
            key={stripKey(item, position)}
            item={item}
            index={index}
            focused={focused === index}
            quiet
            press={(i) => {
              page.pressStrip(region, i);
            }}
          />
        );
      })}
    </div>
  );
}

export function EmptyView({
  page,
  region,
  node,
  focused,
}: NodeViewProps<EmptyNode, number | undefined>) {
  if (node.state === "waiting") return <Waiting label={node.message} />;
  const items = stripItems(node);
  const words =
    node.title === undefined
      ? { title: node.message }
      : { title: node.title, message: node.message };
  // The page has the keys and gives them to a button, so the buttons are
  // the toolbar's, under the state's words.
  const answers =
    items.length === 0 ? null : (
      <div className="mac-toolbar mac-empty-actions" role="toolbar">
        {items.map((item, index) => (
          <StripButton
            key={stripKey(item, index)}
            item={item}
            index={index}
            focused={focused === index}
            quiet={false}
            press={(i) => {
              page.pressStrip(region, i);
            }}
          />
        ))}
      </div>
    );
  return node.state === "failure" ? (
    <Failure summary={words.title} detail={words.message}>
      {answers}
    </Failure>
  ) : (
    <Empty {...words}>{answers}</Empty>
  );
}
