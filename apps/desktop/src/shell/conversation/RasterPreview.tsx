/**
 * A picture file an answer embeds — a PNG a script wrote, a photo — drawn as
 * the image it is, from its own bytes (a `data:` URL), at its own size or
 * smaller, in a box of a fixed shape that is there while the file is still
 * being read (`code` empty) and that the picture's arrival only deepens
 * (`Picture.tsx`): nothing under it moves when the bytes arrive or decode. The copy puts it on the clipboard as a PNG
 * (as it is, or redrawn as one); a right-click offers the same.
 */

import { COPY_IMAGE } from "./linkMenu";
import { memo } from "react";
import { Lightbox, LightboxPicture, useEnlarged } from "./Lightbox";
import { useConversationActions } from "./ConversationContext";
import { CopyButton } from "./CopyButton";
import { pngOf } from "./diagramCopy";
import type { PreviewProps } from "./Preview";
import { headerLanguage, PreviewFigure } from "./PreviewFigure";
import { Picture } from "./Picture";

export const IMAGE_MENU = [{ id: "copy-image", label: COPY_IMAGE }] as const;

export const RasterPreview = memo(function RasterPreview({
  code: url,
  info,
}: PreviewProps) {
  const { writeClipboardImage } = useConversationActions();
  const reading = url === "";
  const copy = async () => {
    if (!reading) await writeClipboardImage(pngOf(url));
  };
  const { enlarged, enlarge, onClick, close } = useEnlarged(!reading);
  const alt = info ?? "画像";
  return (
    <PreviewFigure
      kind="image"
      language={headerLanguage(info, "image")}
      actions={null}
      copy={<CopyButton copy={copy} label={IMAGE_MENU[0].label} />}
      menu={[{ ...IMAGE_MENU[0], run: copy }]}
      enlarge={enlarge}
    >
      <div
        className="conversation-diagram-picture"
        data-enlarge
        onClick={onClick}
      >
        <Picture src={reading ? undefined : url} alt={alt} boxed />
      </div>
      {enlarged ? (
        <Lightbox label={alt} onClose={close}>
          <LightboxPicture src={url} alt={alt} />
        </Lightbox>
      ) : null}
    </PreviewFigure>
  );
});
