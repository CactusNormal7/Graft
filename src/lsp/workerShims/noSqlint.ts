/** Replaces sqlint, the server's linter: with diagnostics off (see
 *  `noDiagnostics.ts`) there is nothing to lint nor fix. */
export const lint = (): string => "[]";
export const ErrorLevel = { Error: 2, Warning: 1 };
export default { lint, ErrorLevel };
