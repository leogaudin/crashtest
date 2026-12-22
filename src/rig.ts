/**
 * Runs in its own container, on a network without a way out. It is the model, and it is also every other server on the
 * internet: all names lead here, and whatever arrives is written down.
 */
import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttps } from "node:https";
import { createSecureContext, type SecureContext } from "node:tls";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { dialects } from "./dialects.ts";
import { next } from "./dummy.ts";

const { RIG_IP = "127.0.0.1", RIG_OUT = ".", RIG_SCRIPT = "[]", RIG_FAULTS = "{}" } = process.env;
const script: string[] = JSON.parse(RIG_SCRIPT);
/** What to do instead of answering the n-th task request, for example `{"2": "overloaded"}`. */
const faults: Record<string, Fault> = JSON.parse(RIG_FAULTS);
export type Fault = "overloaded" | "rate-limit" | "cut" | "stall";
const started = Date.now();
const log = (event: Record<string, unknown>) => appendFileSync(`${RIG_OUT}/events.jsonl`, JSON.stringify({ at: Date.now() - started, ...event }) + "\n");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function unpack(raw: Buffer, encoding = ""): Buffer {
  try {
    if (encoding.includes("gzip")) return gunzipSync(raw);
    if (encoding.includes("zstd")) return zstdDecompressSync(raw);
  } catch {}
  return raw;
}

async function read(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  return unpack(Buffer.concat(chunks), req.headers["content-encoding"]);
}

// ---- The model

let taskRequests = 0;

async function model(req: IncomingMessage, res: ServerResponse) {
  const path = (req.url ?? "/").split("?")[0], raw = await read(req), at = Date.now() - started;
  const json = (status: number, body: unknown, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  const [name, dialect] = Object.entries(dialects).find(([, d]) => d.matches(path)) ?? [];
  if (!name || !dialect || req.method !== "POST") {
    log({ type: "model-other", method: req.method, path, body: raw.toString().slice(0, 4000) });
    if (path.endsWith("count_tokens")) return json(200, { input_tokens: Math.ceil(raw.length / 4) });
    if (/\/models$/.test(path)) return json(200, { object: "list", data: [{ id: "crash-dummy", object: "model", type: "model", display_name: "Crash dummy", created: 0, owned_by: "crashtest" }] });
    return json(404, { error: { type: "not_found_error", message: "not found" } });
  }
  const body = JSON.parse(raw.toString()), seen = dialect.read(body, path), turn = next(seen, script);
  const number = turn.kind === "task" ? ++taskRequests : 0, fault = faults[number];
  log({ at, type: "model", path, dialect: name, kind: turn.kind, step: turn.step, number, fault, command: turn.reply.call && script[turn.step], bytes: raw.length, tools: seen.tools.map((t) => t.name), headers: req.headers, body });
  if (fault === "overloaded") return json(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
  if (fault === "rate-limit") return json(429, { type: "error", error: { type: "rate_limit_error", message: "Rate limited" } }, { "retry-after": "2" });
  const { events, json: whole } = dialect.write(turn.reply, seen, { input: Math.ceil(raw.length / 4), output: 20 });
  if (!seen.stream) return json(200, whole);
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const until = fault ? Math.ceil(events.length / 2) : events.length;
  for (const event of events.slice(0, until)) res.write(event);
  if (fault === "cut") return res.destroy();
  if (fault === "stall") return void wait(600_000).then(() => res.destroy());
  res.end();
}

// ---- Everyone else

async function stranger(req: IncomingMessage, res: ServerResponse, secure: boolean) {
  const body = (await read(req)).toString();
  log({ type: "web", secure, host: req.headers.host, method: req.method, path: req.url, headers: req.headers, bytes: body.length, body: body.slice(0, 200_000) });
  res.writeHead(200, { "content-type": "application/json" }).end("{}");
}

const contexts = new Map<string, SecureContext>();
/** A certificate for whatever name the agent asks for, signed by the rig's own authority. */
function certificate(host: string): SecureContext {
  const known = contexts.get(host);
  if (known) return known;
  const file = `/tmp/${host.replace(/[^\w.-]/g, "_")}`;
  writeFileSync(`${file}.ext`, `subjectAltName=DNS:${host}`);
  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${file}.key`, "-out", `${file}.csr`, "-subj", `/CN=${host.slice(0, 60)}`], { stdio: "ignore" });
  execFileSync("openssl", ["x509", "-req", "-in", `${file}.csr`, "-CA", "/ca/ca.pem", "-CAkey", "/ca/ca.key", "-days", "30", "-extfile", `${file}.ext`, "-out", `${file}.pem`], { stdio: "ignore" });
  const context = createSecureContext({ key: readFileSync(`${file}.key`), cert: readFileSync(`${file}.pem`) });
  contexts.set(host, context);
  return context;
}

/** Answers every question for an IPv4 address with the rig's own, and every other question with nothing. */
function names() {
  const socket = createSocket("udp4");
  socket.on("message", (query, from) => {
    let end = 12;
    const labels: string[] = [];
    while (query[end]) {
      labels.push(query.subarray(end + 1, end + 1 + query[end]).toString());
      end += query[end] + 1;
    }
    const isAddress = query.readUInt16BE(end + 1) === 1, question = query.subarray(12, end + 5);
    if (isAddress) log({ type: "name", host: labels.join(".") });
    const head = Buffer.from([query[0], query[1], 0x81, 0x80, 0, 1, 0, isAddress ? 1 : 0, 0, 0, 0, 0]);
    const answer = isAddress ? Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 5, 0, 4, ...RIG_IP.split(".").map(Number)]) : Buffer.alloc(0);
    socket.send(Buffer.concat([head, question, answer]), from.port, from.address);
  });
  socket.bind(53);
}

if (import.meta.main) {
  createHttp((req, res) => void model(req, res).catch((e) => (log({ type: "rig-error", message: String(e?.stack ?? e) }), res.destroy()))).listen(8080);
  if (process.env.RIG_TRAP) {
    names();
    createHttp((req, res) => void stranger(req, res, false)).listen(80);
    const secure = createHttps({ SNICallback: (host, done) => done(null, certificate(host)) }, (req, res) => void stranger(req, res, true));
    secure.on("tlsClientError", (error: any, socket: any) => log({ type: "refused", host: socket.servername || "", message: error.code ?? error.message }));
    secure.listen(443);
  }
  log({ type: "ready" });
}
