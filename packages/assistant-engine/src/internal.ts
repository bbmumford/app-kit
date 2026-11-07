/** Not exported from the package (the exports map exposes only the index). */
export function notImplemented(what: string): never {
  throw new Error(`${what} is not implemented yet`);
}
