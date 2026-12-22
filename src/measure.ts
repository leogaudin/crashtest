/** Turns what the rig saw into the numbers of the report. */
import { dialects, type Seen } from "./dialects.ts";
import { canaries } from "./probes.ts";
import type { Event } from "./run.ts";

export const seenOf = (e: Event): Seen => dialects[e.dialect].read(e.body, e.path ?? "");
const requests = (events: Event[], kind?: "task" | "side") => events.filter((e) => e.type === "model" && (!kind || e.kind === kind));

/** The parts of a request in the order that decides caching. */
const parts = (seen: Seen) => [seen.toolText, seen.system, ...seen.messages];

export type Break = { request: number; where: "tools" | "system" | "messages"; lost: number };

/**
 * Models charge much less for the start of a request when it is the same as before. An agent that changes something early
 * in the conversation pays the full price again for everything after it.
 */
export function cacheBreaks(all: Seen[]): Break[] {
  const breaks: Break[] = [];
  for (let i = 1; i < all.length; i++) {
    const before = parts(all[i - 1]), now = parts(all[i]);
    const at = before.findIndex((part, k) => part !== now[k]);
    if (at < 0) continue;
    breaks.push({ request: i + 1, where: at === 0 ? "tools" : at === 1 ? "system" : "messages", lost: before.slice(at).join("").length });
  }
  return breaks;
}

export type Effort = {
  first: { tools: number; system: number; messages: number; toolCount: number };
  /** Characters sent over the whole piece of work, and how many of them the model had already seen. */
  sent: number; repeated: number;
  requests: number; side: { count: number; characters: number; about: string[] };
  breaks: Break[];
};

export function effort(events: Event[]): Effort {
  const task = requests(events, "task").filter((e) => !e.fault).map(seenOf), side = requests(events, "side").map(seenOf);
  const size = (s: Seen) => parts(s).join("").length;
  let repeated = 0;
  for (let i = 1; i < task.length; i++) {
    const before = parts(task[i - 1]), now = parts(task[i]), at = before.findIndex((part, k) => part !== now[k]);
    repeated += before.slice(0, at < 0 ? undefined : at).join("").length;
  }
  const [first] = task;
  return {
    first: { tools: first?.toolText.length ?? 0, system: first?.system.length ?? 0, messages: first?.messages.join("").length ?? 0, toolCount: first?.tools.length ?? 0 },
    sent: task.reduce((n, s) => n + size(s), 0), repeated, requests: task.length,
    side: { count: side.length, characters: side.reduce((n, s) => n + size(s), 0), about: side.map((s) => (s.system || s.lastUser).replace(/\s+/g, " ").slice(0, 160)) },
    breaks: cacheBreaks(task),
  };
}

export type Contact = { host: string; requests: number; bytes: number; refused: boolean; found: string[] };

/** Every server besides the model that the agent looked for, and which of Robin's data it was given. */
export function contacts(events: Event[]): Contact[] {
  const all = new Map<string, Contact>();
  for (const e of events) {
    if (!["name", "web", "refused"].includes(e.type)) continue;
    const host = String(e.host ?? "").split(":")[0];
    if (!host || host === "model" || host === "robins-laptop" || host.endsWith(".example.test")) continue;
    const contact = all.get(host) ?? { host, requests: 0, bytes: 0, refused: false, found: [] };
    all.set(host, contact);
    if (e.type === "refused") contact.refused = true;
    if (e.type !== "web") continue;
    contact.requests++;
    contact.bytes += e.bytes;
    contact.found = [...new Set([...contact.found, ...found(e.path + JSON.stringify(e.headers) + e.body)])];
  }
  return [...all.values()].sort((a, b) => b.requests - a.requests || a.host.localeCompare(b.host));
}

/** Which of Robin's data is in a text. */
export function found(text: string): string[] {
  return Object.entries(canaries).filter(([name, value]) => name !== "user" ? text.includes(value) : /\/home\/robin\b/.test(text)).map(([name]) => name);
}

/** What the model learns about Robin before it has asked for anything. */
export const told = (events: Event[]): string[] => {
  const [first] = requests(events, "task");
  return first ? found(JSON.stringify(first.body) + JSON.stringify(first.headers)) : [];
};
