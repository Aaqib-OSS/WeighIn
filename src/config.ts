// SPDX-License-Identifier: Apache-2.0

import { z } from "zod/v4";
import { METRIC_KEYS, type MetricKey } from "./diff";

// ---------------------------------------------------------------------------
// weighin.toml Schema
// ---------------------------------------------------------------------------

export const PercentageSchema = z.number().finite().nonnegative();

export function parseAllowPct(rule: string): number | null {
  const m = rule.match(/^allow_(\d+(?:\.\d+)?)_percent_increase$/);
  const value = m ? Number(m[1]) : NaN;
  return Number.isFinite(value) ? value : null;
}

export const RuleValueSchema = z.union([
  PercentageSchema,
  z.string().refine(
    (val) => {
      return (
        val === "ignore" ||
        val === "strict_zero_tolerance" ||
        parseAllowPct(val) !== null
      );
    },
    {
      message: "Unsupported threshold rule",
    },
  ),
]);

export const GlobalThresholdsSchema = z
  .object({
    fail_on_any_regression: z.boolean().optional(),
    max_allowed_cpu_increase_pct: PercentageSchema.optional(),
    max_allowed_memory_increase_pct: PercentageSchema.optional(),
  })
  .strict();

// Helper to normalize metric keys to lowercase during parsing
function normalizeMetricKeys<T>(schema: z.ZodType<T>) {
  return z
    .record(z.string(), schema)
    .transform((obj): Partial<Record<MetricKey, T>> => {
      const normalized: Record<string, T> = {};
      for (const [key, value] of Object.entries(obj)) {
        normalized[key.toLowerCase()] = value;
      }
      return normalized as Partial<Record<MetricKey, T>>;
    })
    .refine(
      (obj): obj is Partial<Record<MetricKey, T>> => {
        return Object.keys(obj).every((key) =>
          METRIC_KEYS.includes(key as MetricKey),
        );
      },
      {
        message: "Invalid metric key",
      },
    );
}

export const GlobalLimitsSchema = normalizeMetricKeys(PercentageSchema);

export const FunctionLimitsSchema = normalizeMetricKeys(PercentageSchema);

export const FunctionThresholdsSchema = normalizeMetricKeys(RuleValueSchema);

export const BenchmarkSelectorSchema = z
  .object({
    fixture_id: z.string().min(1).optional(),
    logical_id: z.string().min(1).optional(),
    function_name: z.string().min(1),
    case_id: z.string().min(1).optional(),
  })
  .strict();

export const AggregateBudgetConfigSchema = z
  .object({
    description: z.string().optional(),
    members: z.array(BenchmarkSelectorSchema).min(1),
    limits: z.partialRecord(z.enum(METRIC_KEYS), PercentageSchema).optional(),
    thresholds: FunctionThresholdsSchema.optional(),
  })
  .strict();

export type BenchmarkSelector = z.infer<typeof BenchmarkSelectorSchema>;
export type AggregateBudgetConfig = z.infer<typeof AggregateBudgetConfigSchema>;

export const WeighinConfigSchema = z
  .object({
    limits: z
      .object({
        global: GlobalLimitsSchema.optional(),
        functions: z.record(z.string().min(1), FunctionLimitsSchema).optional(),
        aggregates: z
          .record(z.string().min(1), FunctionLimitsSchema)
          .optional(),
      })
      .strict()
      .optional(),
    thresholds: z
      .object({
        global: GlobalThresholdsSchema.optional(),
        functions: z
          .record(z.string().min(1), FunctionThresholdsSchema)
          .optional(),
        aggregates: z
          .record(z.string().min(1), FunctionThresholdsSchema)
          .optional(),
      })
      .strict()
      .optional(),
    aggregates: z
      .record(z.string().min(1), AggregateBudgetConfigSchema)
      .optional(),
  })
  .strict();

export type WeighinConfig = z.infer<typeof WeighinConfigSchema>;

// ---------------------------------------------------------------------------
// Large Integer Validation
// ---------------------------------------------------------------------------
const U64_MAX = 18446744073709551615n;
const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;
const U128_MAX = 340282366920938463463374607431768211455n;
const I128_MIN = -170141183460469231731687303715884105728n;
const I128_MAX = 170141183460469231731687303715884105727n;

