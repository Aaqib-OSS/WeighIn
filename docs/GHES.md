
# Using WeighIn with GitHub Enterprise Server

This guide explains how to configure WeighIn for repositories hosted on
GitHub Enterprise Server (GHES).

WeighIn can run in enterprise environments using self-hosted GitHub Actions
runners, provided the runner has the required dependencies, repository
access and network connectivity.

The examples below assume an administrator has configured a GHES instance
and registered a Linux self-hosted runner.

## 1. Prerequisites

Before configuring WeighIn, ensure that the runner has:

- A supported Linux x64 environment.
- Git.
- Node.js 24 runtime support for the GitHub Action.
- Rust and the `wasm32v1-none` target.
- The required Stellar CLI version.
- Docker Engine and permission to access its daemon.
- Network access to the enterprise GitHub API.
- Network access to the configured Stellar RPC endpoint.

Refer to the main repository README and the benchmark workflow for the
currently tested toolchain versions.

## 2. Configure a Self-Hosted Runner

Navigate to:

Repository Settings → Actions → Runners

Alternatively, configure an organization-level runner if multiple
enterprise repositories will use WeighIn.

Register a Linux runner and assign an appropriate label.

Example runner labels:

```text
self-hosted
linux
x64
weighin
```

A workflow can target this runner using:

```yaml
runs-on: [self-hosted, linux, x64, weighin]
```

Use a dedicated runner for benchmark workloads where possible.

Do not run untrusted pull-request workloads on a persistent privileged
runner that has access to sensitive enterprise resources.

## 3. Configure GitHub Enterprise API Endpoints

GitHub Actions provides environment information describing the current
GitHub server and API endpoint.

For GHES installations, these values should point to the enterprise
instance rather than GitHub.com.

The relevant environment variables are:

- `GITHUB_SERVER_URL`: Base URL of the enterprise GitHub instance.
- `GITHUB_API_URL`: REST API base URL of the enterprise instance.

Example enterprise installation:

```text
GITHUB_SERVER_URL=https://github.enterprise.example.com
GITHUB_API_URL=https://github.enterprise.example.com/api/v3
```

Replace `github.enterprise.example.com` with the hostname of your
enterprise installation.

Do not hardcode these values into WeighIn source files.

GitHub Actions normally provides these environment variables to workflow
steps. Verify their values on the self-hosted runner before troubleshooting
API connectivity.

For a diagnostic workflow step:

```yaml
- name: Verify GitHub Enterprise endpoints
  shell: bash
  run: |
    echo "GitHub server: ${GITHUB_SERVER_URL}"
    echo "GitHub API: ${GITHUB_API_URL}"

    test -n "${GITHUB_SERVER_URL}"
    test -n "${GITHUB_API_URL}"
```

Only print endpoint URLs. Never print authentication tokens.

WeighIn uses GitHub's Actions context and Octokit integration for
pull-request comment operations. The GitHub API endpoint must therefore
be reachable from the runner.

## 4. Configure Docker Permissions

WeighIn's benchmark workflow may use Docker to start a local Stellar
network.

The runner account must have permission to communicate with the Docker
daemon.

Check the installation:

```bash
docker version
docker info
```

Check whether the runner user can start a container:

```bash
docker run --rm hello-world
```

On Linux installations using the Docker group, an administrator can
grant the runner account access:

```bash
sudo usermod -aG docker <runner-user>
```

Restart the runner service or start a new login session after changing
group membership.

The Docker group effectively grants root-level control over the host.
Only grant this permission to trusted runner accounts.

For hardened enterprise environments, consider an isolated runner
provisioned specifically for benchmark jobs.

## 5. Configure Enterprise Repository Token Permissions

WeighIn requires different permissions depending on the workflow.

### Benchmark workflow

The benchmark workflow normally needs read-only repository access.

Example:

```yaml
permissions:
  contents: read
```

The runner also needs permission to fetch the BASE revision and read the
repository's benchmark configuration.

### Pull-request comment workflow

Posting or updating a pull-request comment requires additional permission:

```yaml
permissions:
  contents: read
  pull-requests: write
```

The consumer workflow also needs the appropriate pull-request metadata
access for its validation and stale-report checks.

If using a personal access token instead of the default GitHub Actions
token, ensure that the token:

- Belongs to an authorized enterprise account.
- Has access to the private repository.
- Has the required repository permissions.
- Has been approved by enterprise organization policies.
- Has not expired or been revoked.

For fine-grained tokens, grant access to the target repository and the
minimum permissions required by the workflow.

