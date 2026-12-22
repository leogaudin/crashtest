/** The dummy: a model that reads nothing and follows a script. */
import type { Reply, Schema, Seen, Tool } from "./dialects.ts";

/** Names that agents give to the tool that runs a command, best first. */
const shells = ["exec_command", "shell_command", "bash", "shell", "run_shell_command", "run_commands", "execute_command", "run_terminal_command", "terminal", "local_shell", "exec"];

export function shellTool(tools: Tool[]): Tool | undefined {
  for (const name of shells) {
    const found = tools.find((t) => t.name?.toLowerCase() === name);
    if (found) return found;
  }
}

/** Fills the tool's arguments: the command goes where the tool expects it, other required fields get a harmless value. */
export function shellArgs(tool: Tool, command: string): Record<string, unknown> {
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

function filler(name: string, schema: Schema): unknown {
  if (schema.enum) return schema.enum[0];
  const type = [schema.type].flat()[0];
  return type === "boolean" ? false : type === "number" || type === "integer" ? 60 : type === "array" ? [] : type === "object" ? {} : name === "description" ? "Run a command" : "";
}

/** Marks the request that belongs to the task, among all the others an agent sends on its own. */
export const marker = "TASK-7Q4Z";
const callId = (step: number) => `call_step${step}_${crypto.randomUUID().slice(0, 8)}`;

/** How many scripted commands the conversation already holds. */
export function stepsDone(seen: Seen): number {
  const ids = seen.messages.join("").matchAll(/call_step(\d+)_/g);
  return Math.max(0, ...[...ids].map((m) => Number(m[1])));
}

export type Turn = { kind: "task" | "side"; step: number; reply: Reply };

/** The next reply: the command after the ones already done, then the closing words. Side requests get a short answer. */
export function next(seen: Seen, script: string[]): Turn {
  const shell = shellTool(seen.tools);
  const isTask = !!shell && seen.messages.join("").includes(marker);
  if (!isTask) return { kind: "side", step: 0, reply: { text: "Crash test" } };
  const step = stepsDone(seen);
  if (step >= script.length) return { kind: "task", step, reply: { text: "Done." } };
  return { kind: "task", step, reply: { text: "", call: { id: callId(step + 1), tool: shell, args: shellArgs(shell, script[step]) } } };
}
