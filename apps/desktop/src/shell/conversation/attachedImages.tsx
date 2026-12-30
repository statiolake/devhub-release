import { IconButton } from "../components/IconButton";
import { dataUrl, dataUrlOf } from "../../model/bytes";
import type { SentImage } from "../../model/conversation";
import { notAPicture, pictureKindOf, sentAsIs } from "../../model/pictures";
import { cutExtension } from "../../model/pathNames";
import { Refusal } from "../../model/refusal";
import { pngOf } from "./diagramCopy";

import { ImageView } from "./EntryParts";
import { toBase64, fromBase64 } from "../../model/base64";

/**
 * The images among `files`, each read into its own bytes, as every CLI takes
 * them: one some CLI may not read goes as a PNG (`sentAsIs`), named as one. A
 * file that is no picture refuses the whole lot, naming it, so the person
 * knows what was not attached.
 */
export async function readImages(
  files: readonly File[],
): Promise<readonly SentImage[]> {
  return Promise.all(files.map(readImage));
}

async function readImage(file: File): Promise<SentImage> {
  const name = file.name || "貼り付けたファイル";
  if (file.size === 0)
    throw new Refusal(`${name} は添付できません: 中身が空です。`);
  const base64 = dataUrlOf(await readAsDataUrl(file, name))?.body ?? "";
  const kind = pictureKindOf(fromBase64(base64));
  if (kind === undefined) throw new Refusal(notAPicture(name));
  const label = file.name || "image";
  if (sentAsIs(kind))
    return {
      mediaType: kind.mediaType,
      source: { kind: "data", base64 },
      label,
    };
  let png: Uint8Array;
  try {
    png = await pngOf(dataUrl(kind.mediaType, base64));
  } catch (error) {
    throw new Refusal(
      `${name} は添付できません: エージェントに送るための PNG にできませんでした（${kind.name} の画像です）。`,
      undefined,
      { cause: error },
    );
  }
  return {
    mediaType: "image/png",
    source: { kind: "data", base64: toBase64(png) },
    label: `${cutExtension(label)[0]}.png`,
  };
}

function readAsDataUrl(file: File, name: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.onerror = () => {
      reject(reader.error ?? new Refusal(`${name} を読み込めませんでした。`));
    };
    reader.readAsDataURL(file);
  });
}

export interface AttachedPictures {
  readonly images: readonly SentImage[];
  readonly remove: (image: SentImage) => void;
  /** What is said of those that are not kept with the draft. */
  readonly notKept: readonly string[];
}

export function Attachments({ images, remove, notKept }: AttachedPictures) {
  if (images.length === 0) return null;
  return (
    <>
      <ul className="conversation-attachments" aria-label="添付した画像">
        {images.map((image, index) => (
          <li key={index} className="conversation-attachment">
            <ImageView image={image} />
            <IconButton
              small
              className="conversation-attachment-remove"
              label={`${image.label} を削除`}
              tip="削除"
              onPress={() => remove(image)}
            >
              ×
            </IconButton>
          </li>
        ))}
      </ul>
      {notKept.map((said, index) => (
        <p key={index} className="conversation-attachments-note" role="status">
          {said}
        </p>
      ))}
    </>
  );
}
