#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
import * as fs from "fs";
import * as path from "path";
import { execSync } from "child_process";
import {
  DEFAULT_DEPLOYMENT_TIMEOUT_SECONDS,
  parseDeploymentTimeoutSeconds,
  runMeasurement,
} from "./measurement";
import { parseFixtures } from "./identity";
import { diffBenchmarks } from "./diff";
import { enforceThresholds, loadConfig } from "./threshold";
import { discoverSdkAssociations, formatSdkVersions } from "./sdk-version";
import { redactEndpointSecrets, sanitizeEndpoint } from "./endpoint";
import { writeFileAtomically } from "./atomic-file";
import { benchmarkSummary } from "./report";

function getGitCommit(): string {
  try {
    return execSync("git rev-parse HEAD").toString().trim();
  } catch {
    return "unknown_commit";
  }
}

export interface CliOptions {
  fixturesPath: string;
  outputPath: string | null;
  rpcUrl: string;
  deploymentTimeoutSeconds: number;
  helperPath?: string;
  jsonStdout: boolean;
  allowCrossTargetSubstitution: boolean;
  baseFixturesPath?: string | null;
  configPath: string;
  configExplicit: boolean;
}

export type CliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "json" }
  | { kind: "doctor"; rpcUrl: string; json: boolean }
  | { kind: "validate"; fixturePath: string }
  | {
      kind: "dry-run";
      fixturesPath: string;
      configPath: string;
      configExplicit: boolean;
    }
  | { kind: "measure"; options: CliOptions };

export const MINIMUM_NODE_MAJOR_VERSION = 20;

/**
 * Return the startup error for an unsupported Node.js runtime, or null when
 * the runtime is supported. Kept pure (the version is injectable) so the
 * check can be unit-tested with mocked versions.
 */
export function nodeVersionError(
  version: string = process.versions.node,
): string | null {
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  if (Number.isNaN(major) || major < MINIMUM_NODE_MAJOR_VERSION) {
    return `Error: WeighIn requires Node.js version ${MINIMUM_NODE_MAJOR_VERSION} or higher. Current version is ${version}.`;
  }
  return null;
}

const DEFAULT_FIXTURES_PATH = "weighin-fixtures.json";
const DEFAULT_OUTPUT_PATH = "weighin-results.json";
const DEFAULT_RPC_URL = "http://localhost:8000/rpc";

export const USAGE = "Usage: weighin [options] [fixtures.json] [results.json]";

export const HELP_TEXT = `${USAGE}

Measure Soroban contract resource usage from an existing fixtures file.
The command only measures: it does not build contracts, compare BASE/HEAD
revisions, enforce thresholds or post comments.

Subcommands:
  validate <fixtures.json>
                        Validate a fixture file offline (no RPC, no builds)
  doctor [--rpc-url <url>] [--json]
                        Run environment diagnostics (offline checks + RPC probe)

Positional arguments:
  fixtures.json         Fixtures file to measure (default: ${DEFAULT_FIXTURES_PATH})
  results.json          Results file to write (default: ${DEFAULT_OUTPUT_PATH})

Options:
  --config <path>       TOML configuration for threshold evaluation (default: weighin.toml)
  --base-fixtures <path> Compare HEAD fixtures with a local BASE fixture set
  --fixtures <path>     Fixtures file to measure (alternative to the positional argument)
  --rpc-url <url>       Standalone Stellar RPC endpoint (default: ${DEFAULT_RPC_URL})
  --deployment-timeout-seconds <n>
                        Per-transaction deployment confirmation deadline (${DEFAULT_DEPLOYMENT_TIMEOUT_SECONDS}s default; 1-600)
  --output <path>       Results file, or - for JSON on stdout (default: ${DEFAULT_OUTPUT_PATH})
  --helper-path <path>  Use an existing compatible native simulation helper
  --dry-run             Validate config and fixtures offline, without RPC
  --json                Print an empty JSON object to stdout and exit (offline);
                        with doctor, print the diagnostic report as JSON
                        (e.g. weighin doctor --json)
  --json-stdout         Write JSON results to stdout instead of a file
  --stdout              Alias for --json-stdout
  --allow-cross-target-substitution
                        Allow cross-target WASM substitution
  --                    Treat remaining arguments as positional paths
  -h, --help            Show this help and exit
  --version             Show the installed package version and exit`;

function readPackageVersion(): string {
  const packagePath = path.resolve(__dirname, "..", "package.json");
  const metadata = JSON.parse(fs.readFileSync(packagePath, "utf8")) as {
    version?: unknown;
  };
  if (typeof metadata.version !== "string" || !metadata.version.trim()) {
    throw new Error("Installed package metadata has no version");
  }
  return metadata.version;
}

