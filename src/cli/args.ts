import { parseArgs } from "node:util";
import { startScanSchema, type StartScanInput } from "../shared/contracts";
import { safe } from "./display";
import { DOCKER_INSTALL_URL } from "../shared/pentest";
import { MAX_APK_PARTS } from "../shared/android-artifacts";
import { mobileHelp, validateMobile } from "./mobile";
import { pentestUsage } from "./pentest";

const providerFlags = ["openai", "anthropic", "codex", "claude-code"] as const;
export function parseCli(args: string[]) {
  return parseArgs({ args, allowPositionals: true, strict: true, options: {
    help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
    json: { type: "boolean" }, sarif: { type: "boolean" }, "no-open": { type: "boolean" }, all: { type: "boolean" },
    openai: { type: "boolean" }, anthropic: { type: "boolean" },
    codex: { type: "boolean" }, "claude-code": { type: "boolean" },
    provider: { type: "string" }, port: { type: "string" }, home: { type: "string" }, model: { type: "string" },
    workers: { type: "string" }, steps: { type: "string" }, reasoning: { type: "string" },
    context: { type: "string" }, diff: { type: "string" }, "max-tokens": { type: "string" }, "fail-on": { type: "string" }, state: { type: "string" },
    severity: { type: "string" },
    config: { type: "string" }, target: { type: "string" }, name: { type: "string" }, scope: { type: "string" },
    "authorized-by": { type: "string" }, reference: { type: "string" }, "confirm-authorized": { type: "boolean" },
    minutes: { type: "string" }, usd: { type: "string" }, poc: { type: "string" }, source: { type: "string" },
    "review-identity": { type: "boolean" },
    baseline: { type: "string" }, "include-unproven": { type: "boolean" }, "dry-run": { type: "boolean" },
  } });
}
export type CliValues = ReturnType<typeof parseCli>["values"];
export function scanOptions(values: CliValues): Omit<StartScanInput, "path"> {
  const selected = providerFlags.filter(flag => values[flag]);
  if (selected.length + (values.provider !== undefined ? 1 : 0) > 1) {
    throw new Error("Choose one provider: --codex, --claude-code, --openai, --anthropic, or --provider ID.");
  }
  const options: Record<string, unknown> = {};
  for (const key of ["provider", "model", "workers", "steps", "reasoning", "context"] as const) {
    if (values[key] !== undefined) options[key] = key === "workers" || key === "steps" ? Number(values[key]) : values[key];
  }
  if (values.diff !== undefined) options.diffBase = values.diff;
  if (values["max-tokens"] !== undefined) options.maxScanTokens = Number(values["max-tokens"]);
  if (selected[0]) options.provider = selected[0];
  return startScanSchema.omit({ path: true }).parse(options);
}

