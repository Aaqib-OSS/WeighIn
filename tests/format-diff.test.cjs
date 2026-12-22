"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { formatDiff, formatMetricRows } = require("../scripts/format-diff.js");

test("formats decrease, regression, unchanged, and unavailable metrics", () => {
  const diff = {
    contracts: [
      {
        fixture_id: "fixture-a",
        functions: [
          {
            function_name: "swap",
            case_id: "default",
            metrics: [
              {
                key: "cpu_instructions",
                base: { consumed: 100 },
                head: { consumed: 120 },
                availability: "comparable",
                delta: 20,
                pct: 20,
                regression: true,
              },
              {
                key: "memory_bytes",
                base: { consumed: 100 },
                head: { consumed: 80 },
                availability: "comparable",
                delta: -20,
                pct: -20,
                regression: false,
              },
              {
                key: "ledger_read_entries",
                base: { consumed: 3 },
                head: { consumed: 3 },
                availability: "comparable",
                delta: 0,
                pct: 0,
                regression: false,
              },
              {
                key: "historical_data_read_bytes",
                base: { consumed: null },
                head: { consumed: null },
                availability: "unavailable",
                delta: null,
                pct: null,
                regression: false,
              },
            ],
          },
        ],
      },
    ],
  };

  const rows = formatMetricRows(diff);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].regression, true);
  assert.equal(rows[1].delta, -20);
  assert.equal(rows[2].delta, 0);
  assert.equal(rows[3].unavailable, true);

  const output = formatDiff(diff, false);
  assert.match(output, /cpu_instructions/);
  assert.match(output, /memory_bytes/);
  assert.match(output, /\+20\.00%/);
  assert.match(output, /-20\.00%/);
});

test("renders fixture and logical contract context and neutral zero deltas", () => {
  const diff = {
    contracts: [
      {
        fixture_id: "fixture-a",
        logical_id: "logical-a",
        contract_id: "C1",
        functions: [
          {
            function_name: "swap",
            metrics: [
              {
                key: "cpu_instructions",
                base: { consumed: 1 },
                head: { consumed: 1 },
                availability: "comparable",
                delta: -0,
                pct: -0,
                regression: false,
              },
            ],
          },
        ],
      },
    ],
  };

  const rows = formatMetricRows(diff);
  assert.equal(rows[0].context, "fixture-a / logical-a / swap");
  assert.equal(rows[0].change, "0.00%");

  const output = formatDiff(diff, false);
  assert.match(output, /fixture-a \/ logical-a \/ swap/);
  assert.match(output, /0\s+0\.00%/);
  assert.doesNotMatch(output, /\+0| -0 |\+0\.00%/);
});

test("falls back to contract_id for legacy diffs", () => {
  const diff = {
    contracts: [
      {
        contract_id: "legacy-contract",
        functions: [
          {
            function_name: "run",
            metrics: [
              {
                key: "cpu",
                base: { consumed: 1 },
                head: { consumed: 1 },
                availability: "comparable",
                delta: 0,
                pct: 0,
                regression: false,
              },
            ],
          },
        ],
      },
    ],
  };
  assert.equal(formatMetricRows(diff)[0].context, "legacy-contract / run");
});

test("rejects invalid diff JSON", () => {
  assert.throws(
    () => formatDiff({}),
    /expected an object with a contracts array/,
  );
});

test("supports --help and suppresses ANSI output", () => {
  const cp = require("node:child_process");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");

  const script = path.resolve(__dirname, "../scripts/format-diff.js");
  const help = cp.execFileSync(process.execPath, [script, "--help"], {
    encoding: "utf8",
  });
  assert.match(help, /Usage:/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weighin-format-diff-"));
  const file = path.join(dir, "diff.json");
  fs.writeFileSync(file, JSON.stringify({ contracts: [] }));

  try {
    const noColorOutput = cp.execFileSync(
      process.execPath,
      [script, "--no-color", file],
      {
        encoding: "utf8",
      },
    );
    assert.doesNotMatch(noColorOutput, /\u001b\[/);

    const envOutput = cp.execFileSync(process.execPath, [script, file], {
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    });
    assert.doesNotMatch(envOutput, /\u001b\[/);

    fs.writeFileSync(file, "not json");
    assert.throws(
      () =>
        cp.execFileSync(process.execPath, [script, file], { env: process.env }),
      (error) => error.status === 1,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects unknown flags before reading files (#648)", () => {
  const cp = require("node:child_process");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");

  const script = path.resolve(__dirname, "../scripts/format-diff.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "weighin-format-diff-"));
  const file = path.join(dir, "diff.json");

  // Create a valid diff.json file
  fs.writeFileSync(file, JSON.stringify({ contracts: [] }));

  try {
    // Test unknown flag rejection
    const result = cp.spawnSync(process.execPath, [script, "--unknown", file], {
      encoding: "utf8",
    });

    assert.equal(
      result.status,
      1,
      "Should exit with status 1 for unknown option",
    );
    assert.match(
      result.stderr,
      /Unknown option: --unknown/,
      "Should report unknown option",
    );
    assert.match(result.stderr, /Usage:/, "Should show usage line");

    // Test that valid arguments still work
    const validResult = cp.spawnSync(
      process.execPath,
      [script, "--no-color", file],
      {
        encoding: "utf8",
      },
    );
    assert.equal(validResult.status, 0, "Valid arguments should succeed");

    // Test --help still works
    const helpResult = cp.spawnSync(process.execPath, [script, "--help"], {
      encoding: "utf8",
    });
    assert.equal(helpResult.status, 0, "--help should succeed");
    assert.match(helpResult.stdout, /Usage:/, "--help should show usage");

    // Test -h still works
    const hResult = cp.spawnSync(process.execPath, [script, "-h"], {
      encoding: "utf8",
    });
    assert.equal(hResult.status, 0, "-h should succeed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
