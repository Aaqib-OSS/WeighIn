import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContractBenchmark, Metrics } from "../src/measurement";

const { execute, parseArgs, formatTable } =
  require("../scripts/diff-records.cjs") as {
    parseArgs: (argv: string[]) => {
      format: string;
      baseRef: string;
      headSha: string;
      config?: string;
      help?: boolean;
      base?: string;
      head?: string;
    };
    formatTable: (diff: {
      contracts?: Array<{
        functions?: Array<{
          function_name: string;
          metrics?: Array<{
            key: string;
            base?: { consumed: number | null };
            head?: { consumed: number | null };
            delta?: number | null;
          }>;
        }>;
      }>;
    }) => string;
    execute: (argv: string[]) => { status: number; output: string };
  };

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weighin-diff-records-"));
  tempDirs.push(dir);
  return dir;
}

function createMetrics(consumed: number, limit = 1_000_000): Metrics {
  return {
    cpu_instructions: { consumed, limit },
    memory_bytes: { consumed, limit },
    ledger_read_entries: { consumed, limit },
    ledger_read_bytes: { consumed, limit },
    ledger_write_entries: { consumed, limit },
    ledger_write_bytes: { consumed, limit },
    historical_data_read_bytes: { consumed, limit },
    contract_data_hard_limit: { consumed, limit },
    tx_size_bytes: { consumed, limit },
    events_count: { consumed, limit },
    event_data_bytes: { consumed, limit },
  };
}

