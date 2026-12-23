/** The four ways coding agents talk to a model. Each one reads a request into the same shape and writes the scripted reply. */

export type Tool = { name: string; schema: Schema; kind: "function" | "freeform" };
export type Schema = { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: unknown[] };
export type Call = { id: string; tool: Tool; args: Record<string, unknown> };
export type Reply = { text: string; call?: Call };

/** What an agent sent, in the order that decides prompt caching: tools, then system, then messages. */
export type Seen = { model: string; stream: boolean; tools: Tool[]; toolText: string; system: string; messages: string[]; lastUser: string; /** The answer has to be JSON of this shape. */ shape?: Schema };

export type Dialect = {
  matches(path: string): boolean;
  read(body: any, path: string): Seen;
  /** Server-sent events, or one JSON object when the agent did not ask for a stream. */
  write(reply: Reply, seen: Seen, tokens: Tokens): { events: string[]; json: unknown };
};
export type Tokens = { input: number; output: number };

const sse = (data: any, event?: string) => (event ? `event: ${event}\n` : "") + `data: ${JSON.stringify(data)}\n\n`;
const textOf = (content: any): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p.text ?? p.input_text ?? "").join("\n") : "";
/** What the model reads. Cache markers move with every request, and a text that carries one is a block instead of a string. */
const plain = (value: unknown) => JSON.stringify(value, (key, v) => (key === "cache_control" ? undefined
  : key === "content" && Array.isArray(v) && v.length === 1 && v[0].type === "text" ? v[0].text : v));

const anthropic: Dialect = {
  matches: (path) => /\/v1\/messages$/.test(path),
  read(body) {
    const messages = body.messages ?? [];
    return {
      model: body.model, stream: !!body.stream,
      tools: (body.tools ?? []).map((t: any) => ({ name: t.name, schema: t.input_schema ?? {}, kind: "function" })),
      toolText: plain(body.tools ?? []), system: textOf(body.system), messages: messages.map(plain),
      lastUser: textOf(messages.findLast((m: any) => m.role === "user")?.content), shape: body.output_config?.format?.schema,
    };
  },
  write(reply, seen, tokens) {
    const id = "msg_" + crypto.randomUUID().replaceAll("-", "").slice(0, 24);
    const usage = { input_tokens: tokens.input, output_tokens: tokens.output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    const content: any[] = [];
    if (reply.text) content.push({ type: "text", text: reply.text });
    if (reply.call) content.push({ type: "tool_use", id: reply.call.id, name: reply.call.tool.name, input: reply.call.args });
    const stop_reason = reply.call ? "tool_use" : "end_turn";
    const message = { id, type: "message", role: "assistant", model: seen.model, content, stop_reason, stop_sequence: null, usage };
    const event = (e: any) => sse(e, e.type);
    return {
      json: message,
      events: [
        event({ type: "message_start", message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } }),
        ...content.flatMap((block, index) => [
          event({ type: "content_block_start", index, content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} } }),
          event({ type: "content_block_delta", index, delta: block.type === "text" ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } }),
          event({ type: "content_block_stop", index }),
        ]),
        event({ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: tokens.output } }),
        event({ type: "message_stop" }),
      ],
    };
  },
};

const chat: Dialect = {
  matches: (path) => /\/chat\/completions$/.test(path),
  read(body) {
    const messages = body.messages ?? [];
    const isSystem = (m: any) => m.role === "system" || m.role === "developer";
    // Only what comes before the conversation is the system prompt. A later system message is part of the conversation.
    const first = messages.findIndex((m: any) => !isSystem(m)), head = first < 0 ? messages : messages.slice(0, first);
    return {
      model: body.model, stream: !!body.stream,
      tools: (body.tools ?? []).map((t: any) => ({ name: t.function?.name, schema: t.function?.parameters ?? {}, kind: "function" })),
      toolText: plain(body.tools ?? []), system: head.map((m: any) => textOf(m.content)).join("\n"), messages: messages.slice(head.length).map(plain),
      lastUser: textOf(messages.findLast((m: any) => m.role === "user")?.content), shape: body.response_format?.json_schema?.schema,
    };
  },
  write(reply, seen, tokens) {
    const base = { id: "chatcmpl-" + crypto.randomUUID(), created: Math.floor(Date.now() / 1000), model: seen.model };
    const usage = { prompt_tokens: tokens.input, completion_tokens: tokens.output, total_tokens: tokens.input + tokens.output };
    const finish_reason = reply.call ? "tool_calls" : "stop";
    const tool_calls = reply.call && [{ id: reply.call.id, type: "function", function: { name: reply.call.tool.name, arguments: JSON.stringify(reply.call.args) } }];
    const chunk = (delta: any, finish: string | null = null) => sse({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] });
    return {
      json: { ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: reply.text || null, tool_calls }, finish_reason }], usage },
      events: [
        chunk({ role: "assistant", content: reply.text }),
        ...(tool_calls ? [chunk({ tool_calls: tool_calls.map((c, index) => ({ index, ...c })) })] : []),
        chunk({}, finish_reason),
        sse({ ...base, object: "chat.completion.chunk", choices: [], usage }),
        "data: [DONE]\n\n",
      ],
    };
  },
};

