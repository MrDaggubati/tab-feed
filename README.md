# Tab Feed

![Status: Beta](https://img.shields.io/badge/status-beta-orange) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

**Close browser tabs without losing your reading queue.**

Tab Feed captures browser tabs in a persistent, categorized reading queue. Close captured tabs to reduce browser clutter, then revisit the links on one web page or through RSS. Explicitly mark entries as read to dismiss them.

> **Beta software — work in progress.** Tab Feed is intended for experimentation and personal use. It needs further improvements in security, browser compatibility, configuration, and operational reliability. Interfaces and deployment conventions may change. It is not production-ready or designed for public, multi-tenant hosting.

## Features

- Self-hosted Python server using the standard library, without external Python dependencies.
- Browser extension designed for Waterfox and other compatible Gecko browsers.
- Single-page categorized reading queue with individual and group read actions.
- RSS 2.0 feed for all unread tabs, with individual feeds for tab groups and themes.
- OPML export for importing the section feeds into a compatible reader.
- Automatic synchronization after tab changes and a periodic five-minute resync.
- URL deduplication and preservation of the first-seen timestamp across synchronization and restarts.
- Local JSON persistence backed by a container volume.
- Token-based access to feeds and snapshot updates.
- Makefile-driven local or remote Docker deployment over SSH, configurable host ports, and extension packaging.

Tab Feed exports tab titles and URLs, not page contents. It retains captured URLs independently of browser tab lifetime.

## Architecture

```mermaid
flowchart LR
    B[Browser extension] -->|Tab snapshot / POST| S[Python HTTP server]
    S -->|Persist queue and read state| V[(JSON state / volume)]
    Q[Reading queue page] -->|GET queue / POST read| S
    R[RSS reader] -->|RSS or OPML / GET| S
```

The extension sends snapshots of open tabs. The server merges them by URL, retains missing tabs, and preserves read state. A browser group takes precedence over an inferred category. Multiple clients share one queue.

Closing a captured tab does not dismiss it. Marking an entry as read hides it from the web queue and subsequent RSS responses. Reopening or resynchronizing the same URL does not restore an unread entry. Read markers remain in persistent storage. External RSS readers maintain independent read state and may cache older entries.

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

Install Tab Feed from Firefox Add-ons (search for the published Tab Feed listing). Enter the server URL and local token from `make url` in the extension popup, then sync. Consumers do not need Mozilla credentials or extension build tools.

Open the **Reading queue** URL printed by `make url`:

```text
http://127.0.0.1:8787/queue?token=TOKEN
```

Verify that your links are present before closing browser tabs. Click a link to open it without dismissing it. Use **Mark as read** to dismiss one entry, or **Mark group as read** to dismiss the entries displayed in a group. Refresh the page to see newly synchronized tabs. Keep the queue URL private because it contains the token.

RSS and OPML are optional consumption interfaces. The web queue is authoritative for server-side read state.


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
| GET | `/queue?token=TOKEN` | Categorized unread reading queue |
| GET | `/feed.xml?token=TOKEN` | All unread tabs |
| GET | `/feed/research.xml?token=TOKEN` | Tabs in the `Research` section, if present |
| GET | `/opml.xml?token=TOKEN` | OPML list of section feeds |
| POST | `/push?token=TOKEN` | Merge captured tabs without deleting missing entries |
| POST | `/read?token=TOKEN` | Mark one or more URLs as read (URL-encoded form fields named `url`; redirects to queue) |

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

Unmatched tabs appear under `Other`. The supplied categories are initial examples, not mandatory themes.

Edit the category definitions and rebuild the extension to customize the rules. Hostname checks run before keyword checks; the first matching rule within each pass wins.

## Firefox extension

![Tab Feed icon](extension/icons/tabfeed.svg)

Install the published extension from Firefox Add-ons and configure the server URL and token. See [CONTRIBUTING.md](CONTRIBUTING.md) for maintainer build and signing procedures.

## Security and privacy

Tab titles and URLs can expose internal services, private research, URL parameters, or other sensitive information. The extension skips incognito tabs and selected browser-internal URL schemes, but does not sanitize arbitrary URLs.

- The Makefile generates a random 128-bit token in `.token` and reuses it across restarts. Independent fresh clones create independent tokens; multiple deployments from one clone share the token unless managed separately.
- The same token authorizes read and write operations. There are no separate reader credentials or per-user accounts.
- Tokens travel in query strings and may appear in RSS reader configuration, proxy logs, or other intermediaries. Use a trusted network and HTTPS; restrict log access.
- The server stores its queue and read markers as plaintext JSON. Protect the volume and its backups.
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
- Independent browser profiles, explicit requeue/undo, and read-marker retention management.
- Tabs closed before a successful sync may not be captured. Verify the queue before closing tabs.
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