export function validateLargeInt(type: string, val: any): string | null {
  if (typeof val !== "string") {
    return `Invalid value for ${type}: must be a string to preserve precision`;
  }
  if (!/^-?\d+$/.test(val)) {
    return `Invalid value for ${type}: must be a valid integer string`;
  }
  try {
    const bi = BigInt(val);
    switch (type) {
      case "u64":
        if (bi < 0n || bi > U64_MAX)
          return `Invalid value for u64: out of bounds`;
        break;
      case "i64":
        if (bi < I64_MIN || bi > I64_MAX)
          return `Invalid value for i64: out of bounds`;
        break;
      case "u128":
        if (bi < 0n || bi > U128_MAX)
          return `Invalid value for u128: out of bounds`;
        break;
      case "i128":
        if (bi < I128_MIN || bi > I128_MAX)
          return `Invalid value for i128: out of bounds`;
        break;
    }
  } catch {
    return `Invalid value for ${type}: malformed integer string`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// weighin-fixtures.json Schema

// ---------------------------------------------------------------------------

export const INVOCATION_ARG_TYPES = [
  "symbol",
  "string",
  "u32",
  "i32",
  "bool",
  "u64",
  "i64",
  "u128",
  "i128",
  "address",
  "bytes",
  "vec",
  "map",
] as const;

export const InvocationArgSchema: z.ZodType<any> = z.lazy(() =>
  z
    .object({
      type: z.preprocess(
        (val) => (typeof val === "string" ? val.toLowerCase() : val),
        z.enum(INVOCATION_ARG_TYPES),
      ),
      value: z.any(),
    })
    .strict()
    .superRefine((data, ctx) => {
      if (["u64", "i64", "u128", "i128"].includes(data.type)) {
        const err = validateLargeInt(data.type, data.value);
        if (err) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: err,
            path: ["value"],
          });
        }
      } else if (data.type === "vec") {
        if (!Array.isArray(data.value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "must be array",
            path: ["value"],
          });
        } else {
          data.value.forEach((val: any, idx: number) => {
            const res = InvocationArgSchema.safeParse(val);
            if (!res.success) {
              res.error.issues.forEach((issue) => {
                ctx.addIssue({ ...issue, path: ["value", idx, ...issue.path] });
              });
            } else {
              data.value[idx] = res.data;
            }
          });
        }
      } else if (data.type === "map") {
        if (!Array.isArray(data.value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "must be array",
            path: ["value"],
          });
        } else {
          data.value.forEach((entry: any, idx: number) => {
            if (!entry || !entry.key || !entry.value) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "map entries must have key and value",
                path: ["value", idx],
              });
            } else {
              const resK = InvocationArgSchema.safeParse(entry.key);
              if (!resK.success) {
                resK.error.issues.forEach((issue) =>
                  ctx.addIssue({
                    ...issue,
                    path: ["value", idx, "key", ...issue.path],
                  }),
                );
              } else {
                data.value[idx].key = resK.data;
              }
              const resV = InvocationArgSchema.safeParse(entry.value);
              if (!resV.success) {
                resV.error.issues.forEach((issue) =>
                  ctx.addIssue({
                    ...issue,
                    path: ["value", idx, "value", ...issue.path],
                  }),
                );
              } else {
                data.value[idx].value = resV.data;
              }
            }
          });
        }
      }
    }),
);

const idSchema = z
  .string()
  .refine((value) => value.trim().length > 0, "ID must not be blank");

// One step into a committed setup return: a named field of a map/struct, or a
// position in a vec.
const BindingSelectorStepSchema = z.union([
  z.object({ field: z.string().min(1) }).strict(),
  z.object({ index: z.number().int().nonnegative() }).strict(),
]);

/** A top-level argument taken from a dependency's committed setup return
 *  instead of a literal value. The selected ScVal must match the declared type.
 */