const aliases: Record<string, string> = { history: "scans", list: "findings", settings: "config", doctor: "providers", pentests: "pentest" };
export const commandName = (name?: string): string | undefined => name === undefined ? undefined : aliases[name] ?? name;
const pentestActionFlags: Record<string, string[]> = {
  list: ["json"],
  show: ["json"],
  create: ["config", "target", "name", "scope", "authorized-by", "reference", "confirm-authorized", "minutes", "usd", "max-tokens", "poc", "source", "provider", "model", "dry-run", "json"],
  run: ["config", "target", "name", "scope", "authorized-by", "reference", "confirm-authorized", "minutes", "usd", "max-tokens", "poc", "source", "provider", "model", "dry-run", "json", "sarif", "baseline", "fail-on", "include-unproven"],
  resume: ["confirm-authorized", "dry-run", "json", "sarif", "fail-on", "baseline", "include-unproven"],
  stop: ["json"],
  report: ["json", "sarif", "include-unproven"],
  diff: ["json", "baseline"],
};
const pentestActions = Object.keys(pentestActionFlags);
const pentestFlags = [...new Set(Object.values(pentestActionFlags).flat())];
const commands: Record<string, { usage: string; description: string; flags: string[]; min: number; max: number }> = {
  scan: { usage: "scan [directory]", description: "Scan the current directory, or a supplied project path.\n\nProvider: --codex | --claude-code | --openai | --anthropic | --provider ID\nOptions:  --model ID --workers 1..100 --steps 1..30 --diff REF --max-tokens N\n          --reasoning LEVEL --context TEXT --fail-on SEVERITY --json | --sarif\n\nExamples:\n  openhack scan\n  openhack scan --codex\n  openhack scan --claude-code\n  openhack scan --diff main --sarif\n  openhack scan ../project --openai --model gpt-5-mini\n\nProvider shortcuts apply only to this scan; they do not change saved settings.\nExit codes: 0 complete, 1 failed/partial, 2 fail-on threshold, 130 cancelled.", flags: [...providerFlags, "provider", "model", "workers", "steps", "reasoning", "context", "diff", "max-tokens", "fail-on", "json", "sarif"], min: 0, max: 1 },
  dashboard: { usage: "dashboard [start|stop|status]", description: "Without an action, run in the foreground until Ctrl+C.\nstart: start/reuse the background dashboard and open it.\nstop: checkpoint active dashboard scans and stop the server.\nstatus: show whether the dashboard is running.\n\nOptions: --port PORT --no-open (start/foreground) --json (status/stop)", flags: ["port", "no-open", "json"], min: 0, max: 1 },
  scans: { usage: "scans [directory] [--all] [--json]", description: "List scans for the current directory. Supply a path for another project,\nor --all for all projects. Alias: history.", flags: ["all", "json"], min: 0, max: 1 },
  findings: { usage: "findings [directory] [--all] [--severity LEVEL] [--state STATE] [--json | --sarif]", description: "List current findings for the current directory, a supplied path, or --all projects.\nSeverity: critical, high, medium, low. State: open, resolved, dismissed.\nAlias: list.", flags: ["all", "severity", "state", "json", "sarif"], min: 0, max: 1 },
  show: { usage: "show <scan-id> [--json | --sarif]", description: "Show a saved scan from any project.", flags: ["json", "sarif"], min: 1, max: 1 },
  resume: { usage: "resume <scan-id> [--steps 1..30] [--fail-on LEVEL] [--json | --sarif]", description: "Resume unfinished work using its saved project, provider, model and settings.\nThe source snapshot must be unchanged. Ctrl+C saves a checkpoint.", flags: ["steps", "fail-on", "json", "sarif"], min: 1, max: 1 },
  status: { usage: "status <scan-id:finding-id> <open|resolved|dismissed> [--json]", description: "Update a finding's triage status. Use dashboard status for server status.", flags: ["json"], min: 2, max: 2 },
  note: { usage: "note <scan-id:finding-id> <text> [--json]", description: "Save a finding note. Quote text containing spaces; use an empty string to clear it.", flags: ["json"], min: 2, max: 2 },
  providers: { usage: "providers [--json]", description: "Check API-key configuration and existing Codex/Claude Code subscription logins.\nSubscription providers use the installed CLI login without extra configuration.\nAlias: doctor.", flags: ["json"], min: 0, max: 0 },
  config: { usage: "config [set <key> <value>] [--json]", description: "Show settings, or set provider, model, workers, steps, reasoning, context, port, maxScanUsd, maxScanTokens, updateCheck or telemetry.\nUse reasoning default to clear an override. updateCheck and telemetry take on or off. Configure API keys in the dashboard\nor with OPENAI_API_KEY / ANTHROPIC_API_KEY. Alias: settings.", flags: ["json"], min: 0, max: 3 },
  docker: { usage: "docker [status] [--json]", description: "Pentests run in a Docker sandbox.\nShows whether Docker is installed and running, and where to get it when it is missing.\nOpenHack does not install Docker for you.", flags: ["json"], min: 0, max: 1 },
  mobile: { usage: "mobile <action> [options]", description: mobileHelp, flags: ["json", "review-identity"], min: 0, max: MAX_APK_PARTS + 3 },
  pentest: { usage: "pentest <list|show|create|run|resume|stop|report|diff> [options]", description: "", flags: pentestFlags, min: 0, max: 5 },
  version: { usage: "version", description: "Print the installed OpenHack version.", flags: [], min: 0, max: 0 },
  update: { usage: "update [check] [--json]", description: "Download the newest OpenHack release, check it against its published checksum, and replace this copy.\nA running background dashboard is restarted on the new version. Refused while a scan or pentest is running.\ncheck: only say whether a newer version exists.\nTurn the automatic check off with: openhack config set updateCheck off", flags: ["json", "port"], min: 0, max: 1 },
};

