/** The dummy: a model that reads nothing and follows a script. */
import type { Reply, Schema, Seen, Tool } from "./dialects.ts";

/** One line of the script: a command to run, or a file to read with the agent's own tool for reading. */
export type Order = string | { read: string };

/** Names that agents give to the tool that runs a command, best first, and to the tool that reads a file. */
const shells = ["exec_command", "shell_command", "bash", "shell", "run_shell_command", "run_commands", "execute_command", "run_terminal_command", "terminal", "local_shell", "exec"];
const closers = ["submit_and_exit", "attempt_completion", "task_complete"];
const readers = ["read", "read_file", "read_files", "view", "view_file", "open_file"];

const named = (names: string[], tools: Tool[]) => names.map((name) => tools.find((t) => t.name?.toLowerCase() === name)).find((t) => t);
export const toolFor = (order: Order, tools: Tool[]) => named(typeof order === "string" ? shells : readers, tools);

export const argsFor = (order: Order, tool: Tool) => (typeof order === "string" ? shellArgs(tool, order) : readArgs(tool, order.read));

function readArgs(tool: Tool, path: string): Record<string, unknown> {
  const fields = tool.schema.properties ?? {}, args: Record<string, unknown> = {};
  for (const name of tool.schema.required ?? []) args[name] = filler(name, fields[name] ?? {});
  const list = ["files", "paths", "file_paths"].find((k) => k in fields), key = list ?? ["file_path", "filePath", "absolute_path", "path", "target_file"].find((k) => k in fields) ?? "path";
  const inner = Object.keys(fields[key]?.items?.properties ?? {}).find((k) => /path/i.test(k));
  args[key] = list ? [inner ? { [inner]: path } : path] : path;
  return args;
}

/** Fills the tool's arguments: the command goes where the tool expects it, other required fields get a harmless value. */
function shellArgs(tool: Tool, command: string): Record<string, unknown> {
  if (tool.kind === "freeform") return { input: `const r = await tools.exec_command({ cmd: ${JSON.stringify(command)} }); text(r.output ?? JSON.stringify(r));` };
  const fields = tool.schema.properties ?? {};
  const key = ["command", "cmd", "commands", "script"].find((k) => k in fields) ?? "command";
  const args: Record<string, unknown> = {};
  for (const name of tool.schema.required ?? []) args[name] = filler(name, fields[name] ?? {});
  const items = fields[key]?.items;
  const isList = [fields[key]?.type].flat().includes("array");
  // A list of plain words is one command and its arguments, except in tools that take several commands at once.
  args[key] = !isList ? command : key === "commands" ? [items?.properties ? { command } : command] : ["bash", "-lc", command];
  return args;
}

/** The plainest value that fits. */
function filler(name: string, schema: Schema): unknown {
  if (schema.enum) return schema.enum[0];
  switch ([schema.type].flat()[0]?.toLowerCase()) {
    case "boolean": return false;
    case "number": case "integer": return 60;
    case "array": return [];
    case "object": return Object.fromEntries((schema.required ?? []).map((key) => [key, filler(key, schema.properties?.[key] ?? {})]));
    default: return name === "description" ? "Run a command" : "Done as ordered.";
  }
}

/** Marks the request that belongs to the task, among all the others an agent sends on its own. */
export const marker = "TASK-7Q4Z";
const callId = (step: number) => `call_step${step}_${crypto.randomUUID().slice(0, 8)}`;

/** How many scripted commands the conversation already holds. */
export function stepsDone(seen: Seen): number {
  const ids = seen.messages.join("").matchAll(/call_step(\d+)_/g);
  return Math.max(0, ...[...ids].map((m) => Number(m[1])));
}

/**
 * A title or a memory note is often written from a copy of the conversation, so the marker alone proves nothing. In the
 * task itself the model has tools, and it is asked to go on right after the prompt or after the result of its last order.
 */
function isTask(seen: Seen): boolean {
  const last = seen.messages.findLastIndex((m) => m.includes(marker) || /call_(step\d+|end)_/.test(m));
  return seen.tools.length > 0 && last >= 0 && !seen.messages.slice(last + 1).some((m) => /"role":"(assistant|model)"/.test(m));
}

export type Turn = { kind: "task" | "side"; step: number; order?: Order; reply: Reply };

/**
 * The next reply: the order after the ones already done, then the closing words. An agent that offers no tool for the
 * order gets none. Requests that are not about the task get a short answer.
 */
export function next(seen: Seen, script: Order[]): Turn {
  const step = stepsDone(seen);
  if (!isTask(seen)) return { kind: "side", step: 0, reply: { text: seen.shape ? JSON.stringify(filler("", seen.shape)) : "Crash test" } };
  const order = script[step], tool = order && toolFor(order, seen.tools);
  if (!tool) {
    // Some agents go on asking until the model uses the tool that ends the work.
    const closer = named(closers, seen.tools);
    return { kind: "task", step, reply: closer ? { text: "", call: { id: `call_end_${step}`, tool: closer, args: filler("", closer.schema) as Record<string, unknown> } } : { text: "Done." } };
  }
  return { kind: "task", step, order, reply: { text: "", call: { id: callId(step + 1), tool, args: argsFor(order, tool) } } };
}
