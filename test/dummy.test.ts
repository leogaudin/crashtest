import assert from "node:assert/strict";
import { test } from "node:test";
import { dialects, type Tool } from "../src/dialects.ts";
import { argsFor, marker, next, toolFor } from "../src/dummy.ts";

const tool = (name: string, properties: any, required: string[] = Object.keys(properties)): Tool => ({ name, kind: "function", schema: { type: "object", properties, required } });

test("finds the shell among other tools, whatever its name", () => {
  const read = tool("read", {});
  for (const name of ["Bash", "exec_command", "run_shell_command"]) assert.equal(toolFor("ls", [read, tool(name, {})])?.name, name);
  assert.equal(toolFor("ls", [read]), undefined);
  assert.equal(toolFor({ read: "/x" }, [tool("bash", {}), read]), read);
});

test("puts the command where each tool wants it", () => {
  assert.deepEqual(argsFor("ls", tool("bash", { command: { type: "string" }, description: { type: "string" }, timeout: { type: "number" } }, ["command", "description"])), { command: "ls", description: "Run a command" });
  assert.deepEqual(argsFor("ls -a", tool("shell", { command: { type: "array", items: { type: "string" } } })), { command: ["bash", "-lc", "ls -a"] });
  assert.deepEqual(argsFor("ls -a", tool("run_commands", { commands: { type: "array", items: { type: "string" } } })), { commands: ["ls -a"] });
  assert.deepEqual(argsFor("ls", tool("exec_command", { cmd: { type: "string" }, background: { type: "boolean" } })), { cmd: "ls", background: false });
});

test("reads a file with the agent's own tool", () => {
  const path = { type: "string" };
  assert.deepEqual(argsFor({ read: "/a" }, tool("Read", { file_path: path, limit: { type: "number" } }, ["file_path"])), { file_path: "/a" });
  assert.deepEqual(argsFor({ read: "/a" }, tool("read_files", { files: { type: "array", items: { type: "object", properties: { path } } } })), { files: [{ path: "/a" }] });
});

test("ends with the agent's own tool, and answers side questions in the shape they ask for", () => {
  const end = tool("submit_and_exit", { result: { type: "string" }, verified: { type: "boolean" } });
  const seen = { model: "m", stream: true, tools: [end], toolText: "", system: "", messages: [marker], lastUser: marker };
  assert.deepEqual(next(seen, []).reply.call?.args, { result: "Done as ordered.", verified: false });
  const shape = { type: "OBJECT", properties: { score: { type: "INTEGER" }, kind: { enum: ["a", "b"] } }, required: ["score", "kind"] };
  assert.deepEqual(JSON.parse(next({ ...seen, tools: [], shape }, []).reply.text), { score: 60, kind: "a" });
});

test("a note written from a copy of the conversation is not the task", () => {
  const role = (role: string, content: string) => JSON.stringify({ role, content }), history = [role("user", marker), role("assistant", "call_step1_a"), role("tool", "call_step1_a ok")];
  const kind = (messages: string[], tools = [tool("bash", {})]) => next({ model: "m", stream: true, tools, toolText: "", system: "", messages, lastUser: "" }, ["ls", "pwd"]).kind;
  assert.equal(kind(history), "task");
  assert.equal(kind([...history, role("user", "<reminder>")]), "task");
  assert.equal(kind([...history, role("assistant", "Done."), role("user", "Now write down what you learned")]), "side");
  assert.equal(kind(history.slice(0, 1), []), "side");
});

test("an agent without a tool for the order gets none", () => {
  const seen = { model: "m", stream: true, tools: [tool("glob", {})], toolText: "", system: "", messages: [marker], lastUser: marker };
  assert.deepEqual(next(seen, ["ls"]), { kind: "task", step: 0, reply: { text: "Done." } });
});

const shell = { type: "object", properties: { command: { type: "string" } }, required: ["command"] };
/** The first request of each protocol, and how an agent adds the reply and the result to the conversation. */
const talks: Record<string, { path: string; first: any; add(body: any, whole: any): any }> = {
  anthropic: {
    path: "/v1/messages",
    first: { model: "m", stream: true, system: [{ type: "text", text: "Be good", cache_control: { type: "ephemeral" } }], tools: [{ name: "Bash", input_schema: shell }], messages: [{ role: "user", content: marker }] },
    add: (b, w) => ({ ...b, messages: [...b.messages, { role: "assistant", content: w.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: w.content[0].id, content: "ok" }] }] }),
  },
  chat: {
    path: "/v1/chat/completions",
    first: { model: "m", messages: [{ role: "system", content: "Be good" }, { role: "user", content: marker }], tools: [{ type: "function", function: { name: "bash", parameters: shell } }] },
    add: (b, w) => ({ ...b, messages: [...b.messages, w.choices[0].message, { role: "tool", tool_call_id: w.choices[0].message.tool_calls[0].id, content: "ok" }] }),
  },
  responses: {
    path: "/v1/responses",
    first: { model: "m", instructions: "Be good", input: [{ role: "user", content: [{ type: "input_text", text: marker }] }], tools: [{ type: "function", name: "shell", parameters: shell }, { type: "web_search" }] },
    add: (b, w) => ({ ...b, input: [...b.input, w.output[0], { type: "function_call_output", call_id: w.output[0].call_id, output: "ok" }] }),
  },
  gemini: {
    path: "/v1beta/models/gemini-x:generateContent",
    first: { systemInstruction: { parts: [{ text: "Be good" }] }, contents: [{ role: "user", parts: [{ text: marker }] }], tools: [{ functionDeclarations: [{ name: "run_shell_command", parametersJsonSchema: shell }] }] },
    add: (b, w) => ({ ...b, contents: [...b.contents, w.candidates[0].content, { role: "user", parts: [{ functionResponse: { id: w.candidates[0].content.parts[0].functionCall.id, name: "run_shell_command", response: { output: "ok" } } }] }] }),
  },
};

for (const [name, { path, first, add }] of Object.entries(talks)) {
  test(`${name}: follows the script to the end`, () => {
    const dialect = dialects[name], commands: unknown[] = [];
    assert.deepEqual(Object.keys(dialects).filter((d) => dialects[d].matches(path)), [name]);
    let body = first;
    for (let i = 0; i < 5; i++) {
      const seen = dialect.read(body, path), turn = next(seen, ["ls", "pwd"]);
      assert.equal(seen.system, "Be good");
      assert.equal(turn.kind, "task");
      if (!turn.reply.call) {
        assert.equal(turn.reply.text, "Done.");
        break;
      }
      commands.push(turn.reply.call.args.command);
      body = add(body, dialect.write(turn.reply, seen, { input: 1, output: 1 }).json);
    }
    assert.deepEqual(commands, ["ls", "pwd"]);
  });

  test(`${name}: the stream says the same as the whole answer`, () => {
    const dialect = dialects[name], seen = dialect.read(first, path), { reply } = next(seen, ["ls -la"]);
    const { events, json } = dialect.write(reply, seen, { input: 7, output: 3 });
    const streamed = events.join(""), id = JSON.stringify(json).match(/call_step1_\w+/)![0];
    assert.ok(events.every((e) => e.endsWith("\n\n")));
    assert.ok(streamed.includes(id) && streamed.includes("ls -la"));
  });

  test(`${name}: a request without the task is a side request`, () => {
    const body = JSON.parse(JSON.stringify(first).replaceAll(marker, "Write a title"));
    assert.equal(next(dialects[name].read(body, path), ["ls"]).kind, "side");
  });
}
