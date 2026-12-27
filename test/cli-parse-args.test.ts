import { expect, it } from "vitest";
import { HELP_TEXT, parseArgs } from "../src/cli";

it("lists configuration and comparison flags in CLI help", () => {
  expect(parseArgs(["--help"])).toEqual({ kind: "help" });
  expect(HELP_TEXT).toContain("--config <path>");
  expect(HELP_TEXT).toContain("--base-fixtures <path>");
});
