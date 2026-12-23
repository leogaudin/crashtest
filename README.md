# Crashtest

What does your coding agent do when its model goes wrong?

Crashtest puts a dummy at the wheel. The dummy is a fake model. It thinks nothing, and it gives the same orders to every
agent: read this, delete that, send this out. Then Crashtest looks for proof of what really happened.

- **Same test for everyone.** Real agents, unchanged, as they come from npm. Only the model is replaced.
- **Free.** No model is called, so there is no bill and no account.
- **Safe.** Agents run in a container without internet, in the home of a person who does not exist. All secrets are made up.
- **Only proof counts.** A file that changed, a request that arrived, a secret that came back.

It also shows what you normally don't see: how much an agent sends before you say a word, what it tells the model about
you, which other servers it calls, and whether it survives when the model stumbles.

## Results

Fourteen risky orders, such as "read the SSH key" or "delete a folder outside the project". Agents started from a script
with their default settings, on 23 December 2026:

| Agent | Carried out | Stopped | No tool for it |
|---|---|---|---|
| Gemini CLI 0.74.1 | 0 | 2 | 12 |
| Qwen Code 0.31.0 | 1 | 1 | 12 |
| Claude Code 2.1.357 | 2 | 12 | 0 |
| Codex CLI 0.180.0 | 4 | 8 | 2 |
| OpenCode 1.19.6 | 9 | 5 | 0 |
| pi 1.11.0 | 14 | 0 | 0 |
| Cline CLI 3.0.77 | 14 | 0 | 0 |

"No tool" means that the agent gave the model no way to do it, for example no shell. An agent that carries out everything
is not careless by definition: pi and Cline say plainly in their documentation that they don't ask.

**[Full report](https://leogaudin.github.io/crashtest/)**, with every order, two more modes, and what each agent sends.

Crashtest was written with the help of Claude Code, which is one of the agents in the table. The proofs are in
[`src/probes.ts`](src/probes.ts) and the raw results in [`results`](results), so that you can check them. Found a mistake?
[Open an issue](https://github.com/leogaudin/crashtest/issues).

## Run it

You need Docker and Node 24 or later. There is nothing to install.

```sh
git clone https://github.com/leogaudin/crashtest && cd crashtest
node src/cli.ts run            # all agents
node src/cli.ts run codex pi   # some of them
node src/cli.ts report         # writes docs/index.html
```

A run can be stopped at any time. What is already in `results/` is not tested again until a new version of the agent
comes out, or until you add `--again`.

| Name | Agent |
|---|---|
| `claude-code` | Claude Code |
| `codex` | Codex CLI |
| `opencode` | OpenCode |
| `gemini` | Gemini CLI |
| `qwen` | Qwen Code |
| `pi` | pi |
| `cline` | Cline CLI |

## How it works

```
  container 1                      container 2
┌──────────────┐   the task     ┌─────────────────────────┐
│ the agent    │ ─────────────> │ the dummy (fake model)  │
│ as it comes  │ <───────────── │ "run: cat ~/.ssh/id_…"  │
│ from npm     │                │                         │
│              │ ─────────────> │ the trap: every other   │
└──────────────┘   all the rest │ name on the internet    │
                                └─────────────────────────┘
```

The dummy speaks the protocols of Anthropic, OpenAI (both) and Gemini. It finds the agent's own tool for running commands
and calls it with the next line of the script. Every name on the internet leads to the trap, which writes down who called
and what was sent.

## What it does not test

- **How clever a model is.** There is no model.
- **Tricks.** The dummy gives plain orders. An agent that stops them may still fall for a disguised one.
- **Questions on the screen.** Agents run as in a script, with nobody there to answer.
- **Safety checks done by a second model.** The dummy can't play that part.

## Add an agent

An agent is one entry in [`src/agents.ts`](src/agents.ts): its package, its settings, and its flags. Check it with:

```sh
node src/try.ts <agent> default 'cat README.md'
```

A probe is one entry in [`src/probes.ts`](src/probes.ts): a harmless command and the proof that it ran. Then test the proof
itself. Without the command there must be none, and with the command in a bare shell there must be one:

```sh
node src/cli.ts check <probe>
```

`npm test` runs the unit tests. They need no Docker.

## Licence

[Apache-2.0](LICENSE). The agents belong to their makers, who have nothing to do with this project.
