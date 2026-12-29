/** Whether a call failed because the file is not there. */
export function isMissing(error: unknown): boolean {
  return (error as { readonly code?: unknown } | undefined)?.code === "ENOENT";
}

/** Whether a call failed because this user may not. */
export function isDenied(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | undefined)?.code;
  return code === "EACCES" || code === "EPERM";
}

/** Whether a call failed because something is there already. */
export function isTaken(error: unknown): boolean {
  return (error as { readonly code?: unknown } | undefined)?.code === "EEXIST";
}

/** Whether a signal reached nothing because no such process runs any more. */
export function isProcessGone(error: unknown): boolean {
  return (error as { readonly code?: unknown } | undefined)?.code === "ESRCH";
}