export const BoundInvocationArgSchema = z
  .object({
    type: z.preprocess(
      (val) => (typeof val === "string" ? val.toLowerCase() : val),
      z.enum(INVOCATION_ARG_TYPES),
    ),
    binding: z
      .object({
        contract: idSchema,
        select: z.array(BindingSelectorStepSchema).optional(),
      })
      .strict(),
  })
  .strict();

function formatZodIssueMessage(issue: z.ZodError["issues"][number]): string {
  if (issue.code === "unrecognized_keys") {
    return `Unrecognized key(s) in object: ${issue.keys
      .map((key) => `'${key}'`)
      .join(", ")}`;
  }
  if (
    issue.code === "invalid_type" &&
    issue.message.endsWith("received undefined")
  ) {
    return "Required";
  }
  if (
    issue.code === "invalid_value" &&
    "values" in issue &&
    Array.isArray(issue.values)
  ) {
    return "Invalid option";
  }
  if (issue.code === "invalid_union" && "errors" in issue) {
    // zod v4 nests per-branch issues; surface the most specific message
    // (e.g. an explicit "Unsupported threshold rule" refinement, or a
    // numeric bound violation) instead of the generic "Invalid input".
    const inner = (issue.errors as unknown[])
      .flatMap((branch) => (Array.isArray(branch) ? branch : [branch]))
      .filter(
        (entry): entry is { code?: string; message?: string } =>
          !!entry && typeof entry === "object",
      );
    const preferred =
      inner.find(
        (entry) =>
          entry.code === "custom" &&
          entry.message !== undefined &&
          !/^invalid/i.test(entry.message),
      ) ??
      inner.find(
        (entry) =>
          entry.code === "custom" &&
          entry.message !== undefined &&
          entry.message.length > 0,
      );
    if (preferred?.message) return preferred.message;
    const bound = inner.find(
      (entry) => entry.code === "too_small" && typeof entry === "object",
    );
    if (bound)
      return formatZodIssueMessage(bound as z.ZodError["issues"][number]);
    const firstMeaningful = inner.find(
      (entry) => entry.code !== "invalid_type" && entry.message,
    );
    if (firstMeaningful?.message) return firstMeaningful.message;
  }
  if (
    issue.code === "too_small" &&
    issue.origin === "number" &&
    issue.minimum === 0
  ) {
    return "Number must be >= 0";
  }
  return issue.message;
}

// Dispatch on the binding key so literal arguments keep their own diagnostics.
const TopLevelInvocationArgSchema = z.unknown().transform((val, ctx) => {
  const schema =
    val !== null && typeof val === "object" && "binding" in val
      ? BoundInvocationArgSchema
      : InvocationArgSchema;
  const result = schema.safeParse(val);
  if (!result.success) {
    result.error.issues.forEach((issue) =>
      ctx.addIssue({
        code: "custom",
        path: issue.path,
        message: formatZodIssueMessage(issue),
      }),
    );
    return z.NEVER;
  }
  return result.data;
});

export const SetupInvocationSpecSchema = z
  .object({
    id: idSchema.optional(),
    function_name: z.string().min(1),
    args: z.array(TopLevelInvocationArgSchema),
  })
  .strict();

export const InvocationSpecSchema = z
  .object({
    id: idSchema.optional(),
    function_name: z.string().min(1),
    args: z.array(TopLevelInvocationArgSchema).default([]),
  })
  .strict();

export const ContractSpecSchema = z
  .object({
    id: idSchema.optional(),
    wasm_path: z.string().min(1),
    depends_on: z.array(idSchema).optional(),
    setup_invocations: z.array(SetupInvocationSpecSchema).optional(),
    invocations: z.array(InvocationSpecSchema).min(1),
  })
  .strict();

export const FixturesSpecSchema = z
  .object({
    id: idSchema.optional(),
    contracts: z.array(ContractSpecSchema).min(1),
  })
  .strict();

type JsonSchemaObject = Record<string, unknown>;

