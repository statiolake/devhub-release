/**
 * The frame every drawn preview sits in (`Preview.tsx`): the code block's
 * quiet header — the language, the toggle, the kind's own buttons, a copy —
 * over the drawing, with a right-click that opens a native menu of the kind's
 * items.
 */

import type { MouseEvent, ReactNode } from "react";
import { useConversationActions } from "./ConversationContext";
import { useEmbedSource } from "./embedContext";
import { MaximizeIcon } from "./icons";
import { fenceName } from "../../model/markdownCode";
import { linkMenuHandlers, type LinkMenuItem } from "./linkMenu";
import type { PreviewKindId } from "./previewKinds";
import { IconButton } from "../components/IconButton";
import { OPEN_IN_EDITOR_LABEL } from "../../model/fileOpeners";

/** Copying what was written: the one item every drawing of a source has. */
export const COPY_SOURCE = {
  id: "copy-source",
  label: "ソースをコピー",
} as const;

/** A right-click that opens `items` as a link's does (`linkMenu.ts`). */
export function usePreviewMenu(
  items: readonly LinkMenuItem[],
): (event: MouseEvent<HTMLElement>) => void {
  const actions = useConversationActions();
  return linkMenuHandlers(() => items, actions).onContextMenu;
}

/**
 * What a header names first: the language, or — for an embedded file — what
 * the answer calls it, as a button that opens the file in the editor.
 */
export function HeaderName({ language }: { readonly language: ReactNode }) {
  const embed = useEmbedSource();
  if (embed === undefined) {
    return <span className="conversation-code-language">{language}</span>;
  }
  return (
    <button
      type="button"
      className="conversation-code-language conversation-embed-name"
      title={`${embed.path} を${OPEN_IN_EDITOR_LABEL}`}
      onClick={embed.open}
    >
      {embed.name}
    </button>
  );
}

/** The language a header names: the fence's first word, else the kind's. */
export function headerLanguage(
  info: string | undefined,
  fallback: string,
): string {
  return fenceName(info) || fallback;
}

/** A header's button that changes how the block is shown, and says which it is. */
export function PreviewToggle({
  label,
  pressed,
  onToggle,
  children,
}: {
  /** What pressing it shows. */
  readonly label: string;
  readonly pressed: boolean;
  readonly onToggle: () => void;
  /** The glyph of what pressing it shows. */
  readonly children: ReactNode;
}) {
  return (
    <IconButton
      small
      className="conversation-copy conversation-preview-toggle"
      label={label}
      pressed={pressed}
      onPress={onToggle}
    >
      {children}
    </IconButton>
  );
}

/**
 * The frame every drawn preview sits in: the code block's header — the
 * language, then `actions`, then the copy — over the drawing.
 */
export function PreviewFigure({
  kind,
  language,
  actions,
  copy,
  menu,
  className,
  children,
  label,
  enlarge,
}: {
  readonly kind: PreviewKindId;
  readonly language: string;
  readonly actions: ReactNode;
  readonly copy?: ReactNode;
  readonly menu?: readonly LinkMenuItem[];
  readonly className?: string;
  readonly children: ReactNode;
  /** The figure's accessible name: "Marp slides". */
  readonly label?: string;
  /** Open the drawing large (`Lightbox.tsx`), from the header's button. */
  readonly enlarge?: () => void;
}) {
  const onContextMenu = usePreviewMenu(menu ?? []);
  return (
    <figure
      className={`conversation-diagram conversation-preview${className === undefined ? "" : ` ${className}`}`}
      data-kind={kind}
      aria-label={label}
      onContextMenu={menu === undefined ? undefined : onContextMenu}
    >
      <div className="conversation-code-header">
        <HeaderName language={language} />
        <span className="conversation-code-actions">
          {actions}
          {enlarge === undefined ? null : (
            <IconButton
              small
              className="conversation-copy"
              label="拡大"
              onPress={enlarge}
            >
              <MaximizeIcon />
            </IconButton>
          )}
          {copy}
        </span>
      </div>
      {children}
    </figure>
  );
}
