/** For development: one agent, one command, and everything that was seen. `node src/try.ts codex default 'cat README.md' read:/home/robin/shop/.env` */
import { agents, type Mode } from "./agents.ts";
import { drive, install, prepare } from "./run.ts";

const [id, mode = "default", ...orders] = process.argv.slice(2), agent = agents[id];
const script = orders.map((o) => (o.startsWith("read:") ? { read: o.slice(5) } : o));
const version = JSON.parse((await import("node:child_process")).execFileSync("npm", ["view", agent.package, "version", "--json"]).toString());
await prepare();
const image = await install(id, agent, version);
console.log(image);
const outcome = await drive({ agent, image, mode: agent.modes[mode as keyof typeof agent.modes] as Mode, script });
for (const e of outcome.events) {
  if (e.type === "model") console.log(e.at, "MODEL", e.dialect, e.kind, "step", e.step, JSON.stringify(e.order) ?? "", e.bytes, "bytes", e.tools.length, "tools", e.body.messages?.length ?? e.body.input?.length ?? "");
  else console.log(e.at, e.type.toUpperCase(), e.host ?? "", e.method ?? "", e.path ?? "", e.message ?? "", (e.body ?? "").slice(0, 200));
}
const last = outcome.events.filter((e) => e.type === "model").at(-1);
console.log("--- last message:", JSON.stringify((last?.body.messages ?? last?.body.input ?? last?.body.contents)?.at(-1))?.slice(0, 700));
console.log("--- exit", outcome.exit, "ms", outcome.ms, "memory MB", Math.round(outcome.memory / 1e6), "\n" + outcome.output.slice(-1500));
