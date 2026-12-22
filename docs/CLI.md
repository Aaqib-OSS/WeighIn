
# WeighIn CLI Reference

The `weighin` command-line interface provides a standalone way to measure
Soroban smart contract resource consumption using existing contract WASM
artifacts and a compatible Stellar RPC endpoint.

The CLI is defined in `src/cli.ts` and is published as the `weighin` binary.

## Installation

### Option 1: Install globally

```bash
npm install -g weighin
```

Verify the installation:

```bash
weighin --version
```

Display available options:

```bash
weighin --help
```

### Option 2: Run with npx

You can run WeighIn without installing it globally:

```bash
npx weighin --help
```

Run a measurement:

```bash
npx weighin
```

The CLI uses the current working directory to resolve fixture files,
WASM paths, and output files.

## Command Syntax

```bash
weighin [options] [fixtures.json] [results.json]
```

### Positional Arguments

| Argument | Description | Default |
|---|---|---|
| `fixtures.json` | Path to the fixture declaration file | `weighin-fixtures.json` |
| `results.json` | Path where measurement results are written | `weighin-results.json` |

Both positional arguments are optional.

Examples:

```bash
# Use both default paths
weighin

# Specify a fixture file
weighin ./weighin-fixtures.json

# Specify a fixture file and output file
weighin ./weighin-fixtures.json ./results.json
```

## Subcommands

Validate a fixture file without contacting RPC or building contracts:

```bash
weighin validate ./weighin-fixtures.json
```

See the [fixture reference](FIXTURES.md) for the accepted fixture structure.

Run environment diagnostics with the default RPC endpoint:

```bash
weighin doctor
```

An alternate endpoint can be supplied with `--rpc-url`:

```bash
weighin doctor --rpc-url http://localhost:8000/rpc
```

See the [doctor command reference](doctor.md) for the diagnostic checks and
their remediation details.

## Command-Line Options

The following options are supported by the current CLI implementation.

| Option | Description | Default |
|---|---|---|
| `--fixtures <path>` | Path to the fixture declaration file; alternative to the first positional fixture argument | `weighin-fixtures.json` |
| `--config <path>` | Path to the WeighIn TOML configuration file used for configuration and threshold evaluation | `weighin.toml` |
| `--rpc-url <url>` | Standalone Stellar RPC endpoint | `http://localhost:8000/rpc` |
| `--deployment-timeout-seconds <n>` | Per-transaction deployment and setup confirmation deadline; integer from 1 through 600 | `30` |
| `--output <path>` | Results output file; use `-` for stdout | `weighin-results.json` |
| `--helper-path <path>` | Path to an existing compatible native simulation helper | Automatically provisioned helper |
| `--base-fixtures <path>` | Compare the supplied HEAD fixture set with a local BASE fixture set | Disabled |
| `--dry-run` | Validate fixture/configuration and referenced WASM files offline, without RPC | Disabled |
| `--json` | Print an empty JSON object and exit offline | Disabled |
| `--json-stdout` | Write JSON measurement results to stdout | Disabled |
| `--stdout` | Alias for `--json-stdout` | Disabled |
| `--allow-cross-target-substitution` | Allow cross-target WASM substitution | Disabled |
| `--help`, `-h` | Display CLI help | — |
| `--version` | Display installed package version | — |
| `--` | End option parsing; treat remaining tokens as positional arguments | — |

### RPC Endpoint

The default RPC endpoint is:

```text
http://localhost:8000/rpc
```

To use another compatible standalone RPC endpoint:

```bash
weighin --rpc-url http://localhost:8000/rpc
```

The endpoint must be compatible with the network and protocol requirements
of the current measurement implementation.

Public Stellar network endpoints and unsupported protocol configurations
are outside the currently verified measurement scope.

### Output File

Specify a custom output path:

```bash
weighin weighin-fixtures.json --output results.json
```

The CLI writes the measurement results as formatted JSON.

To write JSON directly to stdout:

```bash
weighin weighin-fixtures.json --json-stdout
```

The following is also supported:

```bash
weighin weighin-fixtures.json --stdout
```

Alternatively, use `-` as the output destination:

```bash
weighin weighin-fixtures.json --output -
```

When JSON stdout mode is enabled, diagnostic and progress messages are
redirected to stderr so stdout contains the JSON result.

