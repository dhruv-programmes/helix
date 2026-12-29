import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { firstLine } from "../text.ts";
import type { AgentSignal, LaunchInput } from "./types.ts";

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const asObject = (value: unknown): Json => (isObject(value) ? value : {});
export const asText = (value: unknown): string | null => (typeof value === "string" ? value : null);
export const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
export const asList = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);

/** A JSON object, or null for anything else a program might print. */
export function parseObject(line: string): Json | null {
  if (!line.trimStart().startsWith("{")) return null;
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

export const logLine = (line: string): AgentSignal[] => (line.trim() === "" ? [] : [{ type: "log", text: line }]);

/** Paths inside the working copy are shown the way the repository names them. */
export function shortPath(path: string, workdir: string): string {
  const inside = isAbsolute(path) ? relative(workdir, path) : path;
  return (inside.startsWith("..") || isAbsolute(inside) ? path : inside).replaceAll("\\", "/");
}

type ToolStart = Extract<AgentSignal, { type: "tool_start" }>;

const ACTIONS: readonly [RegExp, ToolStart["action"], readonly string[]][] = [
  [/^(bash|powershell|shell|monitor)$/i, "command", ["command"]],
  [/^(edit|multiedit|write|notebookedit|delete|applypatch)$/i, "edit", ["file_path", "notebook_path", "path"]],
  [/^(read|readlints|notebookread)$/i, "read", ["file_path", "path", "paths"]],
  [/^(glob|grep|ls|semsearch|search|find)$/i, "search", ["pattern", "query", "globPattern", "path"]],
  [/^(webfetch|websearch|fetch)$/i, "web", ["url", "query", "searchTerm"]],
];

/** Recognises the usual tools by name, whichever agent they belong to. */
export function toolStart(id: string, name: string, input: unknown, workdir: string): ToolStart {
  const known = ACTIONS.find(([pattern]) => pattern.test(name));
  const action = known?.[1] ?? "other";
  const fields = asObject(input);
  const value = (known?.[2] ?? ["description", "query", "path", "title"])
    .map((key) => asText(fields[key]))
    .find(Boolean);
  const isPath = action === "edit" || action === "read";
  return {
    type: "tool_start",
    id,
    action,
    name,
    target: firstLine(value && isPath ? shortPath(value, workdir) : (value ?? "")),
    input,
  };
}

/** The prompt, with a word about the repository's own instructions for an agent that was kept from loading them. */
export function withGuides({ prompt, workdir }: LaunchInput, names: string[]): string {
  const guides = names.filter((name) => existsSync(join(workdir, name)));
  if (guides.length === 0) return prompt;
  return `${prompt.trimEnd()}\n\nThis repository explains how to work in it in ${guides.join(" and ")}. Read that first, with the files it refers to.\n`;
}
