/**
 * Monaco's large-file mode, as `TextModel` decides it when it makes a
 * model (`LARGE_FILE_SIZE_THRESHOLD`, `LARGE_FILE_LINE_COUNT_THRESHOLD`):
 * past 20M characters or 300K lines, no tokens, no wrapping, no folding.
 */
export const LARGE_MODEL_LENGTH = 20 * 1024 * 1024;
export const LARGE_MODEL_LINES = 300_000;