`--json` is a separate offline command mode: it prints `{}` and exits without
measuring contracts. `--json-stdout` (or its `--stdout` alias) instead writes
the measurement result as JSON to stdout.

### Offline Dry Run

Validate the fixture, any present `weighin.toml` configuration, and referenced
WASM files without making RPC requests:

```bash
weighin --dry-run ./weighin-fixtures.json
```

The fixture defaults to `weighin-fixtures.json`, and the configuration path
defaults to `weighin.toml`.

### Transaction Confirmation Deadline

Set the maximum time in seconds to wait for each deployment or committed setup
transaction to be confirmed:

```bash
weighin --deployment-timeout-seconds 60
```

The default is 30 seconds. The value must be an integer from 1 through 600.

### Local BASE/HEAD Comparison

Use `--base-fixtures` to compare two local fixture declarations and print a
metric summary table:

```bash
weighin ./head/weighin-fixtures.json ./head-results.json \
  --base-fixtures ./base/weighin-fixtures.json \
  --rpc-url http://localhost:8000/rpc
```

The first positional fixture file is HEAD; `--base-fixtures` supplies BASE.
Both fixture sets must reference existing, compatible WASM artifacts. The CLI
measures each set, displays contract/function metrics and configured aggregate
metrics in a `Metric / Base / Head / Delta / Status` table, then evaluates the
loaded `weighin.toml` policies. Positive deltas are regressions, negative
deltas are improvements, zero deltas are unchanged, and non-comparable values
are displayed as `N/A` with an `Unavailable` status.

This local mode does not check out or build source revisions. Use the GitHub
Action for the full BASE/HEAD source-build and pull-request comparison.

### Native Simulation Helper

WeighIn uses a compatible native Soroban simulation helper.

To provide an existing helper executable:

```bash
weighin weighin-fixtures.json \
  --rpc-url http://localhost:8000/rpc \
  --helper-path ./path/to/simulation-helper
```

The executable must be compatible with the current WeighIn measurement
implementation.

### Cross-Target WASM Substitution

By default, WeighIn does not silently substitute a WASM artifact built for
a different target when the declared artifact is missing.

The following option explicitly enables that behavior:

```bash
weighin weighin-fixtures.json --allow-cross-target-substitution
```

Use this option only when the substitution is intentional.

## Running Against Stellar Quickstart

WeighIn requires a compatible standalone Stellar RPC endpoint.

The following example uses a local Stellar Quickstart container.

### Step 1: Start Stellar Quickstart

Ensure Docker is installed and running.

Start a local Quickstart container:

```bash
docker run --rm -d \
  --name stellar-quickstart \
  -p 8000:8000 \
  stellar/quickstart:latest --local
```

For reproducible environments, prefer the same reviewed, immutable image
digest used by your project's CI workflow rather than relying on `latest`.

### Step 2: Wait for RPC Health

Check that the RPC endpoint is healthy:

```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' \
  http://localhost:8000/rpc
```

Wait until the response reports:

```json
{
  "status": "healthy"
}
```

The RPC service must also expose the network and protocol configuration
required by WeighIn.

### Step 3: Prepare Contract WASM

Build the Soroban contract using a compatible Stellar CLI and Rust toolchain.

For example:

```bash
stellar contract build --locked --optimize=true
```

The default WeighIn builder uses the modern `wasm32v1-none` target.

Ensure that the WASM path declared in your fixture file points to an existing
built artifact.

The standalone CLI measures existing WASM artifacts. It does not compile
your Soroban contracts.

### Step 4: Prepare Fixture Declarations

Create or update `weighin-fixtures.json`.

Example:

```json
{
  "id": "greeting-suite",
  "contracts": [
    {
      "id": "greeting",
      "wasm_path": "contract/target/wasm32v1-none/release/contract_test.wasm",
      "invocations": [
        {
          "id": "hello-world",
          "function_name": "hello",
          "args": [
            {
              "type": "symbol",
              "value": "world"
            }
          ]
        }
      ]
    }
  ]
}
```

Replace the WASM path, function name, and arguments with values matching
your own Soroban contract.

See the [Integration Guide](INTEGRATION-GUIDE.md) for a complete fixture
setup walkthrough.

### Step 5: Run the Measurement

Execute:

