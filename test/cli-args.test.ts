import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli";
import { spawn } from "node:child_process";
import path from "node:path";

describe("parseArgs local comparison mode", () => {
  it("accepts BASE fixtures alongside HEAD fixtures and an output path", () => {
    const command = parseArgs([
      "--base-fixtures",
      "./base-fixtures.json",
      "./head-fixtures.json",
      "./results.json",
    ]);

    expect(command.kind).toBe("measure");
    if (command.kind !== "measure") return;

    expect(command.options).toMatchObject({
      fixturesPath: "./head-fixtures.json",
      baseFixturesPath: "./base-fixtures.json",
      outputPath: "./results.json",
      jsonStdout: false,
    });
  });

  describe("parseArgs --config", () => {
    it("parses a custom config path", () => {
      const command = parseArgs([
        "--dry-run",
        "--config",
        "policies/strict.toml",
      ]);

      expect(command).toMatchObject({
        kind: "dry-run",
        configPath: "policies/strict.toml",
        configExplicit: true,
      });
    });

    it("uses the default config path when --config is omitted", () => {
      expect(parseArgs(["--dry-run"])).toMatchObject({
        kind: "dry-run",
        configPath: "weighin.toml",
        configExplicit: false,
      });
    });

    it("rejects duplicate config options", () => {
      expect(() =>
        parseArgs(["--config", "one.toml", "--config", "two.toml"]),
      ).toThrow("Duplicate option: --config");
    });

    it("rejects missing, blank, and option-prefixed config values", () => {
      expect(() => parseArgs(["--config"])).toThrow("--config requires a path");
      expect(() => parseArgs(["--config", "   "])).toThrow(
        "--config requires a path",
      );
      expect(() => parseArgs(["--config", "--dry-run"])).toThrow(
        "--config requires a path",
      );
    });
  });

  it("rejects duplicate BASE fixture options", () => {
    expect(() =>
      parseArgs([
        "--base-fixtures",
        "base-one.json",
        "--base-fixtures",
        "base-two.json",
      ]),
    ).toThrow("Duplicate option: --base-fixtures");
  });

  it("rejects blank or whitespace-only --base-fixtures values (#646)", () => {
    expect(() => parseArgs(["--base-fixtures", " "])).toThrow(
      "--base-fixtures requires a value",
    );

    expect(() => parseArgs(["--base-fixtures", "  "])).toThrow(
      "--base-fixtures requires a value",
    );

    expect(() => parseArgs(["--base-fixtures", "\t"])).toThrow(
      "--base-fixtures requires a value",
    );
  });

  it("accepts valid non-empty --base-fixtures paths", () => {
    const command = parseArgs([
      "--base-fixtures",
      "base-fixtures.json",
      "head-fixtures.json",
    ]);

    expect(command.kind).toBe("measure");
    if (command.kind !== "measure") return;
    expect(command.options.baseFixturesPath).toBe("base-fixtures.json");
  });

  describe("parseArgs --fixtures", () => {
    it("parses the quick-benchmark invocation", () => {
      const command = parseArgs([
        "--fixtures",
        "weighin-fixtures.json",
        "--config",
        "weighin.toml",
      ]);

      expect(command.kind).toBe("measure");
      if (command.kind !== "measure") return;
      expect(command.options).toMatchObject({
        fixturesPath: "weighin-fixtures.json",
        configPath: "weighin.toml",
        configExplicit: true,
      });
    });

    it("rejects duplicate, missing, and positional-conflicting values", () => {
      expect(() =>
        parseArgs(["--fixtures", "one.json", "--fixtures", "two.json"]),
      ).toThrow("Duplicate option: --fixtures");
      expect(() => parseArgs(["--fixtures"])).toThrow(
        "--fixtures requires a path",
      );
      expect(() => parseArgs(["--fixtures", "one.json", "two.json"])).toThrow(
        "Ambiguous fixtures configuration",
      );
      expect(() => parseArgs(["one.json", "--fixtures", "two.json"])).toThrow(
        "Ambiguous fixtures configuration",
      );
    });
  });

  it("rejects JSON stdout when BASE/HEAD comparison is enabled", () => {
    expect(() =>
      parseArgs(["--base-fixtures", "base.json", "--json-stdout"]),
    ).toThrow("Cannot use --json-stdout with base fixtures comparison");
  });
});

describe("Issue #365: CLI --help Integration Test", () => {
  it("executes real CLI and verifies all documented options in help output", (testContext) =>
    new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("CLI help command timed out after 10 seconds"));
      }, 10000);

      // Resolve the path to the CLI entry point
      const cliPath = path.resolve(__dirname, "..", "dist", "cli.js");

      // Spawn the CLI process with --help flag
      const cli = spawn(process.execPath, [cliPath, "--help"], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      let stdout = "";
      let stderr = "";

      cli.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });

      cli.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      cli.on("error", (err) => {
        clearTimeout(timeout);
        reject(
          new Error(`Failed to spawn CLI process: ${err.message}`, {
            cause: err,
          }),
        );
      });

      cli.on("close", (code) => {
        clearTimeout(timeout);

        try {
          // Verify exit code is 0
          expect(code).toBe(0);

          // Verify no error output
          expect(stderr).toBe("");

          // Verify help text structure
          expect(stdout).toContain("Usage:");
          expect(stdout).toContain("Options:");

          // Verify documented command-line options are present
          // These are the flags that appear in the actual help output:
          expect(stdout).toContain("--fixtures");
          expect(stdout).toContain("--rpc-url");
          expect(stdout).toContain("--output");
          expect(stdout).toContain("--help");
          expect(stdout).toContain("--dry-run");
          expect(stdout).toContain("--json");

          resolve();
        } catch (err) {
          reject(
            new Error(
              `CLI help output assertion failed.\n\nSTDOUT:\n${stdout}\n\nSTDERR:\n${stderr}\n\nOriginal error: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        }
      });
    }));
});
