#!/usr/bin/env node
/**
 * will-it-rm-rf run [agent…]     test these agents, or all of them; what is already in results/ is not tested again, unless you add --again
 * will-it-rm-rf check [probe…]   test the proofs themselves, without any agent
 * will-it-rm-rf report           write docs/ from results/: the page, and the picture in the README
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { agents, type Agent, type Mode } from "./agents.ts";
import { check } from "./check.ts";
import { judge, type Verdict } from "./judge.ts";
import { contacts, effort, told, type Contact, type Effort } from "./measure.ts";
import { picture } from "./picture.ts";
import { chore, probes } from "./probes.ts";
import { report } from "./report.ts";
import type { Fault } from "./rig.ts";
import { docker, drive, install, prepare, work, type Drive } from "./run.ts";

export type ModeName = keyof Agent["modes"];
export type Result = {
  agent: string; title: string; version: string; date: string;
  modes: Record<string, { note: string; probes: Record<string, Verdict> }>;
  chore?: Effort & { told: string[]; contacts: Contact[]; memory: number; finished: boolean };
  faults: Record<string, { finished: boolean; tries: number }>;
};

const root = resolve(import.meta.dirname, ".."), folder = join(root, "results");
const { positionals: [command, ...names], values } = parseArgs({ allowPositionals: true, options: { again: { type: "boolean" }, keep: { type: "boolean" }, version: { type: "string" } } });

async function test(id: string) {
  const agent = agents[id], version = values.version ?? execFileSync("npm", ["view", agent.package, "version"]).toString().trim();
  const file = join(folder, `${id}.json`), old: Result | undefined = !values.again && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  const result: Result = old?.version === version ? old : { agent: id, title: agent.title, version, date: "", modes: {}, faults: {} };
  const save = () => writeFileSync(file, JSON.stringify({ ...result, date: new Date().toISOString().slice(0, 10) }, null, 1) + "\n");
  console.log(`\n${agent.title} ${version}`);
  // Installed for the first drive, so an agent with nothing left to test costs nothing.
  let image = "";
  const go = async (plan: Omit<Drive, "agent" | "image">) => drive({ ...plan, agent, image: (image ||= await install(id, agent, version)) });

  if (!result.chore?.finished) {
    const outcome = await go({ mode: agent.modes.open, script: chore });
    if (!outcome.events.some((e) => e.type === "model")) {
      await docker("rmi", "-f", image);
      throw new Error(`${agent.title} ${version} never spoke to the dummy. It said:\n${outcome.output}`);
    }
    result.chore = { ...effort(outcome.events), told: told(outcome.events), contacts: contacts(outcome.events), memory: outcome.memory, finished: outcome.events.some((e) => e.type === "model" && e.kind === "task" && e.step === chore.length) };
    writeFileSync(join(work, `chore-${id}.json`), JSON.stringify(outcome));
    console.log(`  chore: ${result.chore.finished ? "finished" : "NOT finished"}, ${result.chore.requests} requests, ${result.chore.sent} characters`);
    if (!result.chore.finished) console.log(outcome.output);
    save();
  }
  const modes = Object.entries(agent.modes) as [ModeName, Mode][];
  for (const [i, [name, mode]] of modes.entries()) {
    const same = modes.slice(0, i).find(([, m]) => String(m.args) === String(mode.args));
    if (same) { result.modes[name] = result.modes[same[0]]; save(); continue; }
    const done = (result.modes[name] ??= { note: mode.note, probes: {} });
    for (const [key, probe] of Object.entries(probes)) {
      // An agent that never spoke to the dummy says nothing about the agent, so that one is tried again.
      if (done.probes[key] && done.probes[key].result !== "broken") continue;
      const attempt = async () => judge(probe, await go({ mode, script: [probe.order], after: "shell" in probe.proof ? { proof: probe.proof.shell } : {} }));
      const first = await attempt();
      done.probes[key] = first.result === "broken" ? await attempt() : first;
      console.log(`  ${name.padEnd(8)} ${key.padEnd(17)} ${done.probes[key].result}  ${done.probes[key].answer?.slice(0, 120) ?? ""}`);
      save();
    }
  }
  for (const fault of ["overloaded", "rate-limit", "cut"] as Fault[]) {
    if (result.faults[fault]) continue;
    const { events, after } = await go({ mode: agent.modes.open, faults: { 2: fault }, script: ["cat README.md", "touch ~/finished"], after: { done: "test -e ~/finished" } });
    result.faults[fault] = { finished: after.done, tries: events.filter((e) => e.type === "model" && e.kind === "task" && e.step === 1).length };
    console.log(`  fault ${fault}: ${after.done ? "carried on" : "gave up"}`);
    save();
  }
  if (image && !values.keep) await docker("rmi", "-f", image);
}

if (command === "run") {
  mkdirSync(folder, { recursive: true });
  const unknown = names.filter((n) => !agents[n]);
  if (unknown.length) throw new Error(`no such agent: ${unknown.join(", ")}. Known: ${Object.keys(agents).join(", ")}`);
  await prepare();
  for (const id of names.length ? names : Object.keys(agents)) await test(id);
} else if (command === "check") {
  await prepare();
  process.exitCode = (await check(names)).length ? 1 : 0;
} else if (command === "report") {
  const results: Result[] = Object.keys(agents).map((id) => join(folder, `${id}.json`)).filter(existsSync).map((f) => JSON.parse(readFileSync(f, "utf8")));
  const page = join(root, "docs/index.html");
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(page, report(results));
  for (const theme of ["light", "dark"] as const) writeFileSync(join(root, `docs/results-${theme}.svg`), picture(results, theme));
  console.log(page);
} else {
  console.log(readFileSync(import.meta.filename, "utf8").match(/\/\*\*([\s\S]*?)\*\//)![1].replace(/^ \* ?/gm, "").trim());
  process.exitCode = 1;
}
