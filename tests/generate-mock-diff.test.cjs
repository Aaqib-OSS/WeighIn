const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

const script = join(__dirname, "../scripts/generate-mock-diff.js");
for (const [level, cpu, change] of [
  ["pass", 100000, "—"],
  ["warning", 105000, "+5.0%"],
  ["fail", 120000, "+20.0%"],
]) {
  test(`mock artifacts and comment preview for ${level}`, (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "mock-diff-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const report = execFileSync(
      process.execPath,
      [script, "--level", level, "--preview"],
      { cwd, encoding: "utf8" },
    );
    function readCpu(name) {
      const file = join(cwd, `${name}-metrics.json`);
      const [contract] = JSON.parse(readFileSync(file, "utf8"));
      return contract.benchmarks[0].metrics.cpu_instructions.consumed;
    }
    assert.equal(readCpu("base"), 100000);
    assert.equal(readCpu("head"), cpu);
    assert.match(report, /<!-- weighin-report -->/);
    assert.ok(
      report
        .split("\n")
        .some(
          (line) =>
            line.includes("CPU Instructions |") && line.includes(change),
        ),
    );
    assert.match(
      report,
      level === "fail" ? /1 threshold violation/ : /All thresholds passed/,
    );
  });
}
