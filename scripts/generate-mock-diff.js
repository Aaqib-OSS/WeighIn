#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
const { parseArgs } = require("node:util");

const usage = `Usage: node scripts/generate-mock-diff.js [--level pass|warning|fail] [--preview]
Writes base-metrics.json and head-metrics.json in the current directory.
CPU changes are 0% (default), +5% (warning), or +20% (fail).
Run npm run build once before previewing the report with a 10% CPU threshold.`;

function sample(commit, cpu) {
  const consumed = {
    cpu_instructions: cpu,
    memory_bytes: 4096,
    ledger_read_entries: 2,
    ledger_read_bytes: 512,
    ledger_write_entries: 1,
    ledger_write_bytes: 128,
    historical_data_read_bytes: 0,
    contract_data_hard_limit: 0,
    tx_size_bytes: 640,
    events_count: 1,
    event_data_bytes: 64,
  };
  const metrics = Object.fromEntries(
    Object.entries(consumed).map(([key, value]) => [
      key,
      { consumed: value, limit: 0 },
    ]),
  );
  return [
    {
      contract_id: "mock-token",
      git_commit: commit.repeat(40),
      soroban_sdk_version: "23.0.0",
      timestamp: 1700000000,
      benchmarks: [
        { function_name: "transfer", wasm_sha256: commit.repeat(64), metrics },
      ],
    },
  ];
}

function main() {
  const { values } = parseArgs({
    options: {
      level: { type: "string", default: "pass" },
      preview: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(usage);
  const cpu = { pass: 100000, warning: 105000, fail: 120000 };
  if (!Object.hasOwn(cpu, values.level)) throw new Error(usage);

  const base = sample("a", cpu.pass);
  const head = sample("b", cpu[values.level]);
  for (const [name, data] of Object.entries({ base, head })) {
    writeFileSync(`${name}-metrics.json`, JSON.stringify(data, null, 2) + "\n");
  }

  if (values.preview) {
    const { diffBenchmarks } = require("../dist/diff");
    const { enforceThresholds } = require("../dist/threshold");
    const { renderComment } = require("../dist/comment");
    const diff = diffBenchmarks(base, head);
    const violations = enforceThresholds(diff, {
      thresholds: { global: { max_allowed_cpu_increase_pct: 10 } },
    });
    console.log(renderComment(diff, violations, "main", head[0].git_commit));
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
