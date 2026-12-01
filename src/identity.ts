// SPDX-License-Identifier: Apache-2.0

import * as path from "path";
import { ZodError } from "zod/v4";
import type { FixturesSpec, ContractSpec, InvocationSpec } from "./measurement";
import { FixturesSpecSchema, formatZodError } from "./config";

export interface IdentifiedInvocation extends InvocationSpec {
  case_id: string;
}

export interface IdentifiedContract extends ContractSpec {
  logical_id: string;
  invocations: IdentifiedInvocation[];
}

export interface IdentifiedFixtures extends FixturesSpec {
  fixture_id: string;
  contracts: IdentifiedContract[];
}

function relativePath(value: string): string {
  const portable = value.replace(/\\/g, "/");
  if (path.posix.isAbsolute(portable) || /^[A-Za-z]:/.test(portable)) {
    throw new Error(
      `Comparison identity requires a relative path or an explicit id: ${value}`,
    );
  }
  return path.posix.normalize(portable);
}

// Argument object key order is irrelevant; argument array order is significant.
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function isTypedArgNode(
  value: unknown,
): value is { type: string; value: unknown } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === "string" &&
    "value" in value
  );
}

function canonicalArgValue(type: string, value: any): any {
  if (type === "vec" && Array.isArray(value)) {
    return value.map((item) =>
      isTypedArgNode(item) ? canonicalArg(item) : canonical(item),
    );
  }
  if (type === "map" && Array.isArray(value)) {
    return value.map((entry) => {
      if (
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry)
      ) {
        return Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((key) => [
              key,
              (key === "key" || key === "value") && isTypedArgNode(entry[key])
                ? canonicalArg(entry[key])
                : canonical(entry[key]),
            ]),
        );
      }
      return canonical(entry);
    });
  }
  return canonical(value);
}

/** Canonicalize an invocation argument for fallback case identity using the
 *  same recursive type-name lowercasing semantics as `toScVal`, without
 *  altering string payload contents or unrelated objects.
 */
export function canonicalArg(arg: any): any {
  if ("binding" in arg) {
    return { type: arg.type.toLowerCase(), binding: canonical(arg.binding) };
  }
  const type = arg.type.toLowerCase();
  return { type, value: canonicalArgValue(type, arg.value) };
}

/** Resolve logical identities before any deployment or simulation side effects.
 * fixturePath is a stable workspace-relative path, shared by BASE and HEAD.
 * Explicit ids are scoped to their fixture/contract, not global names.
 */
export function parseFixtures(
  raw: string,
  fixturePath: string,
): IdentifiedFixtures {
  let fixtures: ReturnType<typeof FixturesSpecSchema.parse>;
  try {
    fixtures = FixturesSpecSchema.parse(JSON.parse(raw));
  } catch (err) {
    if (err instanceof ZodError) {
      throw new Error(formatZodError(err, fixturePath));
    }
    throw err;
  }
  const fixture_id =
    fixtures.id === undefined
      ? `path:${relativePath(fixturePath)}`
      : `id:${fixtures.id}`;
  const contractIds = new Set<string>();
  const contracts = fixtures.contracts.map((contract) => {
    const logical_id =
      contract.id === undefined
        ? `wasm:${relativePath(contract.wasm_path)}`
        : `id:${contract.id}`;
    if (contractIds.has(logical_id)) {
      throw new Error(
        `Duplicate logical contract identity in ${fixture_id}: ${logical_id}`,
      );
    }
    contractIds.add(logical_id);

    const setupIds = new Set<string>();
    for (const setup of contract.setup_invocations ?? []) {
      if (setup.id !== undefined) {
        if (setupIds.has(setup.id)) {
          throw new Error(
            `Duplicate setup invocation id in ${logical_id}: id:${setup.id}`,
          );
        }
        setupIds.add(setup.id);
      }
    }

    const caseIds = new Set<string>();
    const invocations = contract.invocations.map((invocation) => {
      // A bound argument is identified by its declared reference, never by the
      // runtime value it resolves to, so case identity survives redeployment.
      const args = invocation.args.map((arg) => canonicalArg(arg));
      const case_id =
        invocation.id === undefined
          ? `args:${JSON.stringify(args)}`
          : `id:${invocation.id}`;
      const key = JSON.stringify([invocation.function_name, case_id]);
      if (caseIds.has(key)) {
        throw new Error(
          `Duplicate benchmark identity in ${logical_id}: ${invocation.function_name} / ${case_id}. Set distinct invocation ids.`,
        );
      }
      caseIds.add(key);
      return { ...invocation, case_id };
    });
    return { ...contract, logical_id, invocations };
  });
  return { ...fixtures, fixture_id, contracts };
}
