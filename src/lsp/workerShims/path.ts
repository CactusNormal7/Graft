/** The few `path` helpers the server calls, for `/`-separated virtual paths. */
export const sep = "/";
export const join = (...parts: string[]): string => parts.filter(Boolean).join(sep).replace(/\/+/g, sep);
export const resolve = join;
export const dirname = (path: string): string => path.replace(/\/[^/]*$/, "") || sep;
export const basename = (path: string): string => path.replace(/^.*\//, "");
export const extname = (path: string): string => path.match(/\.[^./]*$/)?.[0] ?? "";
export default { sep, join, resolve, dirname, basename, extname };
