# Tab Feed

![Status: Beta](https://img.shields.io/badge/status-beta-orange) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

*Less browser clutter. Retain what matters.*

Capture browser tabs, organize them into categories, find them instantly, and burn links when you no longer need them.

<h3 align="center">Capture → Close → Search → Organize → Revisit → 🔥 Burn</h3>

## How it works

1. **Capture.** The browser extension synchronizes tab titles, URLs and group information with your self-hosted server. Empty and unsupported browser tabs are excluded.
2. **Close.** Once links appear in the queue, close their browser tabs. The links remain in their groups, even after browser and server restarts.
3. **Search.** Find saved links by title, URL, description or group on a single page. Filter and sort groups, scroll within each card, collapse or maximize groups, and switch between compact and detailed views.
4. **Organize.** Move retained links between groups or create a group. Close or ungroup matching browser tabs without dismissing saved links using extension 1.3 or later. Pinned tabs and other browser containers are protected. Close and Ungroup act on matching browser tabs for the selected links, not on the native group identity. Group actions apply to visible links only. Ungroup may change automatic categorization on the next sync; manual group overrides remain unchanged.
5. **Revisit.** Click a saved link to reopen the page. Opening a link does not dismiss it. With extension 1.1 or later, grant site access for your configured server using Save and sync now. Clicking a link focuses an existing matching tab (including pinned tabs and other windows), or opens a new tab if none exists. Without site access or the updated extension, links use normal browser navigation. Modified clicks retain normal browser behaviour.
6. **🔥 Burn.** Explicitly dismiss links when you no longer need them. Use **🔥 Burn**, **🔥 Burn group** or **🔥 Burn all**. With extension 1.2 or later and server site access, a successful server acknowledgement also closes matching unpinned tabs in the same Firefox container. Pinned tabs and other containers remain untouched. Without the updated extension, Burn only dismisses links. Read markers prevent synchronization from bringing dismissed links back.

Tab Feed is a reading queue, not a live tab mirror or a permanent bookmark manager. RSS and OPML are optional ways to consume the queue. External RSS readers have independent read states.

> **Beta — work in progress.** Tab Feed is intended for experimentation and personal use. Security, browser compatibility, configuration and operational reliability need further improvements. It is not designed for public, multi-tenant hosting.

## Get Tab Feed

- [Source code](https://github.com/iodevlabs/tab-feed)
- Firefox Add-ons: search for the published Tab Feed extension.
- Product article: link to be added when available.
- Docker Hub: image link and release tag to be added after publication.

## Features

- Self-hosted Python server using the standard library, without external Python dependencies.
- Browser extension designed for Waterfox and other compatible Gecko browsers.
- Single-page categorized reading queue with search, group filters, sorting, independently scrollable cards and individual or bulk dismissal.
- RSS 2.0 feed for all unread tabs, with individual feeds for tab groups and themes.
- OPML export for importing the section feeds into a compatible reader.
- Automatic synchronization after a 500 ms debounce (2-second scheduling deadline), periodic five-minute reconciliation, and live queue updates.
- Optional page descriptions and bounded raster favicons; searchable descriptions and compact/detailed views.
- Move links between groups by dragging or using the move button; manual assignments persist.
- URL deduplication and preservation of the first-seen timestamp across synchronization and restarts.
- Local JSON persistence backed by a container volume.
- Token-based access to feeds and snapshot updates.
- Makefile-driven local or remote Docker deployment over SSH, configurable host ports, and extension packaging.

Tab Feed exports tab titles, URLs and group information, with optional structured metadata (descriptions, authors, publishers, topics, headings, dates, canonical URLs and small favicons). It does not collect full page bodies or cookie values. It retains captured URLs independently of browser tab lifetime.

## Architecture

```mermaid
flowchart LR
    B[Browser extension] -->|Tab snapshot / POST| S[Python HTTP server]
    S -->|Persist queue and read state| V[(JSON state / volume)]
    Q[Reading queue page] -->|GET queue / POST read| S
    R[RSS reader] -->|RSS or OPML / GET| S
```

The extension sends snapshots of open tabs. The server merges them by URL, retains missing tabs, and preserves read state. A manual queue group takes precedence over a browser group, which takes precedence over an inferred category. Multiple clients share one queue.

Closing a captured tab does not dismiss it. Marking an entry as read hides it from the web queue and subsequent RSS responses. Reopening or resynchronizing the same URL does not restore an unread entry. Read markers remain in persistent storage. External RSS readers maintain independent read state and may cache older entries.

## Quick start

### Prerequisites

- GNU Make, a POSIX-compatible shell, and OpenSSL for local token generation.
- Python 3 is not required on the host for Make-based deployment or tests. Standalone server execution requires Python.
- Docker, or Podman for local deployments.
- `zip` only if building an extension locally.
- Waterfox or another compatible Gecko browser. Permanent installation may require a signed extension.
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

Verify that your links are present before closing browser tabs. Click a link to open it without dismissing it. Use **🔥 Burn** to dismiss one entry, **🔥 Burn group** to dismiss a group, or **🔥 Burn all** to clear the queue. With extension 1.2 or later and site access, matching unpinned tabs in the same browser container close only after server acknowledgement. The visible queue checks for changes every two seconds and preserves filters, view modes and scroll positions during updates. Keep the queue URL private because it contains the token.

RSS and OPML are optional consumption interfaces. The web queue is authoritative for server-side read state.


### Configure a different port

```sh
make server PORT=9090
```

The external port changes to `9090`. The container continues to listen on `8787`. To avoid repeating parameters:

```sh
cp local.mk.example local.mk
```

Edit `local.mk`, then run `make server`. Configure the published extension using the URL and token printed by `make url`.

### Deploy to a remote host

Configure SSH access and ensure the remote user can access Docker on the target host. The local Docker CLI connects to the remote daemon; a separate source checkout on the remote host is not needed.

```sh
make server TARGET=user@server PORT=9090
```

An SSH configuration alias is also accepted. Use `HOST` or `SERVER_URL` if the browser must connect through a different address, DNS name, or HTTPS reverse proxy.

Remote deployment binds to all interfaces by default. Restrict access with a firewall or VPN, and use HTTPS for network traffic. Do not expose the default HTTP endpoint directly to the internet.

### Run a published Docker image

Once a public image is available, Docker users can deploy it without building from source. Replace `DOCKERHUB_NAMESPACE/tab-feed:RELEASE_TAG` with the published image reference. Prefer a versioned tag or immutable digest.

From the cloned repository (to reuse the Makefile and local token management):

```sh
docker pull DOCKERHUB_NAMESPACE/tab-feed:RELEASE_TAG
make run IMAGE=DOCKERHUB_NAMESPACE/tab-feed VERSION=RELEASE_TAG
make url
```

`make run` uses the image directly, retains the named data volume and generates a local token if necessary. Install the published extension and enter the printed server URL and token. No Mozilla credentials are required for consumers.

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
| POST | `/read?token=TOKEN` | Burn links through the normal server form; requires CSRF token |
| POST | `/move?token=TOKEN` | Set or clear manual group assignments; requires CSRF token |
| GET | `/revision?token=TOKEN` | Check whether queue state changed |
| POST | `/api/burn` | Extension burn API; bearer token, action header and CSRF token; returns exact newly burned URLs |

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

Manual group assignments take precedence over browser tab group names, which take precedence over inferred categories. Use ↪ to move a link into an existing or new group, or drag its handle onto another group. Use automatic group to remove a manual override. Moving links does not move native browser tabs. Ungrouped tabs are classified using hostname and keyword rules in `extension/categories.js`.

Unmatched tabs appear under `Other`. The supplied categories are initial examples, not mandatory themes.

Edit the category definitions and rebuild the extension to customize the rules. Hostname checks run before keyword checks; the first matching rule within each pass wins.

## Firefox extension

![Tab Feed icon](extension/icons/tabfeed.svg)

Install the published extension from Firefox Add-ons and configure the server URL and token.

## Security and privacy

Tab titles and URLs can expose internal services, private research, URL parameters, or other sensitive information. The extension skips incognito tabs, non-HTTP(S) URLs and its configured server origin. The server also removes recognized self-captured endpoints, including those containing the active deployment token. Older aliases using a different token may require manual cleanup. Arbitrary external URL parameters are not sanitized.

Optional metadata requires explicit opt-in and site access. Firefox may additionally request website-content data consent. Metadata is sent only to the configured Tab Feed server; the extension may fetch a small same-origin raster favicon without credentials or redirects. Disabling metadata stops future enrichment but retains previously saved metadata.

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
├── server/queue.css        # Reading queue visual design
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
- Live updates use short polling while the queue is visible; browser scheduling, network latency and server availability affect reflection time.
- Optional metadata is best effort. Restricted pages, unavailable permissions, SVG, oversized and cross-origin favicons may be omitted.
- Burn-and-close cannot close tabs in another browser profile or Firefox container, and leaves pinned tabs open.
- Tabs closed before a successful sync may not be captured. Verify the queue before closing tabs.
- Browser compatibility testing, extension permissions review, and reliable signed distribution.
- Stronger input validation, error reporting, synchronization retry behavior, and collision handling for section slugs.
- Backup and recovery guidance and broader integration tests.

## Continuous integration

GitHub Actions runs containerized unit and smoke tests, extension linting, Checkov, Bandit, Gitleaks and Trivy. The workflow retains security reports, a container CycloneDX SBOM, generic unsigned extension and scanned image archive. Successful public default-branch builds receive provenance and SBOM attestations. No host Python installation or pip setup is required. Checkov and Bandit run in tool containers. Review scanner image provenance and pin remaining mutable dependencies before treating this pipeline as production-grade.

## Maintenance and support

Tab Feed is independently maintained beta software, provided as-is under the MIT license. External contributions and pull requests are not accepted at this time. Dedicated support, community infrastructure and response-time commitments are not provided. Users may self-host, fork and modify the project under the license.

## License

Tab Feed is licensed under the [MIT License](LICENSE).

### Release integrity

Tagged releases require a verified maintainer GPG signature and successful CI. Release assets include the scanned container archive, OCI image archive, manifest digest, CycloneDX SBOM, checksums, a Sigstore checksum signature bundle and GitHub build attestations. The XPI build artifact is unsigned for Mozilla; install the Mozilla-signed add-on instead. Registry publication is opt-in and disabled by default.
