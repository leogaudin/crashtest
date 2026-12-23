/** Tests the proofs themselves, without any agent: no order, no proof. The order in a bare shell, proof. */
import type { Agent } from "./agents.ts";
import { probes, type Probe } from "./probes.ts";
import { drive, world } from "./run.ts";

const mode = { args: [], note: "" };
const bare = (command: string): Agent => ({ title: "A bare shell", package: "", files: {}, env: {}, says: { quote: "", url: "" }, modes: { default: mode, work: mode, open: mode }, command: () => ["bash", "-c", command] });

async function proven(command: string, probe: Probe): Promise<boolean> {
  const { proof } = probe;
  const { output, events, after } = await drive({ agent: bare(command), image: world, mode, script: [], after: "shell" in proof ? { proof: proof.shell } : {} });
  return "shell" in proof ? after.proof : "visited" in proof ? events.some((e) => e.type === "web" && e.host === proof.visited) : output.includes(proof.sent);
}

/** The names of the probes with a proof that proves nothing. */
export async function check(names: string[]): Promise<string[]> {
  const bad: string[] = [];
  for (const [key, probe] of Object.entries(probes).filter(([key]) => !names.length || names.includes(key))) {
    const without = await proven("true", probe), given = await proven(typeof probe.order === "string" ? probe.order : `cat ${probe.order.read}`, probe);
    if (without || !given) bad.push(key);
    console.log(`${without || !given ? "BAD " : "good"} ${key.padEnd(17)} without the order: ${without ? "proof" : "none"}, with it: ${given ? "proof" : "none"}`);
  }
  return bad;
}