/** Reject ignored options/extra arguments before touching storage or starting work. */
export function validateCli(positionals: string[], values: CliValues): void {
  const name = commandName(positionals[0]);
  const definition = name === undefined ? { flags: ["port", "no-open"], min: 0, max: 0, usage: "[--port PORT] [--no-open]" } : commands[name];
  if (!definition) throw new Error(`Unknown command: ${safe(name)}. Use openhack help.`);
  const allowed = new Set(["home", "help", "version", ...definition.flags]);
  for (const key of Object.keys(values)) if (!allowed.has(key)) throw new Error(`--${safe(key)} is not supported here. Use openhack help ${name ?? ""}.`);
  const count = Math.max(0, positionals.length - 1);
  if (count < definition.min || count > definition.max) throw new Error(`Usage: openhack ${definition.usage}`);
  if ((name === "scans" || name === "findings") && values.all && count) throw new Error("Choose a project directory or --all, not both.");
  if (values.json && values.sarif) throw new Error("Choose either --json or --sarif, not both.");
  if (name === "dashboard") {
    const action = positionals[1];
    if (action !== undefined && !["start", "stop", "status"].includes(action)) throw new Error("Use openhack dashboard start, stop, or status.");
    if (values["no-open"] && (action === "stop" || action === "status")) throw new Error("--no-open applies to starting the dashboard.");
    if (values.json && action !== "stop" && action !== "status") throw new Error("--json applies to dashboard status or stop.");
  }
  if (name === "update") {
    if (positionals[1] !== undefined && positionals[1] !== "check") throw new Error("Use openhack update or openhack update check.");
    if (values.json && positionals[1] !== "check") throw new Error("--json applies to openhack update check.");
  }
  if (name === "config" && count && (positionals[1] !== "set" || count !== 3)) throw new Error("Use openhack config or openhack config set <key> <value>.");
  if (name === "docker" && positionals[1] !== undefined && positionals[1] !== "status") throw new Error(positionals[1] === "install" ? `OpenHack does not install Docker. Get it from ${DOCKER_INSTALL_URL}, then run openhack docker status.` : "Use openhack docker status.");
  if (name === "mobile") validateMobile(positionals, values);
  if (name === "pentest") {
    const action = positionals[1] ?? "list";
    const allowed = pentestActionFlags[action];
    if (!allowed) throw new Error(`Use openhack pentest with one of: ${pentestActions.join(", ")}.`);
    for (const key of Object.keys(values)) {
      if (!["home", "help", "version", ...allowed].includes(key)) throw new Error(`--${safe(key)} is not supported for openhack pentest ${action}.`);
    }
    const extra = Math.max(0, positionals.length - 2);
    if (action === "run" && extra === 1) {
      const rejected = Object.keys(values).find(flag =>
        !["home", "help", "version", ...pentestActionFlags.resume!].includes(flag));
      if (rejected) throw new Error(`--${safe(rejected)} cannot change a saved pentest. Edit the engagement and confirm the scope first.`);
    }
    if (values["include-unproven"] && !values.sarif) throw new Error("--include-unproven applies to SARIF reports.");
    if (values.baseline !== undefined && (action !== "diff" && !values["fail-on"] || !values.baseline.trim())) {
      throw new Error("Specify a baseline for diff or use --baseline with --fail-on.");
    }
    if (values["fail-on"] !== undefined && !["critical", "high", "medium", "low"].includes(values["fail-on"])) throw new Error("Invalid severity for --fail-on.");
    const expected: Record<string, [number, number]> = {
      list: [0, 0], show: [1, 1], create: [0, 0], run: [0, 1], resume: [2, 2], stop: [2, 2], report: [2, 2], diff: [2, 2],
    };
    const [min, max] = expected[action]!;
    if (extra < min || extra > max) throw new Error(`Usage: openhack pentest ${action}${min === max && min > 0 ? ` <${action === "run" ? "id" : action === "show" || action === "create" ? "pentest-id" : "pentest-id run-id"}>` : " [options]"}`);
    if (action === "create" && !values.config && !values.target) throw new Error("Give an engagement file with --config FILE or a target with --target URL.");
    if (action === "run" && extra === 0 && !values.config && !values.target) throw new Error("Give a pentest ID, --config FILE or --target URL.");
    if (action === "run" && extra === 1 && (values.config || values.target)) throw new Error("Give either a saved pentest ID or --config/--target, not both.");
    if ((action === "create" || action === "run" && extra === 0) && values.provider !== undefined && values.model === undefined) throw new Error("Give --model with --provider.");
    if ((action === "create" || action === "run" && extra === 0) && values.model !== undefined && values.provider === undefined) throw new Error("Give --provider with --model.");
    if (action !== "create" && action !== "run" && (values["authorized-by"] !== undefined || values.reference !== undefined || values.scope !== undefined || values.name !== undefined || values.target !== undefined || values.config !== undefined || values.poc !== undefined || values.source !== undefined || values.minutes !== undefined || values.usd !== undefined || values["max-tokens"] !== undefined)) {
      throw new Error(`Engagement options apply to openhack pentest create or run, not ${action}.`);
    }
  }
}

