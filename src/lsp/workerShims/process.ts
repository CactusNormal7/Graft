/** No environment in the worker: no HOME, so no `~/.sqllsrc.json` to read. */
const process = {
  env: {} as Record<string, string | undefined>,
  platform: "browser",
  argv: [] as string[],
  cwd: (): string => "/",
  on: (): void => undefined,
  exit: (): void => undefined,
};
export default process;
