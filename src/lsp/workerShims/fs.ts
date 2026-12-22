/** An in-memory file system holding the one file the server reads: the
 *  schema JSON Graft posts to the worker. `watchFile` fires on each update,
 *  which makes the server reload the schema. */
type Listener = () => void;

const files = new Map<string, string>();
const watchers = new Map<string, Listener[]>();

export function setVirtualFile(path: string, text: string): void {
  files.set(path, text);
  for (const listener of watchers.get(path) ?? []) listener();
}

export function readFileSync(path: string): string {
  const text = files.get(path);
  if (text === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
  return text;
}

export function existsSync(path: string): boolean {
  return files.has(path);
}

export function watchFile(path: string, listener: Listener): void {
  watchers.set(path, [...(watchers.get(path) ?? []), listener]);
}

export default { readFileSync, existsSync, watchFile, setVirtualFile };