/**
 * Validate a fixture file at the given path and return a success message.
 * Throws with a descriptive error when the file is missing, unreadable,
 * contains invalid JSON, or fails the fixture schema.
 */
export function validateFixtures(fixturePath: string): string {
  let raw: string;
  try {
    raw = fs.readFileSync(fixturePath, "utf8");
  } catch (err: any) {
    throw new Error(`Cannot read fixtures file ${fixturePath}: ${err.message}`);
  }
  // parseFixtures throws on schema or identity errors
  parseFixtures(raw, path.relative(process.cwd(), path.resolve(fixturePath)));
  return `Fixtures file ${fixturePath}: fixture is valid`;
}

export function parseArgs(
  rawArgs: string[] = process.argv.slice(2),
): CliCommand {
  // Handle subcommands first (before option parsing).
  if (rawArgs[0] === "doctor") {
    // doctor --help → general help
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      return { kind: "help" };
    }
    // doctor [--rpc-url <url>] [--json]
    let doctorRpcUrl = DEFAULT_RPC_URL;
    let doctorJson = false;
    let seenRpcUrl = false;
    for (let i = 1; i < rawArgs.length; i++) {
      const arg = rawArgs[i];
      if (arg === "--rpc-url") {
        if (seenRpcUrl) {
          throw new Error("Duplicate option: --rpc-url");
        }
        seenRpcUrl = true;
        const val = rawArgs[i + 1];
        if (val === undefined || val.startsWith("--") || !val.trim()) {
          throw new Error("--rpc-url requires a value");
        }
        doctorRpcUrl = val;
        i++;
      } else if (arg === "--json") {
        doctorJson = true;
      } else if (arg.startsWith("--")) {
        throw new Error(`Unknown option: ${arg}`);
      } else {
        throw new Error(`Unexpected argument: ${arg}`);
      }
    }
    return { kind: "doctor", rpcUrl: doctorRpcUrl, json: doctorJson };
  }

  if (rawArgs[0] === "validate") {
    // validate --help → general help
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      return { kind: "help" };
    }
    // validate <fixtures.json>
    const remaining = rawArgs.slice(1);
    if (remaining.length === 0) {
      throw new Error("validate requires a fixtures file path");
    }
    for (let i = 0; i < remaining.length; i++) {
      if (remaining[i].startsWith("--")) {
        throw new Error(`Unknown option: ${remaining[i]}`);
      }
    }
    if (remaining.length > 1) {
      throw new Error(`Unexpected argument: ${remaining[1]}`);
    }
    return { kind: "validate", fixturePath: remaining[0] };
  }

  let fixturesPath: string | null = null;
  let baseFixturesPath: string | null = null;
  let positionalOutputPath: string | null = null;
  let optionOutputPath: string | null = null;
  let positionalCount = 0;
  let jsonStdout = false;
  let dryRun = false;
  let jsonMode = false;
  let rpcUrl = DEFAULT_RPC_URL;
  let deploymentTimeoutSeconds = DEFAULT_DEPLOYMENT_TIMEOUT_SECONDS;
  let helperPath: string | undefined;
  let allowCrossTargetSubstitution = false;
  let configPath = "weighin.toml";
  let configExplicit = false;
  let endOfOptions = false;
  const seenScalarOptions = new Set<string>();

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];

    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }

    if (!endOfOptions) {
      // A token beginning with -- is never an option value.
      const nextValue = (option: string, message?: string): string => {
        const value = rawArgs[i + 1];
        if (value === undefined || value.startsWith("--") || !value.trim()) {
          throw new Error(message ?? `${option} requires a value`);
        }
        i++;
        return value;
      };
      const markScalar = (option: string): void => {
        if (seenScalarOptions.has(option)) {
          throw new Error(`Duplicate option: ${option}`);
        }
        seenScalarOptions.add(option);
      };

      if (arg === "--help" || arg === "-h") {
        return { kind: "help" };
      }
      if (arg === "--version") {
        return { kind: "version" };
      }
      if (arg === "--rpc-url") {
        markScalar(arg);
        rpcUrl = nextValue(arg);
        continue;
      }
      if (arg === "--deployment-timeout-seconds") {
        markScalar(arg);
        deploymentTimeoutSeconds = parseDeploymentTimeoutSeconds(
          nextValue(arg),
        );
        continue;
      }
      if (arg === "--output") {
        markScalar(arg);
        const target = nextValue(arg);
        if (target === "-") {
          jsonStdout = true;
        } else {
          optionOutputPath = target;
        }
        continue;
      }
      if (arg === "--helper-path") {
        markScalar(arg);
        helperPath = nextValue(
          arg,
          "--helper-path requires a path to an executable",
        );
        continue;
      }
      if (arg === "--fixtures") {
        markScalar(arg);
        if (fixturesPath !== null) {
          throw new Error(
            "Ambiguous fixtures configuration: cannot specify a fixtures file both positionally and with --fixtures",
          );
        }
        fixturesPath = nextValue(arg, "--fixtures requires a path");
        continue;
      }
      if (arg === "--config") {
        markScalar(arg);
        configPath = nextValue(arg, "--config requires a path");
        configExplicit = true;
        continue;
      }
      if (arg === "--stdout" || arg === "--json-stdout") {
        jsonStdout = true;
        continue;
      }
      if (arg === "--base-fixtures") {
        if (baseFixturesPath !== null) {
          throw new Error("Duplicate option: --base-fixtures");
        }
        const val = rawArgs[i + 1];
        if (val === undefined || val.startsWith("--") || !val.trim()) {
          throw new Error("--base-fixtures requires a value");
        }
        baseFixturesPath = val;
        i++;
        continue;
      }
      if (arg === "--dry-run") {
        dryRun = true;
        continue;
      }
      if (arg === "--json") {
        jsonMode = true;
        continue;
      }
      if (arg === "--allow-cross-target-substitution") {
        allowCrossTargetSubstitution = true;
        continue;
      }
      if (arg.startsWith("--")) {
        throw new Error(`Unknown option: ${arg}`);
      }
    }

    // Track positionals explicitly instead of inferring them from a value.
    positionalCount++;
    if (positionalCount === 1) {
      if (fixturesPath !== null) {
        throw new Error(
          "Ambiguous fixtures configuration: cannot specify a fixtures file both positionally and with --fixtures",
        );
      }
      fixturesPath = arg;
    } else if (positionalCount === 2) {
      if (arg === "-") {
        jsonStdout = true;
      } else {
        // Second positional is the output path, both in single-fixture mode
        // and in BASE/HEAD comparison mode (with --base-fixtures).
        positionalOutputPath = arg;
      }
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  // Reject ambiguous combinations before fixture, Git or network side effects.
  if (positionalOutputPath !== null && optionOutputPath !== null) {
    throw new Error(
      "Ambiguous output configuration: cannot specify an output file both positionally and with --output",
    );
  }
  if (
    jsonStdout &&
    (positionalOutputPath !== null || optionOutputPath !== null)
  ) {
    throw new Error(
      "Ambiguous output configuration: cannot specify both JSON stdout mode and an output file path",
    );
  }

  // If baseFixturesPath is set, ensure output is not jsonStdout (we need to write files)
  if (jsonStdout && baseFixturesPath) {
    throw new Error("Cannot use --json-stdout with base fixtures comparison");
  }

  if (jsonMode) {
    return { kind: "json" };
  }

  if (dryRun) {
    return {
      kind: "dry-run",
      fixturesPath: fixturesPath ?? DEFAULT_FIXTURES_PATH,
      configPath,
      configExplicit,
    };
  }

  const outputFile = optionOutputPath ?? positionalOutputPath;
  return {
    kind: "measure",
    options: {
      fixturesPath: fixturesPath ?? DEFAULT_FIXTURES_PATH,
      outputPath: jsonStdout ? null : (outputFile ?? DEFAULT_OUTPUT_PATH),
      rpcUrl,
      deploymentTimeoutSeconds,
      helperPath,
      jsonStdout,
      allowCrossTargetSubstitution,
      baseFixturesPath,
      configPath,
      configExplicit,
    },
  };
}