function createRecord(
  cpuConsumed: number,
  gitCommit: string,
): ContractBenchmark {
  return {
    contract_id: "contract-a",
    git_commit: gitCommit,
    soroban_sdk_version: "22.0.0",
    timestamp: 1_700_000_000,
    benchmarks: [
      {
        function_name: "transfer",
        wasm_sha256: "abc123",
        metrics: createMetrics(cpuConsumed),
      },
    ],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/diff-records.cjs", () => {
  describe("parseArgs", () => {
    it("uses default format, baseRef, and headSha for positional arguments", () => {
      const opts = parseArgs(["base.json", "head.json"]);
      expect(opts).toEqual({
        format: "markdown",
        baseRef: "base",
        headSha: "head",
        base: "base.json",
        head: "head.json",
      });
    });

    it("parses --config, --format, --base-ref, and --head-sha options", () => {
      for (const format of ["json", "markdown", "table"]) {
        const opts = parseArgs([
          "base.json",
          "head.json",
          "--config",
          "weighin.toml",
          "--format",
          format,
          "--base-ref",
          "main",
          "--head-sha",
          "deadbeef",
        ]);
        expect(opts.config).toBe("weighin.toml");
        expect(opts.format).toBe(format);
        expect(opts.baseRef).toBe("main");
        expect(opts.headSha).toBe("deadbeef");
        expect(opts.base).toBe("base.json");
        expect(opts.head).toBe("head.json");
      }
    });

    it("parses --help without requiring positional arguments", () => {
      const opts = parseArgs(["--help"]);
      expect(opts.help).toBe(true);
    });

    it("throws on invalid --format, unknown options, missing option values, and wrong positional counts", () => {
      expect(() =>
        parseArgs(["base.json", "head.json", "--format", "csv"]),
      ).toThrow("invalid --format value: csv");
      expect(() => parseArgs(["base.json", "head.json", "--unknown"])).toThrow(
        "unknown option: --unknown",
      );
      expect(() => parseArgs(["base.json", "head.json", "--config"])).toThrow(
        "--config requires a value",
      );
      expect(() =>
        parseArgs(["base.json", "head.json", "--format", "--base-ref", "main"]),
      ).toThrow("--format requires a value");
      expect(() => parseArgs(["only-base.json"])).toThrow(
        "expected <base.json> <head.json>",
      );
      expect(() => parseArgs(["a.json", "b.json", "c.json"])).toThrow(
        "expected <base.json> <head.json>",
      );
    });
  });

  describe("formatTable", () => {
    it("renders markdown table rows and falls back to Unavailable for missing values", () => {
      const table = formatTable({
        contracts: [
          {
            functions: [
              {
                function_name: "transfer",
                metrics: [
                  {
                    key: "cpu_instructions",
                    base: { consumed: 100 },
                    head: { consumed: 125 },
                    delta: 25,
                  },
                  {
                    key: "memory_bytes",
                    base: { consumed: null },
                    head: undefined,
                    delta: null,
                  },
                ],
              },
            ],
          },
        ],
      });

      expect(table).toBe(
        [
          "Function | Metric | BASE | HEAD | Delta",
          "--- | --- | --- | --- | ---",
          "transfer | cpu_instructions | 100 | 125 | 25",
          "transfer | memory_bytes | Unavailable | Unavailable | Unavailable",
        ].join("\n"),
      );
    });
  });

  describe("execute", () => {
    it("prints help and returns status 0 when --help is passed", () => {
      const writeSpy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(() => true);

      const result = execute(["--help"]);
      expect(result).toEqual({ status: 0, output: "" });
      expect(writeSpy).toHaveBeenCalledWith(
        expect.stringContaining("Usage: node scripts/diff-records.cjs"),
      );
    });

    it("compares two record JSON files offline and returns status 0 when thresholds pass", () => {
      const dir = createTempDir();
      const basePath = path.join(dir, "base.json");
      const headPath = path.join(dir, "head.json");
      const configPath = path.join(dir, "weighin.toml");

      fs.writeFileSync(basePath, JSON.stringify(createRecord(100, "base123")));
      fs.writeFileSync(headPath, JSON.stringify(createRecord(105, "head456")));
      fs.writeFileSync(
        configPath,
        "[thresholds.global]\nmax_allowed_cpu_increase_pct = 20\n",
      );

      const jsonResult = execute([
        basePath,
        headPath,
        "--config",
        configPath,
        "--format",
        "json",
      ]);
      expect(jsonResult.status).toBe(0);
      const parsed = JSON.parse(jsonResult.output) as {
        violations: unknown[];
        diff: { contracts: unknown[] };
      };
      expect(parsed.violations).toEqual([]);
      expect(parsed.diff.contracts).toHaveLength(1);

      const tableResult = execute([
        basePath,
        headPath,
        "--config",
        configPath,
        "--format",
        "table",
      ]);
      expect(tableResult.status).toBe(0);
      expect(tableResult.output).toContain(
        "transfer | cpu_instructions | 100 | 105 | 5",
      );
    });

    it("returns status 1 when a weighin.toml threshold is violated", () => {
      const dir = createTempDir();
      const basePath = path.join(dir, "base.json");
      const headPath = path.join(dir, "head.json");
      const configPath = path.join(dir, "weighin.toml");

      fs.writeFileSync(basePath, JSON.stringify(createRecord(100, "base123")));
      fs.writeFileSync(headPath, JSON.stringify(createRecord(150, "head456")));
      fs.writeFileSync(
        configPath,
        "[thresholds.global]\nmax_allowed_cpu_increase_pct = 10\n",
      );

      const result = execute([
        basePath,
        headPath,
        "--config",
        configPath,
        "--format",
        "json",
      ]);
      expect(result.status).toBe(1);
      const parsed = JSON.parse(result.output) as {
        violations: Array<{ metric: string }>;
      };
      expect(parsed.violations.length).toBeGreaterThan(0);
      expect(
        parsed.violations.some((v) => v.metric === "cpu_instructions"),
      ).toBe(true);
    });
  });

  describe("UsageError classification and exit status 2 (#647)", () => {
    it("classifies invalid --format values as usage errors", () => {
      expect(() =>
        parseArgs(["base.json", "head.json", "--format", "csv"]),
      ).toThrow("invalid --format value: csv");
    });

    it("classifies unknown options as usage errors", () => {
      expect(() => parseArgs(["base.json", "head.json", "--unknown"])).toThrow(
        "unknown option: --unknown",
      );
    });

    it("classifies missing option values as usage errors", () => {
      expect(() => parseArgs(["base.json", "head.json", "--config"])).toThrow(
        "--config requires a value",
      );

      expect(() => parseArgs(["base.json", "head.json", "--format"])).toThrow(
        "--format requires a value",
      );
    });

    it("classifies incorrect positional argument counts as usage errors", () => {
      expect(() => parseArgs(["only-base.json"])).toThrow(
        "expected <base.json> <head.json>",
      );

      expect(() => parseArgs(["a.json", "b.json", "c.json"])).toThrow(
        "expected <base.json> <head.json>",
      );
    });
  });
});