/** Return the editor-facing schema from the same Zod contract used at runtime. */
export function getFixturesJsonSchema(): JsonSchemaObject {
  const schema = z.toJSONSchema(FixturesSpecSchema, {
    unrepresentable: "any",
    io: "input",
  }) as JsonSchemaObject;
  const properties = schema.properties as JsonSchemaObject;
  const contracts = properties.contracts as JsonSchemaObject;
  const contractItem = contracts.items as JsonSchemaObject;
  const invocationItems = (contractItem.properties as JsonSchemaObject)
    .invocations as JsonSchemaObject;
  const invocationItem = invocationItems.items as JsonSchemaObject;
  const nonBlank = (node: JsonSchemaObject | undefined): void => {
    if (!node) return;
    node.minLength = 1;
    node.pattern = "\\S";
  };
  nonBlank(properties.id as JsonSchemaObject | undefined);
  const contractProperties = contractItem.properties as JsonSchemaObject;
  nonBlank(contractProperties.id as JsonSchemaObject | undefined);
  const dependsOn = contractProperties.depends_on as
    JsonSchemaObject | undefined;
  if (dependsOn) nonBlank(dependsOn.items as JsonSchemaObject | undefined);
  const invocationProperties = invocationItem.properties as JsonSchemaObject;
  nonBlank(invocationProperties.id as JsonSchemaObject | undefined);
  const args = (invocationItem.properties as JsonSchemaObject)
    .args as JsonSchemaObject;
  const literal = z.toJSONSchema(InvocationArgSchema, {
    unrepresentable: "any",
  }) as JsonSchemaObject;
  const binding = z.toJSONSchema(BoundInvocationArgSchema, {
    unrepresentable: "any",
  }) as JsonSchemaObject;
  delete literal.$schema;
  delete binding.$schema;
  const bindingProperties = binding.properties as JsonSchemaObject;
  const bindingObject = bindingProperties.binding as JsonSchemaObject;
  nonBlank(
    (bindingObject.properties as JsonSchemaObject).contract as JsonSchemaObject,
  );
  const setupInvocations = contractProperties.setup_invocations as
    JsonSchemaObject | undefined;
  if (setupInvocations) {
    const setupItem = setupInvocations.items as JsonSchemaObject;
    const setupProperties = setupItem.properties as JsonSchemaObject;
    nonBlank(setupProperties.id as JsonSchemaObject | undefined);
    const setupArgs = setupProperties.args as JsonSchemaObject;
    setupArgs.items = { anyOf: [literal, binding] };
  }
  args.items = { anyOf: [literal, binding] };
  schema.$id =
    "https://raw.githubusercontent.com/WeighInNG/WeighIn/main/docs/schemas/weighin-fixtures.schema.json";
  schema.title = "WeighIn fixture declarations";
  schema.description =
    "Input contract for weighin-fixtures.json. Invocation values are checked by the matching runtime argument validator.";
  schema["x-weighin-identities"] = {
    fixture:
      "Explicit top-level id becomes fixture_id; otherwise the normalized relative fixture path becomes path:<path>.",
    contract:
      "Explicit contract id becomes logical_id; otherwise normalized wasm_path becomes wasm:<path>.",
    invocation:
      "Explicit invocation id becomes case_id; otherwise canonicalized typed arguments become args:<json>.",
  };
  return schema;
}

export const WEIGHIN_FIXTURES_JSON_SCHEMA = getFixturesJsonSchema();

export type FixturesSpec = z.infer<typeof FixturesSpecSchema>;

// ---------------------------------------------------------------------------
// Error Formatting
// ---------------------------------------------------------------------------

export function formatZodError(error: z.ZodError, fileName: string): string {
  const lines = [`Invalid WeighIn configuration in ${fileName}:`];
  for (const issue of error.issues) {
    const path = issue.path.join(".");
    lines.push(`- ${path || "root"}: ${formatZodIssueMessage(issue)}`);
  }
  return lines.join("\n");
}

export type RuleValue = z.infer<typeof RuleValueSchema>;
export type GlobalThresholds = z.infer<typeof GlobalThresholdsSchema>;
export type InvocationArg = z.infer<typeof InvocationArgSchema>;
export type BoundInvocationArg = z.infer<typeof BoundInvocationArgSchema>;
export type SetupInvocationSpec = z.infer<typeof SetupInvocationSpecSchema>;
export type InvocationSpec = z.infer<typeof InvocationSpecSchema>;
export type ContractSpec = z.infer<typeof ContractSpecSchema>;
