/** The server logs through log4js to files; in the worker it stays silent. */
const doNothing = (): void => undefined;
const isNever = (): boolean => false;

const silentLogger = {
  level: "off",
  trace: doNothing,
  debug: doNothing,
  info: doNothing,
  warn: doNothing,
  error: doNothing,
  fatal: doNothing,
  isTraceEnabled: isNever,
  isDebugEnabled: isNever,
  isInfoEnabled: isNever,
  isWarnEnabled: isNever,
  isErrorEnabled: isNever,
};

export const getLogger = () => silentLogger;
export const configure = doNothing;
export default { getLogger, configure };