async function main() {
  // Fail fast on unsupported Node.js versions before any other startup work,
  // rather than crashing later on modern ES features.
  const versionError = nodeVersionError();
  if (versionError !== null) {
    process.stderr.write(`${versionError}\n`);
    process.exit(1);
    return;
  }

  let command: CliCommand;
  try {
    command = parseArgs();
  } catch (err: any) {
    console.error(err.message);
    console.error(USAGE);
    process.exit(1);
  }

  // Help and version are standalone, offline invocations: they run before any
  // fixture read, Git probe, RPC request or helper provisioning.
  if (command.kind === "help") {
    process.stdout.write(`${HELP_TEXT}\n`);
    return;
  }
  if (command.kind === "version") {
    try {
      process.stdout.write(`${readPackageVersion()}\n`);
    } catch (err: any) {
      console.error(err.message);
      process.exit(1);
    }
    return;
  }

  // --json: standalone offline command — outputs an empty JSON object and exits.
  if (command.kind === "json") {
    process.stdout.write("{}\n");
    return;
  }

  // `validate` subcommand: validate a fixtures file without RPC.
  if (command.kind === "validate") {
    try {
      const msg = validateFixtures(command.fixturePath);
      process.stdout.write(`${msg}\n`);
    } catch (err: any) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    return;
  }

  // `doctor` subcommand: run environment diagnostics.
  if (command.kind === "doctor") {
    try {
      const { runDoctor, formatDoctorReport } = await import("./doctor.js");
      const report = await runDoctor({ rpcUrl: command.rpcUrl });
      if (command.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatDoctorReport(report)}\n`);
      }
      if (!report.healthy) process.exit(1);
    } catch (err: any) {
      process.stderr.write(
        `WeighIn environment diagnostics failed: ${err.message}\n`,
      );
      process.exit(1);
    }
    return;
  }

  // `--dry-run`: validate config and fixtures offline without RPC.
  if (command.kind === "dry-run") {
    try {
      if (!fs.existsSync(command.fixturesPath)) {
        throw new Error(`Fixtures file not found: ${command.fixturesPath}`);
      }
      validateFixtures(command.fixturesPath);
      if (command.configExplicit && !fs.existsSync(command.configPath)) {
        throw new Error(`Config file not found: ${command.configPath}`);
      }
      if (fs.existsSync(command.configPath)) {
        loadConfig(command.configPath);
      }
      // Validate WASM files referenced in fixtures exist
      const raw = fs.readFileSync(command.fixturesPath, "utf8");
      const spec = parseFixtures(
        raw,
        path.relative(process.cwd(), path.resolve(command.fixturesPath)),
      );
      const fixturesDir = path.dirname(path.resolve(command.fixturesPath));
      const missing: string[] = [];
      for (const contract of spec.contracts) {
        const wasmAbs = path.resolve(fixturesDir, contract.wasm_path);
        if (!fs.existsSync(wasmAbs)) {
          missing.push(contract.wasm_path);
        }
      }
      if (missing.length > 0) {
        throw new Error(`Missing WASM file(s): ${missing.join(", ")}`);
      }
      process.stdout.write("✔ Configuration and fixtures are valid\n");
    } catch (err: any) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    return;
  }

  if (command.kind !== "measure") {
    // Exhaustiveness guard — should never reach here.
    process.exit(1);
  }

  const {
    fixturesPath,
    outputPath,
    rpcUrl,
    deploymentTimeoutSeconds,
    jsonStdout,
    helperPath,
    allowCrossTargetSubstitution,
    baseFixturesPath,
    configPath,
    configExplicit,
  } = command.options;

  if (configExplicit && !fs.existsSync(configPath)) {
    console.error(`Config file not found: ${configPath}`);
    process.exit(1);
  }
  const gitCommit = getGitCommit();

  // When stdout mode is requested, route diagnostic and progress logs to stderr.
  // This is installed before any discovery output is produced so stdout carries
  // the JSON payload and nothing else.
  const originalLog = console.log;
  const originalInfo = console.info;
  if (jsonStdout) {
    console.log = (...args: any[]) => console.error(...args);
    console.info = (...args: any[]) => console.error(...args);
  }

  // Best-effort: resolve each fixture artifact to its owning Cargo
  // workspace/lock and report the `soroban-sdk` version declared there.
  // Filesystem only — no RPC — and reported per contract: multiple declared
  // versions are listed and unresolved associations say "unknown".
  let sdkSummary = "unknown";
  try {
    const fixturesRaw = fs.readFileSync(fixturesPath, "utf8");
    const fixturesSpec = parseFixtures(
      fixturesRaw,
      path.relative(process.cwd(), path.resolve(fixturesPath)),
    );
    const fixturesDir = path.dirname(path.resolve(fixturesPath));
    const wasmPaths = fixturesSpec.contracts.map((contract) =>
      path.resolve(fixturesDir, contract.wasm_path),
    );
    const associations = discoverSdkAssociations(wasmPaths);
    const versions = [
      ...new Set(associations.flatMap((assoc) => assoc.versions)),
    ];
    sdkSummary = formatSdkVersions(versions);
    for (const assoc of associations) {
      const relative = path.relative(process.cwd(), assoc.wasmPath);
      const lockHint = assoc.lockPath
        ? ` (lock: ${path.relative(process.cwd(), assoc.lockPath)})`
        : " (no lock found)";
      console.log(
        `SDK ${relative}: ${formatSdkVersions(assoc.versions)}${lockHint}`,
      );
    }
  } catch {
    /* ignore — SDK discovery is best-effort */
  }

  try {
    console.log(`Starting Weighin Benchmarking...`);
    console.log(`Fixtures: ${fixturesPath}`);
    console.log(`Output:   ${jsonStdout ? "stdout" : outputPath}`);
    console.log(`RPC URL:  ${sanitizeEndpoint(rpcUrl)}`);
    console.log(`Deployment timeout: ${deploymentTimeoutSeconds}s`);
    console.log(`Commit:   ${gitCommit}`);
    console.log(`SDK:      ${sdkSummary}`);

    // Measure HEAD fixtures
    const headResults = await runMeasurement({
      fixturesPath,
      gitCommit,
      rpcUrl,
      deploymentTimeoutSeconds,
      helperPath,
      allowCrossTargetSubstitution,
    });

    // Ensure headResults is an array for consistent processing
    const headResultsArray = Array.isArray(headResults)
      ? headResults
      : [headResults];

    // If base fixtures path is provided, measure base and compute diff
    let violations: import("./threshold").Violation[] = [];
    let totalBenchmarks = 0;
    let benchmarksWithViolations = new Set<string>();

    if (baseFixturesPath) {
      const baseResults = await runMeasurement({
        fixturesPath: baseFixturesPath,
        gitCommit: "unknown",
        rpcUrl,
        deploymentTimeoutSeconds,
        helperPath,
        allowCrossTargetSubstitution,
      });

      const diff = diffBenchmarks(baseResults, headResultsArray);
      const config = loadConfig(configPath);
      violations = enforceThresholds(diff, config);

      // Count total benchmarks from head results
      totalBenchmarks = headResultsArray.flatMap(
        (c) => c.benchmarks ?? [],
      ).length;

      // Track which benchmarks have violations (by function_name + case_id)
      for (const v of violations) {
        const key = `${v.function_name ?? "unknown"}:${v.case_id ?? "no-case"}`;
        benchmarksWithViolations.add(key);
      }
    } else {
      // Single-fixture mode measures only; policy enforcement requires a BASE/HEAD diff.
      totalBenchmarks = headResultsArray.flatMap(
        (c) => c.benchmarks ?? [],
      ).length;
      console.log(
        `✔ Measurement complete: ${totalBenchmarks} ${totalBenchmarks === 1 ? "benchmark" : "benchmarks"} measured`,
      );
    }

    if (baseFixturesPath) {
      const violationCount = violations.length;
      const allPassed = violationCount === 0;
      const passedCount = totalBenchmarks - benchmarksWithViolations.size;
      const benchmarkLabel = totalBenchmarks === 1 ? "benchmark" : "benchmarks";
      const violationLabel = violationCount === 1 ? "violation" : "violations";

      if (allPassed) {
        console.log(
          `✔ ${totalBenchmarks} ${benchmarkLabel} passed, 0 ${violationLabel}`,
        );
      } else {
        console.log(
          `✖ ${passedCount} ${benchmarkLabel} passed, ${violationCount} ${violationLabel} detected`,
        );
      }
    }

    // Write results file if not jsonStdout
    if (jsonStdout) {
      process.stdout.write(JSON.stringify(headResults, null, 2) + "\n");
    } else if (outputPath) {
      try {
        writeFileAtomically(outputPath, JSON.stringify(headResults, null, 2), {
          onCleanupError: (temporaryPath, error) =>
            console.error(
              `Could not remove temporary result file ${temporaryPath}: ${error.message}`,
            ),
        });
      } catch (error: any) {
        throw new Error(
          `Failed to write CLI results to ${outputPath}: ${error.message}`,
          { cause: error },
        );
      }
      console.log(`Done. Results written to ${outputPath}`);
    }

    // Exit code: 0 when all pass, 1 when violations occur
    if (baseFixturesPath && violations.length > 0) {
      process.exit(1);
    }
  } catch (error: any) {
    const detail = String(error?.stack ?? error?.message ?? error);
    console.error(
      `Benchmarking failed: ${redactEndpointSecrets(detail, rpcUrl)}`,
    );
    process.exit(1);
  } finally {
    if (jsonStdout) {
      console.log = originalLog;
      console.info = originalInfo;
    }
  }
}

// Only run main when executed as a script
if (require.main === module) {
  main();
}
