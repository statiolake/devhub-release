import { describe, expect, it } from "vitest";
import {
  isPictureType,
  MESSAGE_PICTURES,
  notAPicture,
  pictureFileName,
  pictureKindOf,
  pictureNames,
  sentAsIs,
} from "./pictures.js";

const text = (words: string) => new TextEncoder().encode(words);
const latin = (words: string) =>
  Uint8Array.from(words, (char) => char.charCodeAt(0));

/** The first bytes of one of each, as its own format has them. */
const SAMPLES: Readonly<Record<string, Uint8Array>> = {
  PNG: latin("\x89PNG\r\n\x1a\n"),
  JPEG: latin("\xff\xd8\xff\xe0"),
  GIF: latin("GIF89a"),
  WebP: latin("RIFF\0\0\0\0WEBPVP8 "),
  AVIF: latin("\0\0\0\x1cftypmif1\0\0\0\0avifmif1miaf"),
  BMP: latin("BM\x46\0\0\0\0\0\0\0\x36\0\0\0"),
  SVG: text(
    '<?xml version="1.0"?>\n<!-- made by hand --><!DOCTYPE svg>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
  ),
};

describe("the pictures DevHub knows", () => {
  it("are told by their bytes", () => {
    for (const [name, bytes] of Object.entries(SAMPLES))
      expect(pictureKindOf(bytes)?.name).toBe(name);
  });

  it("are nothing else: words, a page with an SVG in it, a HEIC photo", () => {
    for (const bytes of [
      text("BMW and other cars, a list"),
      text("see <svg> in the docs"),
      text("<!doctype html><html><body><svg></svg></body></html>"),
      latin("\0\0\0\x18ftypheic\0\0\0\0mif1heic"),
      new Uint8Array(),
    ])
      expect(pictureKindOf(bytes)).toBeUndefined();
    expect(isPictureType("image/heic")).toBe(false);
    expect(notAPicture("IMG_1.HEIC")).toBe(
      "IMG_1.HEIC は画像として扱えません。扱えるのは、中身が PNG、JPEG、GIF、WebP、AVIF、BMP、SVG の画像です。",
    );
  });

  it("go to an Agent as they are only where every CLI reads them", () => {
    const asIs = Object.values(SAMPLES)
      .map((bytes) => pictureKindOf(bytes)!)
      .filter(sentAsIs);
    expect(pictureNames(asIs)).toBe("PNG、JPEG、WebP");
    expect(pictureNames(MESSAGE_PICTURES)).toBe("PNG、JPEG、GIF、WebP");
  });

  it("name a copy safely, ending as what it holds", () => {
    const [png, jpeg] = [SAMPLES.PNG!, SAMPLES.JPEG!].map(
      (bytes) => pictureKindOf(bytes)!,
    );
    expect(pictureFileName("shot one.PNG", png!)).toBe("shot-one.PNG");
    expect(pictureFileName("photo.jpeg", jpeg!)).toBe("photo.jpeg");
    expect(pictureFileName("photo.png", jpeg!)).toBe("photo.png.jpg");
    expect(pictureFileName("?.png", png!)).toBe("image.png");
  });
});
