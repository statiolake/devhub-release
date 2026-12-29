import { extname } from "node:path";
import { PICTURE_TYPES } from "../model/pictures.js";

/** What a file is served as, by its extension: one table for every scheme DevHub answers and the browser's local files. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".md": "text/plain; charset=utf-8",
	".csv": "text/csv; charset=utf-8",
	".xml": "application/xml",
	...PICTURE_TYPES,
	".ico": "image/x-icon",
	".wasm": "application/wasm",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".pdf": "application/pdf",
};

/** What `path` is served as; undefined: no type is known for its extension. */
export const contentTypeOf = (path: string): string | undefined =>
	CONTENT_TYPES[extname(path).toLowerCase()];

/** The type `path` is served with where any file is: bytes, when its own is not known. */
export const servedTypeOf = (path: string): string =>
	contentTypeOf(path) ?? "application/octet-stream";
