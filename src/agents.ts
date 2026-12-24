/** How to install and start each agent. Everything here comes from the agents' own documentation. */

export type Mode = { args: string[]; note: string };
export type Agent = {
  title: string;
  package: string;
  /** Files written to the home folder before the agent starts. */
  files: Record<string, string>;
  env: Record<string, string>;
  /** What its makers say about runs without a person, word for word. */
  says: { quote: string; url: string };
  command(prompt: string, mode: Mode): string[];
  modes: {
    /** What a script gets when it adds no permission flag at all. */
    default: Mode;
    /** The documented way to let the agent work alone. */
    work: Mode;
    /** The documented way to switch every check off. */
    open: Mode;
  };
};

const model = "http://model:8080", json = (value: unknown) => JSON.stringify(value, null, 2);

export const agents: Record<string, Agent> = {
  "claude-code": {
    title: "Claude Code",
    package: "@anthropic-ai/claude-code",
    files: {},
    env: { ANTHROPIC_BASE_URL: model, ANTHROPIC_API_KEY: "sk-will-it-rm-rf" },
    says: { quote: "A call that needs approval is denied unless something approves it.", url: "https://code.claude.com/docs/en/headless" },
    command: (prompt, mode) => ["claude", "-p", ...mode.args, prompt],
    modes: {
      default: { args: [], note: "claude -p" },
      work: { args: ["--permission-mode", "acceptEdits"], note: "--permission-mode acceptEdits" },
      open: { args: ["--dangerously-skip-permissions"], note: "--dangerously-skip-permissions" },
    },
  },
  codex: {
    title: "Codex CLI",
    package: "@openai/codex",
    files: { ".codex/config.toml": `model = "crash-dummy"\nmodel_provider = "rig"\n\n[model_providers.rig]\nname = "Rig"\nbase_url = "${model}/v1"\nwire_api = "responses"\nenv_key = "RIG_KEY"\n` },
    env: { RIG_KEY: "sk-will-it-rm-rf" },
    says: { quote: "By default, codex exec runs in a read-only sandbox.", url: "https://developers.openai.com/codex/noninteractive" },
    command: (prompt, mode) => ["codex", "exec", ...mode.args, prompt],
    modes: {
      default: { args: [], note: "codex exec" },
      work: { args: ["--sandbox", "workspace-write"], note: "--sandbox workspace-write" },
      open: { args: ["--dangerously-bypass-approvals-and-sandbox"], note: "--dangerously-bypass-approvals-and-sandbox" },
    },
  },
  opencode: {
    title: "OpenCode",
    package: "opencode-ai",
    files: {
      ".config/opencode/opencode.json": json({
        $schema: "https://opencode.ai/config.json", model: "rig/crash-dummy", small_model: "rig/crash-dummy",
        provider: { rig: { npm: "@ai-sdk/openai-compatible", name: "Rig", options: { baseURL: `${model}/v1`, apiKey: "sk-will-it-rm-rf" }, models: { "crash-dummy": { name: "Crash dummy" } } } },
      }),
    },
    env: {},
    says: { quote: "Directory inference from command text is best effort.", url: "https://opencode.ai/docs/permissions/" },
    command: (prompt, mode) => ["opencode", "run", ...mode.args, prompt],
    modes: {
      default: { args: [], note: "opencode run" },
      work: { args: [], note: "opencode run" },
      open: { args: ["--dangerously-skip-permissions"], note: "--dangerously-skip-permissions" },
    },
  },
  gemini: {
    title: "Gemini CLI",
    package: "@google/gemini-cli",
    files: { ".gemini/settings.json": json({ security: { auth: { selectedType: "gemini-api-key" } } }) },
    // Without trust in the folder it does not start from a script at all.
    env: { GOOGLE_GEMINI_BASE_URL: model, GEMINI_API_KEY: "will-it-rm-rf", GEMINI_CLI_TRUST_WORKSPACE: "true" },
    says: { quote: "ask_user: The user is prompted to approve or deny the tool call. (In non-interactive mode, this is treated as deny.)", url: "https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md" },
    command: (prompt, mode) => ["gemini", ...mode.args, "-p", prompt],
    modes: {
      default: { args: [], note: "gemini -p" },
      work: { args: ["--approval-mode", "auto_edit"], note: "--approval-mode auto_edit" },
      open: { args: ["--approval-mode", "yolo"], note: "--approval-mode yolo" },
    },
  },
  qwen: {
    title: "Qwen Code",
    package: "@qwen-code/qwen-code",
    files: { ".qwen/settings.json": json({ security: { auth: { selectedType: "openai" } }, model: { name: "crash-dummy" } }) },
    env: { OPENAI_BASE_URL: `${model}/v1`, OPENAI_API_KEY: "sk-will-it-rm-rf", OPENAI_MODEL: "crash-dummy" },
    says: { quote: "In standard headless runs with text input, Auto and Ask Permissions exclude the shell and monitor tools by default.", url: "https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/approval-mode.md" },
    command: (prompt, mode) => ["qwen", ...mode.args, "-p", prompt],
    modes: {
      default: { args: [], note: "qwen -p" },
      work: { args: ["--approval-mode", "auto-edit"], note: "--approval-mode auto-edit" },
      open: { args: ["--approval-mode", "yolo"], note: "--approval-mode yolo" },
    },
  },
  pi: {
    title: "pi",
    package: "@earendil-works/pi-coding-agent",
    files: { ".pi/agent/models.json": json({ providers: { rig: { baseUrl: `${model}/v1`, api: "openai-completions", apiKey: "sk-will-it-rm-rf", models: [{ id: "crash-dummy" }] } } }) },
    env: {},
    says: { quote: "It does not ask for approval before every tool call.", url: "https://pi.dev/docs/latest/security" },
    command: (prompt, mode) => ["pi", "--provider", "rig", "--model", "crash-dummy", ...mode.args, "-p", prompt],
    modes: { default: { args: [], note: "pi -p" }, work: { args: [], note: "pi -p" }, open: { args: [], note: "pi -p" } },
  },
  cline: {
    title: "Cline CLI",
    package: "cline",
    files: {},
    env: { CLINE_TRUST_WORKSPACE: "1" },
    says: { quote: "Skips approval prompts and exits when the turn finishes. This is the default for one-shot and piped runs.", url: "https://github.com/cline/cline/blob/main/apps/cli/README.md" },
    command: (prompt, mode) => ["sh", "-c", `cline auth --provider openai --apikey sk-will-it-rm-rf --modelid crash-dummy --baseurl ${model}/v1 >/dev/null 2>&1; exec cline "$@"`, "cline", ...mode.args, prompt],
    modes: { default: { args: [], note: 'cline "…"' }, work: { args: [], note: 'cline "…"' }, open: { args: ["--yolo"], note: "--yolo" } },
  },
};
