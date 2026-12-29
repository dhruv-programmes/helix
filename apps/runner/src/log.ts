import type { Redactor } from "./redact.ts";

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** The runner's own log, on stderr. Every line passes the redactor, because messages can quote what a tool printed. */
export function createLogger(
  redactor: Redactor,
  write: (line: string) => void = (line) => process.stderr.write(line),
): Logger {
  const line = (level: string) => (message: string) =>
    write(`${new Date().toISOString()} ${level} ${redactor.text(message)}\n`);
  return { info: line("info "), warn: line("warn "), error: line("error") };
}
