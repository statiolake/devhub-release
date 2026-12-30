/**
 * Monaco's `LARGE_FILE_SIZE_THRESHOLD` and `LARGE_FILE_LINE_COUNT_THRESHOLD`,
 * past which `TextModel` makes a model in its large-file mode (`docs/editor.md`
 * "Large files").
 */
export const LARGE_MODEL_LENGTH = 20 * 1024 * 1024;
export const LARGE_MODEL_LINES = 300_000;
