export function isMissing(error: unknown): boolean {
  return (error as { readonly code?: unknown } | undefined)?.code === "ENOENT";
}

export function isDenied(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | undefined)?.code;
  return code === "EACCES" || code === "EPERM";
}

export function isTaken(error: unknown): boolean {
  return (error as { readonly code?: unknown } | undefined)?.code === "EEXIST";
}

export function isProcessGone(error: unknown): boolean {
  return (error as { readonly code?: unknown } | undefined)?.code === "ESRCH";
}