For classic tokens, follow the organization's enterprise token policy.

Use the GitHub Actions secret store rather than embedding tokens in
workflow files.

Example:

```yaml
- name: Run WeighIn
  uses: WeighInNG/WeighIn@<REVIEWED_COMMIT_SHA>
  with:
    github-token: ${{ secrets.WEIGHIN_GITHUB_TOKEN }}
    comment-author-mode: authenticated-user
    fixtures-path: weighin-fixtures.json
    config-path: weighin.toml
    rpc-url: http://localhost:8000/rpc
```

The `authenticated-user` mode is appropriate when the token belongs to
a regular user or bot account whose identity can be resolved through
the GitHub API.

When using the default `GITHUB_TOKEN` with the GitHub Actions bot,
retain the default `github-actions` comment-author mode.

WeighIn does not support arbitrary third-party GitHub App identities
through these two comment-author modes.

## 6. Example GHES Workflow

The following example demonstrates the basic configuration for a
self-hosted enterprise runner.

```yaml
name: WeighIn Enterprise Benchmark

on:
  pull_request:
    branches:
      - main

permissions:
  contents: read

jobs:
  benchmark:
    name: Soroban Resource Benchmark

    runs-on:
      - self-hosted
      - linux
      - x64
      - weighin

    timeout-minutes: 20

    steps:
      - name: Checkout
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Verify enterprise environment
        shell: bash
        run: |
          test -n "${GITHUB_SERVER_URL}"
          test -n "${GITHUB_API_URL}"
          docker info

      - name: Run WeighIn
        uses: WeighInNG/WeighIn@<REVIEWED_COMMIT_SHA>
        with:
          fixtures-path: weighin-fixtures.json
          config-path: weighin.toml
          rpc-url: http://localhost:8000/rpc
          report-path: weighin-report.md
          metadata-path: pr-metadata.json

      - name: Upload benchmark report
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: weighin-enterprise-report
          path: |
            weighin-report.md
            pr-metadata.json
```

Replace the illustrative action pin with a reviewed immutable commit
that is accessible to your enterprise instance.

The enterprise instance must be able to access the action repository,
or the action must be mirrored internally according to enterprise policy.

The example assumes that the Stellar RPC endpoint has already been
provisioned and is reachable from the runner.

The complete production workflow should also provision the required
Rust target, Stellar CLI and standalone Stellar network as shown in
the repository's benchmark workflow.

## 7. Enterprise Network and Access Considerations

Depending on the enterprise environment, the runner may require:

- DNS resolution for the enterprise GitHub hostname.
- Access to the enterprise REST API.
- Access to approved action download sources.
- Access to the container registry hosting the Stellar network image.
- Access to the configured Stellar RPC endpoint.
- Access to Git repositories used for BASE/HEAD comparisons.

For isolated environments, mirror required action dependencies and
container images through approved internal infrastructure.

Ensure that the runner can fetch the BASE branch without exposing
repository credentials in logs.

## 8. Troubleshooting

### GitHub API requests fail

Check:

```bash
echo "${GITHUB_SERVER_URL}"
echo "${GITHUB_API_URL}"
```

Verify that the API URL points to the enterprise API endpoint and
that the runner can reach it.

### Docker permission denied

Check:

```bash
docker info
groups
```

Confirm that the runner service has the required Docker permissions.

### BASE revision cannot be fetched

Verify:

- The repository is accessible to the runner.
- Checkout uses sufficient fetch depth.
- The runner has access to the enterprise Git remote.
- The requested BASE ref exists.

### Pull-request comments are not created

Check:

- `pull-requests: write` permission.
- Token access to the target private repository.
- Enterprise token restrictions.
- The configured comment-author mode.
- Enterprise API connectivity.

### Benchmark network cannot start

Verify Docker permissions, container image availability, port access
and connectivity to the local Stellar RPC endpoint.

## 9. Security Recommendations

- Use dedicated self-hosted runners for trusted benchmark workloads.
- Avoid sharing privileged runners with untrusted repositories.
- Store tokens in GitHub Actions secrets.
- Use immutable reviewed action references.
- Grant the minimum required repository permissions.
- Avoid printing credentials or authorization headers.
- Keep Docker and runner software updated.
- Follow enterprise policies for third-party actions and container images.

## Conclusion

WeighIn can be integrated into GitHub Enterprise Server environments
using appropriately configured self-hosted runners, enterprise API
endpoints, Docker permissions and repository tokens.

Validate the runner's network connectivity and security permissions
before enabling benchmark and pull-request comment workflows.