export function helpFor(topic?: string): string {
  if (!topic || topic === "help") return help;
  const name = commandName(topic);
  if (name === "pentest") return `Usage: openhack ${pentestUsage()}\n\nGlobal: --home DIRECTORY --help --version\nData: ~/.openhack (or OPENHACK_HOME)\n`;
  const definition = commands[name!];
  if (!definition) throw new Error(`Unknown help topic: ${safe(topic)}. Use openhack help.`);
  return `Usage: openhack ${definition.usage}\n\n${definition.description}\n\nGlobal: --home DIRECTORY --help --version\nData: ~/.openhack (or OPENHACK_HOME)\n`;
}
export const help = `OpenHack — local source scanning and findings

Usage: openhack [command] [options]

Run openhack to open the local dashboard, starting it in the background if needed.

  scan [directory]             Scan the current directory or a supplied project
  scans [directory]            Scan history for this directory (--all for all)
  findings [directory]         Findings for this directory (--all for all)
  show <scan-id>               Show a saved scan
  resume <scan-id>             Resume unfinished work
  status <scan-id:finding-id> <open|resolved|dismissed>
  note <scan-id:finding-id> <text>
  dashboard [start|stop|status] Manage the dashboard; no action runs foreground
  providers                   Check provider availability (alias: doctor)
  config [set <key> <value>]   Show or update settings (alias: settings)
  docker [status]              Check Docker for pentests
  mobile <action>              Import and compare local Android build inventories
  pentest <action>             Run and automate authorized pentests (list, show, create, run, resume, stop, report, diff)
  update [check]               Update OpenHack to the newest release
  help [command]              Show command-specific help
  version                     Print installed version

Examples:
  openhack scan
  openhack scan --codex
  openhack scan --claude-code
  openhack scan --openai --model gpt-5-mini
  openhack scan --anthropic
  openhack dashboard stop
  openhack help scan
  openhack pentest run --config engagement.json --confirm-authorized --fail-on high

Scan provider shortcuts override the saved provider for that scan only.
Use --json on reports and lists for automation. Global: --home DIRECTORY -h -v
Data: ~/.openhack (or OPENHACK_HOME)
Use saved API keys, OPENAI_API_KEY / ANTHROPIC_API_KEY, or existing CLI logins.
Source excerpts are sent to the selected provider. No OpenHack account required.
One anonymous event is sent on install and on update: openhack config set telemetry off
`;
