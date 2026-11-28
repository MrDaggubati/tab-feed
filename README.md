# Tab Feed

![Status: Beta](https://img.shields.io/badge/status-beta-orange) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

**Turn your open browser tabs into a self-hosted RSS feed.**

Tab Feed connects a Gecko-based browser extension to a lightweight Python server. It publishes the current set of open tabs as RSS feeds, organized by browser tab groups or rule-based themes. Subscribe from an RSS reader to revisit research, documentation, engineering articles, and other open pages without having to manage a separate bookmark collection.

> **Beta software — work in progress.** Tab Feed is intended for experimentation and personal use. It needs further improvements in security, browser compatibility, configuration, and operational reliability. Interfaces and deployment conventions may change. It is not production-ready or designed for public, multi-tenant hosting.

## Features

- Self-hosted Python server using the standard library, without external Python dependencies.
- Browser extension designed for Waterfox and other compatible Gecko browsers.
- RSS 2.0 feed for all open tabs, with individual feeds for tab groups and themes.
- OPML export for importing the section feeds into a compatible reader.
- Automatic synchronization after tab changes and a periodic five-minute resync.
- URL deduplication and preservation of the first-seen timestamp while a tab remains in the snapshot.
- Local JSON persistence backed by a container volume.
- Token-based access to feeds and snapshot updates.
- Makefile-driven local or remote Docker deployment over SSH, configurable host ports, and extension packaging.

Tab Feed exports tab titles and URLs, not page contents. It is a current-session view, not a browsing history archive or a permanent bookmark manager.

## Architecture

```mermaid
flowchart LR
    B[Browser extension] -->|Tab snapshot / POST| S[Python HTTP server]
    S -->|Persist snapshot| V[(JSON state / volume)]
    R[RSS reader] -->|RSS or OPML / GET| S
```

The extension collects tabs, applies grouping and categorization, and sends a complete snapshot to the server. Each successful push replaces the previous snapshot. Closing a tab removes it on the next successful non-empty sync. Empty snapshots and window-closing events are suppressed by the extension to preserve the last snapshot when the browser shuts down.

The server stores one snapshot, shared across all clients using the same instance. It does not merge independent browser sessions.

## Quick start

### Prerequisites

- GNU Make, a POSIX-compatible shell, and OpenSSL for local token generation.
- Python 3 is not required on the host for Make-based deployment or tests. Standalone server execution requires Python.
- Docker, or Podman for local deployments.
- `zip` only if building an extension locally.
- Waterfox or another compatible Gecko browser. Permanent installation may require a signed extension.
- Node.js and `npx` only for extension maintainer/development tasks (lint, temporary run, signing).
- An RSS reader that supports RSS 2.0 and, optionally, OPML import.

Clone this repository and change into its root directory. Run:

```sh
make server
```

Install the public Firefox Add-ons listing when available, then enter the server URL and token from `make url` in the extension popup. No Mozilla API credentials or extension build tools are needed by consumers. Until the listing is published, use a maintainer-provided signed generic XPI or build a local development package with `make client`.

```sh
make client
```

`make server` builds and starts the container, creates `.token` if necessary, and prints the server and feed URLs. `make client` creates `dist/tab-feed.xpi` with the selected server URL and local token embedded.

For a temporary development installation in Waterfox:

```sh
make client-run
```

Alternatively, try `make client-install` or use the browser's add-on manager to install the XPI. Browsers that enforce signing may reject an unsigned package; use the signed build workflow below in that case.

Open the Tab Feed extension popup to check or change its server URL and token. Existing saved settings take precedence over packaged defaults.

Run `make url` to retrieve the feed URLs and import them into your reader. Keep this output private because it contains the token.

### Configure a different port

```sh
make server PORT=9090
make client PORT=9090
```

The external port changes to `9090`. The container continues to listen on `8787`. To avoid repeating parameters:

```sh
cp local.mk.example local.mk
```

Edit `local.mk`, then run `make server` and `make client`. Both use the same local configuration.

### Deploy to a remote host

Configure SSH access and ensure the remote user can access Docker on the target host. The local Docker CLI connects to the remote daemon; a separate source checkout on the remote host is not needed.

```sh
make server TARGET=user@server PORT=9090
make client TARGET=user@server PORT=9090
```

An SSH configuration alias is also accepted. Use `HOST` or `SERVER_URL` if the browser must connect through a different address, DNS name, or HTTPS reverse proxy.

Remote deployment binds to all interfaces by default. Restrict access with a firewall or VPN, and use HTTPS for network traffic. Do not expose the default HTTP endpoint directly to the internet.

## Configuration reference

| Variable | Default | Purpose |
| --- | --- | --- |
| `TARGET` | `local` | Local deployment or SSH destination |
| `PORT` | `8787` | Published host port |
| `HOST` | `127.0.0.1` locally; resolved SSH hostname remotely | Client-facing hostname |
| `BIND` | `127.0.0.1` locally; `0.0.0.0` remotely | Host interface to bind |
| `SERVER_URL` | `http://$(HOST):$(PORT)` | Extension and printed feed base URL |
| `NAME` | `tabfeed` | Container name |
| `VOLUME` | `tabfeed-data` | Persistent state volume |
| `IMAGE` | `tabfeed` | Container image name |
| `VERSION` | `latest` | Container image tag |
| `CONTAINER` | Docker, otherwise Podman | Container executable |
| `BROWSER` | Auto-detected Waterfox | Browser executable or command |

Use Make arguments (`make server PORT=9090`), environment variables (`PORT=9090 make server`), or `local.mk`. Command-line Make assignments take precedence over ordinary file assignments.

## Feed API

The examples below use `TOKEN` as a placeholder, not a real credential.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/` | Health response and current tab count (no authentication) |
| GET | `/feed.xml?token=TOKEN` | All open tabs |
| GET | `/feed/research.xml?token=TOKEN` | Tabs in the `Research` section, if present |
| GET | `/opml.xml?token=TOKEN` | OPML list of section feeds |
| POST | `/push?token=TOKEN` | Replace the current tab snapshot |

Example snapshot body:

```json
{
  "tabs": [
    {
      "title": "Kubernetes documentation",
      "url": "https://kubernetes.io/docs/",
      "group": "Research",
      "category": "Kubernetes & Platform"
    }
  ]
}
```

The extension sends JSON as `text/plain`. When a token is configured, requests to feeds and the push endpoint without the correct token receive HTTP 403.

## Grouping and themes

Browser tab group names take precedence over inferred categories. Ungrouped tabs are classified using hostname and keyword rules in `extension/categories.js`.

The default themes include code repositories, Kubernetes and platform engineering, AI and ML, engineering blogs, documentation, video, self-hosted services, and business partners. Unmatched tabs appear under `Other`.

Edit the category definitions and rebuild the extension to customize the rules. Hostname checks run before keyword checks; the first matching rule within each pass wins.

## Extension signing and distribution

![Tab Feed icon](extension/icons/tabfeed.svg)

The icon is shared by the toolbar and add-on manager.

A locally generated XPI contains deployment credentials. **Never publish that XPI.**

For a generic signed package, obtain Mozilla Add-ons (AMO) API credentials and provide them securely through the environment as `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. Then run:

```sh
make client-sign
make client-install
```

The signing target uses the source extension with an empty token and requests unlisted signing. Signed artifacts appear in `dist/signed/`. Configure the server URL and token in the extension popup after installation. Signing requires an external Mozilla account and successful review/validation; compatibility and acceptance are not guaranteed.

For public listing submission, use `make client-sign AMO_CHANNEL=listed` with maintainer credentials and follow Mozilla review and publication requirements. A successful signing request does not guarantee a public listing.

## Security and privacy

Tab titles and URLs can expose internal services, private research, URL parameters, or other sensitive information. The extension skips incognito tabs and selected browser-internal URL schemes, but does not sanitize arbitrary URLs.

- The Makefile generates a random 128-bit token in `.token` and reuses it across restarts. Independent fresh clones create independent tokens; multiple deployments from one clone share the token unless managed separately.
- The same token authorizes read and write operations. There are no separate reader credentials or per-user accounts.
- Tokens travel in query strings and may appear in RSS reader configuration, proxy logs, or other intermediaries. Use a trusted network and HTTPS; restrict log access.
- The server stores its snapshot as plaintext JSON. Protect the volume and its backups.
- Keep `.token`, `local.mk`, generated `build/` and `dist/` files, and runtime state out of version control. The tracked `extension/config.js` contains only non-secret defaults.
- Direct Python execution can operate without authentication on loopback. Supply a token even for local use if other local processes are not trusted.

If a token is exposed, stop the affected server, remove its local `.token`, run `make server` and update all affected clients and feed subscriptions. This procedure assumes a single deployment per clone. Do not use `make purge` to rotate credentials because it also attempts to delete saved state.

## Operations and development

| Command | Purpose |
| --- | --- |
| `make help` | List supported targets |
| `make status` | Show container status and health |
| `make logs` | Follow container logs |
| `make restart` | Recreate the container with the existing token and volume |
| `make stop` | Remove the container, preserving the volume |
| `make url` | Print credentials and feed URLs (private output) |
| `make test` | Run Python unit tests |
| `make test-container` | Run unit tests inside a local container |
| `make smoke` | Run local container integration checks |
| `make client-lint` | Lint the built extension with web-ext |
| `make clean` | Delete build artifacts and Python caches |
| `make purge` | Remove the container and attempt to delete the volume and local token |

**Warning:** `make purge` is destructive. Confirm the selected target and volume before using it. Volume deletion errors are ignored by the current Makefile, so verify removal separately when required.

You can also run the server without a container:

```sh
make token
TABFEED_TOKEN="$(cat .token)" python3 server/tabfeed.py --port 9090
```

Use `--host`, `--port`, and `--state` to configure the standalone server. The default state file is `tabfeed-state.json` in the current working directory.

## Repository structure

```text
.
├── server/tabfeed.py       # HTTP API, feed generation, state persistence
├── extension/             # Browser extension and generic defaults
├── tests/test_tabfeed.py   # Python unit tests
├── scripts/smoke.sh       # Container smoke test
├── Dockerfile             # Server image
├── Makefile               # Deployment and development workflows
├── local.mk.example       # Example local configuration
├── LICENSE                # MIT license
└── README.md
```

## Known limitations and proposed improvements

Tab Feed is still in beta. The following items are improvement areas, not implemented features or release commitments:

- Per-instance credentials, explicit token rotation, and separate read/write authorization.
- Native HTTPS or documented reverse-proxy integration, and alternatives to query-string credentials.
- More complete URL privacy filters and configurable exclusions.
- Independent browser profiles and multi-client snapshot isolation.
- Browser compatibility testing, extension permissions review, and reliable signed distribution.
- Stronger input validation, error reporting, synchronization retry behavior, and collision handling for section slugs.
- Backup and recovery guidance, automated CI, release packaging, and broader integration tests.

## Continuous integration

GitHub Actions runs containerized unit and smoke tests, extension linting, Checkov, Bandit, Gitleaks and Trivy. The workflow retains security reports, a container CycloneDX SBOM, generic unsigned extension and scanned image archive. Successful public default-branch builds receive provenance and SBOM attestations. No host Python installation or pip setup is required. Checkov and Bandit run in tool containers; their image tags should be pinned to reviewed digests before treating this pipeline as production-grade.

## Contributing

Issues, reproducible bug reports, documentation improvements, and patches are welcome. Include the browser version, deployment mode, and relevant sanitized logs when reporting a problem. Never attach real tokens, private URLs, or browser snapshots.

Run `make test` or `make test-container` before submitting server changes. Both run in the container. For extension changes, run `make client-lint` and test synchronization in a compatible browser. Use `make smoke` for changes to the deployment or HTTP API when a container runtime is available.

## License

Tab Feed is licensed under the [MIT License](LICENSE).

## Maintainer signing

Configure the existing OSS GPG key locally (replace `YOUR_KEY_ID`):

```sh
git config --local user.signingkey YOUR_KEY_ID
git config --local gpg.format openpgp
git config --local commit.gpgsign true
git config --local tag.gpgsign true
```

GitHub Actions uses OIDC and keyless attestations; do not upload the GPG private key or Mozilla credentials to the CI workflow. Mozilla signing is a separate maintainer operation.