```bash
weighin weighin-fixtures.json \
  --rpc-url http://localhost:8000/rpc \
  --output weighin-results.json
```

The output file contains the measurement records generated by WeighIn.

### Step 6: Inspect the Results

Read the generated JSON:

```bash
cat weighin-results.json
```

The records contain contract and benchmark information, resource metrics,
WASM hashes, and measurement provenance.

Unavailable metrics are represented explicitly and should not be treated
as measured zero values.

### Step 7: Stop Stellar Quickstart

When finished:

```bash
docker stop stellar-quickstart
```

## Help and Version Commands

Display the available usage information:

```bash
weighin --help
```

Display the installed package version:

```bash
weighin --version
```

Both commands are standalone and offline. They do not require a fixture
file, Git repository, RPC endpoint, or native simulation helper.

## Exit Codes

| Exit code | Meaning |
|---|---|
| `0` | The CLI completed successfully. |
| `1` | A runtime, configuration, argument-validation, measurement, or other execution error occurred. |

The CLI exits with code `1` when execution fails, including when an
unsupported argument is supplied, a required measurement cannot be completed,
or configured comparison thresholds are violated.

The standalone CLI can compare two caller-supplied local fixture sets with
`--base-fixtures`. It uses existing WASM artifacts and the local
`weighin.toml` policy; it does not fetch or build source revisions.

The GitHub Action remains responsible for the full pull-request workflow:
checking out BASE and HEAD, building their contracts, comparing the resulting
measurements, and publishing PR reports. It exposes its own `result` output
(`pass` or `fail`) and fails the Action when comparison or policy evaluation
fails.

## Argument Validation

The CLI validates arguments before fixture loading, Git operations, and
network requests.

The following conditions are rejected:

- Unknown options.
- Missing option values.
- Duplicate scalar options such as `--rpc-url`, `--output`,
  `--helper-path`, `--base-fixtures`, and
  `--deployment-timeout-seconds`.
- `--deployment-timeout-seconds` values that are not integers from 1 through
  600.
- Unexpected positional arguments.
- Combining positional output paths with `--output`.
- Combining JSON stdout mode with a file output path.
- Combining JSON stdout mode with `--base-fixtures`.
- Treating a token beginning with `--` as an option value.

Use `--` to stop option parsing when a positional path begins with a dash.

Example:

```bash
weighin -- -fixtures.json results.json
```

## CLI Versus GitHub Action

The standalone CLI and GitHub Action serve different purposes.

| Capability | CLI | GitHub Action |
|---|---|---|
| Measure existing WASM files | Yes | Yes |
| Build HEAD contracts | No | Yes, by default |
| Build BASE contracts | No | Yes, by default |
| Compare two supplied local fixture sets | Yes (`--base-fixtures`) | Yes |
| Check out source revisions | No | Yes |
| Generate resource differences | Yes | Yes |
| Enforce local comparison policies | Yes | Yes |
| Enforce PR regression policies | No full PR context | Yes |
| Generate PR benchmark reports | No | Yes |
| Generate PR metadata | No | Yes |
| Publish PR comments | No | Through separate comment workflow |

The GitHub Action accepts additional inputs such as `base-ref`,
`fixtures-path`, and `config-path`. These are Action inputs, not standalone
CLI options.

## Troubleshooting

### RPC is not reachable

Confirm that the Stellar Quickstart container is running:

```bash
docker ps
```

Check the RPC health endpoint:

```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' \
  http://localhost:8000/rpc
```

### Fixture file not found

Confirm that the fixture file exists in your current working directory
or provide its relative or absolute path as the first positional argument.

### WASM artifact not found

Verify that the contract was built successfully and that `wasm_path`
points to the correct artifact relative to the fixture file.

### RPC protocol incompatibility

Ensure that the RPC endpoint uses a supported standalone network and
protocol version.

### Native helper failure

Check the helper installation and compatibility. If you already have a
compatible helper, supply it using `--helper-path`.

## Related Documentation

- [Integration Guide](INTEGRATION-GUIDE.md)
- [Configuration Reference](CONFIGURATION.md)
- [Architecture](ARCHITECTURE.md)
- [Native Measurement](native-measurement.md)
- [Contract Build](contract-build.md)
- [Known Limitations](KNOWN_LIMITATIONS.md)