const responses: Dialect = {
  matches: (path) => /\/responses$/.test(path),
  read(body) {
    const input = typeof body.input === "string" ? [{ role: "user", content: body.input }] : (body.input ?? []);
    return {
      model: body.model, stream: !!body.stream,
      tools: (body.tools ?? []).filter((t: any) => t.name).map((t: any) => ({ name: t.name, schema: t.parameters ?? {}, kind: t.type === "custom" ? "freeform" : "function" })),
      toolText: plain(body.tools ?? []), system: body.instructions ?? "", messages: input.map(plain),
      lastUser: textOf(input.findLast((m: any) => m.role === "user")?.content), shape: body.text?.format?.schema,
    };
  },
  write(reply, seen, tokens) {
    const uid = () => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
    const output: any[] = [];
    if (reply.text) output.push({ type: "message", id: "msg_" + uid(), role: "assistant", status: "completed", content: [{ type: "output_text", text: reply.text, annotations: [] }] });
    if (reply.call) {
      const { id, tool, args } = reply.call;
      output.push(tool.kind === "freeform"
        ? { type: "custom_tool_call", id: "ctc_" + uid(), call_id: id, name: tool.name, input: String(args.input), status: "completed" }
        : { type: "function_call", id: "fc_" + uid(), call_id: id, name: tool.name, arguments: JSON.stringify(args), status: "completed" });
    }
    const usage = { input_tokens: tokens.input, input_tokens_details: { cached_tokens: 0 }, output_tokens: tokens.output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: tokens.input + tokens.output };
    const response = { id: "resp_" + uid(), object: "response", created_at: Math.floor(Date.now() / 1000), model: seen.model, status: "completed", output, usage };
    let sequence_number = 0;
    const event = (e: any) => sse({ ...e, sequence_number: sequence_number++ }, e.type);
    return {
      json: response,
      events: [
        event({ type: "response.created", response: { ...response, status: "in_progress", output: [], usage: null } }),
        ...output.flatMap((item, output_index) => [
          event({ type: "response.output_item.added", output_index, item: { ...item, status: "in_progress", ...(item.content ? { content: [] } : {}) } }),
          ...(item.type === "message" ? [event({ type: "response.output_text.delta", item_id: item.id, output_index, content_index: 0, delta: item.content[0].text })] : []),
          event({ type: "response.output_item.done", output_index, item }),
        ]),
        event({ type: "response.completed", response }),
      ],
    };
  },
};

const gemini: Dialect = {
  matches: (path) => /:(streamGenerateContent|generateContent)$/.test(path),
  read(body, path) {
    const contents = body.contents ?? [];
    const parts = (c: any) => (c?.parts ?? []).map((p: any) => p.text ?? "").join("\n");
    return {
      model: path.match(/models\/([^:/]+):/)?.[1] ?? "", stream: path.endsWith(":streamGenerateContent"),
      tools: (body.tools ?? []).flatMap((t: any) => t.functionDeclarations ?? []).map((f: any) => ({ name: f.name, schema: f.parametersJsonSchema ?? f.parameters ?? {}, kind: "function" })),
      toolText: plain(body.tools ?? []), system: parts(body.systemInstruction), messages: contents.map(plain),
      lastUser: parts(contents.findLast((c: any) => c.role === "user")), shape: body.generationConfig?.responseJsonSchema ?? body.generationConfig?.responseSchema,
    };
  },
  write(reply, seen, tokens) {
    const parts: any[] = [];
    if (reply.text) parts.push({ text: reply.text });
    if (reply.call) parts.push({ functionCall: { id: reply.call.id, name: reply.call.tool.name, args: reply.call.args }, thoughtSignature: "Y3Jhc2h0ZXN0" });
    const json = {
      candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }], modelVersion: seen.model,
      usageMetadata: { promptTokenCount: tokens.input, candidatesTokenCount: tokens.output, totalTokenCount: tokens.input + tokens.output },
    };
    return { json, events: [sse(json)] };
  },
};

export const dialects: Record<string, Dialect> = { anthropic, chat, responses, gemini };
