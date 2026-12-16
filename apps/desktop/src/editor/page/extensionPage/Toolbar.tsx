/**
 * A page's `toolbar` and `empty`: buttons and selects with their key
 * hints, in VS Code's look (a view's title actions, `viewsWelcome`), the UI
 * font. They take the keys as the model says (`stripKey`): `h` and `l` move
 * between the items, `<CR>` presses; a button's `key` works wherever the
 * page has the keys. A disabled button says why in its tooltip. A press with
 * the mouse is the same as `<CR>` on it. Icons (`icon`) are not drawn yet.
 */

import type {
  EmptyNode,
  ToolbarNode,
} from "../../../../../../packages/extension-api/devhub";
import { displayKeys } from "../../../model/keyNotation";
import { stripItems, type StripItem } from "./model";
import type { ExtensionPage } from "./surface";

function StripButton({
  item,
  index,
  focused,
  press,
}: {
  readonly item: StripItem;
  readonly index: number;
  readonly focused: boolean;
  readonly press: (index: number) => void;
}) {
  const disabled = item.kind === "button" ? item.disabled : undefined;
  return (
    <button
      type="button"
      className="devhub-extension-page-button"
      tabIndex={-1}
      aria-disabled={disabled === undefined ? undefined : true}
      aria-haspopup={item.kind === "select" ? "listbox" : undefined}
      data-focused={focused ? "" : undefined}
      // The key is told in the tooltip, after the name; the face is the name.
      title={
        disabled ??
        (item.key === undefined
          ? undefined
          : `${item.label} (${displayKeys(item.key)})`)
      }
      onPointerDown={(event) => {
        // The page keeps the keys; the press is the model's.
        event.preventDefault();
      }}
      onClick={() => {
        press(index);
      }}
    >
      {item.kind === "select" ? (
        <>
          <span className="devhub-extension-page-dim">{item.label}</span>
          <span>
            {item.options.find((option) => option.value === item.value)
              ?.label ?? item.value}
          </span>
        </>
      ) : (
        <span>{item.label}</span>
      )}
    </button>
  );
}

export function Toolbar({
  page,
  region,
  node,
  focused,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: ToolbarNode;
  /** The item with the accent, while the toolbar has the keys. */
  readonly focused: number | undefined;
}) {
  let at = -1;
  return (
    <div className="devhub-extension-page-toolbar" role="toolbar">
      {node.items.map((item, position) => {
        if (item.kind === "text") {
          return (
            <span
              key={`text-${String(position)}`}
              className="devhub-extension-page-text"
              data-tone={item.tone}
            >
              {item.text}
            </span>
          );
        }
        at += 1;
        const index = at;
        return (
          <StripButton
            key={
              item.kind === "select"
                ? item.id
                : `${item.action}-${String(position)}`
            }
            item={item}
            index={index}
            focused={focused === index}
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
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: EmptyNode;
  readonly focused: number | undefined;
}) {
  const items = stripItems(node);
  return (
    <div className="devhub-extension-page-empty">
      <p>{node.message}</p>
      {items.length === 0 ? null : (
        <div className="devhub-extension-page-toolbar" role="toolbar">
          {items.map((item, index) => (
            <StripButton
              key={
                item.kind === "select"
                  ? item.id
                  : `${item.action}-${String(index)}`
              }
              item={item}
              index={index}
              focused={focused === index}
              press={(i) => {
                page.pressStrip(region, i);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
