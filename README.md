# Tab Feed

![Status: Beta](https://img.shields.io/badge/status-beta-orange) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

*Less browser clutter. Retain what matters.*

Capture browser tabs, organize them into categories, find them instantly, and burn links when you no longer need them.

<h3 align="center">Capture → Close → Search → Organize → Revisit → 🔥 Burn</h3>

<h3 align="left">Why</h3>
With chat interfaces tabs may be bygone era's headache yet a 100+ opened tabs is still quite common for an inquisitive mind.
This combines rss, queue, tab management into one interface\


![Tab Feed — Reading workspace](./screenshot.png)

- Delivered as a standalone browser extension with an optional self-hosted companion container.
- See the [security caveat](#security-caveat).


## Quick start

Choose your installation path. The server is optional.

```mermaid
flowchart TD
    A[Tab Feed] --> B[Standalone — default]
    A --> C[Self-hosted]
    A --> D[From source]
    B --> E[Install extension]
    E --> F[Enable Collect]
    C --> G[Start server]
    G --> H[Connect extension]
    D --> I[Build XPI]
    I --> J[Install or load temporarily]
    F --> K[Browser-local collection]
    H --> L[Server collection]
    J --> K
    classDef local fill:#e8f5e9,stroke:#388e3c,color:#173b20
    classDef server fill:#e3f2fd,stroke:#1976d2,color:#123451
    classDef dev fill:#fff3e0,stroke:#ef6c00,color:#613000
    class B,E,F,K local
    class C,G,H,L server
    class D,I,J dev
```

| | Standalone | Self-hosted | From source |
|---|---|---|---|
| Best for | Everyday browsing | Your own server | Development |
| Server required | No | Yes | Optional |
| Storage | Browser-local | Persistent server volume | Local or server |

### 🟢 Option 1 — Standalone (default)

**Install → Enable Collect → Start browsing**

- Install from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/7dc3379626e74e5c9c10/).
- Open the Tab Feed toolbar popup and select **Open local queue**.
- Enable **Collect**. Collection starts paused by default.
- Optionally enable **Transient** and confirm automatic closure.

No server, account or external service is required.

| Control | Behaviour |
|---|---|
| Collect | Automatically capture eligible tabs and preserve native browser groups. |
| Transient | Close eligible visited tabs when returning to their configured source, after closure is explicitly enabled. |
| Stream | Temporary collection: 72 hours and 200 entries by default. |
| Save | Keep entries without automatic expiration. |
| Burn | Remove entries and close matching eligible tabs. |

Expired stream entries are removed, not archived. Browser undo may restore closed tabs but cannot guarantee recovery of unsaved work.

### 🔵 Option 2 — Self-hosted server

**Start server → Connect extension → Start browsing**

Requires Git, Make, OpenSSL and Docker or Podman.

```sh
git clone https://github.com/MrDaggubati/tab-feed.git
cd tab-feed
make server
make url
```

- Install the extension using Option 1's installation links.
- Configure server mode with the URL and token printed by `make url`.
- Select **Save and sync now** and open the printed queue URL.
- Verify that links appear before closing browser tabs.

Local and server queues remain separate. No automatic migration or cloud sync is provided.

### 🟠 Option 3 — Build from source

**Clone → Build → Install**

```sh
git clone https://github.com/MrDaggubati/tab-feed.git
cd tab-feed
make client-local
make client-install XPI=dist/tab-feed-local.xpi
```

- The build requires Python 3 and `zip` in addition to Git and Make.
- If the browser rejects the unsigned development XPI, open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on**, and choose `dist/tab-feed-local.xpi`.
- For permanent installation, use a Mozilla-signed XPI. `make client-install` opens an existing package; it does not build or sign it.
- Maintainers: see the [publishing guide](docs/publishing.md) for signing and release automation.

## How it works

```mermaid
flowchart LR
    A[Capture] --> B[Close] --> C[Search] --> D[Organize] --> E[Revisit] --> F[Burn]
    E --> C
```

- **Capture:** Collect links as you browse.
- **Close:** Reduce open tabs while retaining captured links.
- **Search:** Find links without navigating nested folders.
- **Organize:** Use native browser groups or manual categories.
- **Revisit:** Return to useful content.
- **Burn:** Discard links you no longer need.

Standalone collection uses browser-provided URLs and titles. Queue data stays in browser-local storage by default. Tab Feed does not request access to website content. See the [privacy policy](PRIVACY.md).

## Features

- Persistent reading queue with automatic tab capture and categorization.
- Search titles, URLs and groups.
- Compact and detailed views, collapsible groups and drag-and-drop organization.
- Revisit existing tabs without opening duplicates.
- Close or ungroup browser tabs without removing saved links.
- Burn individual links or groups when no longer needed. Pinned tabs and other browser containers are protected from automatic closure.
- RSS feeds and OPML export.

## Deployment

```sh
make server PORT=9090                     # Custom local port
make server TARGET=user@server PORT=9090   # Remote Docker host over SSH
make status                               # Container status
make logs                                 # Follow logs
make stop                                 # Stop, preserving data
```

Use `make url` with the same deployment parameters to retrieve connection details. Copy `local.mk.example` to `local.mk` to persist settings. Run `make help` for all targets.

## Architecture

```mermaid
flowchart LR
    B[Browser extension] -->|Tab snapshots| S[Python HTTP server]
    S --> V[(Persistent JSON volume)]
    Q[Reading queue] <-->|Search and organize| S
    R[RSS reader] <-->|RSS / OPML| S
```

The server uses the Python standard library. No external database, cloud account or AI service is required. Closing tabs preserves captured links; burning links removes them from the active queue and prevents synchronization from restoring them.

## Privacy and security

In optional server mode, tab titles, URLs and groups are sent to your configured server. Private browsing tabs are excluded. Full page bodies and cookies are not collected.

- Tab Feed manages references to websites, not their contents. The inline preview displays saved link information only.
- URLs and titles may themselves contain confidential information.
- Previously collected structured metadata on a self-hosted server is not automatically deleted by an extension upgrade.
- Keep tokens, queue URLs and generated local extension packages private.
- The server stores data as plaintext JSON and uses a shared read/write token.
- Use HTTPS and restricted network access for remote deployments. Do not expose the default HTTP endpoint to the internet.

Tab Feed is beta software for personal use, not public multi-tenant hosting. Browser compatibility is best effort.

### Browser permissions

Standalone mode requires no website host access. The extension declares the following mandatory permissions:

| Permission | Purpose |
|---|---|
| `tabs` | Read browser-provided URLs, titles and favicons; manage tabs. |
| `tabGroups` | Preserve native browser groups. |
| `storage` | Store the queue and preferences locally. |
| `alarms` | Run periodic collection and retention cleanup. |
| `cookies` | Preserve Firefox container isolation when creating tabs with `cookieStoreId`. Tab Feed does not call the cookies API. |

Optional HTTP(S) host permissions are declared to support user-configured self-hosted servers. The extension requests only the configured server hostname; browser match patterns cannot restrict ports, so queue navigation also checks the exact server origin. Standalone mode does not request these permissions. Leave private-window access disabled.

Mozilla's `browsingActivity` disclosure covers tab information, including URLs and titles. It does not imply external transmission. The extension no longer declares `websiteContent`, extracts page bodies or injects content extraction scripts into websites.

See the [privacy policy](PRIVACY.md) for storage and synchronization details. Run `make client-test` to check the permission allowlist and content-access regression tests.

## Runtime dependencies

Vanilla JavaScript, HTML and CSS; browser WebExtension APIs. The optional Python 3.12 server imports only standard-library modules. No third-party npm or pip runtime packages, external database, Wasm or hosted API are required. The optional image depends on the Python slim base and its OS packages. Build and CI tools are separate: Git, Make, zip, OpenSSL, Docker/Podman, Node.js, web-ext, Checkov, Bandit, Gitleaks, Trivy, Skopeo, Cosign and GitHub Actions.

## Releases and verification

- Tagged releases are signed with GPG 
- Release artifacts include container archives, OCI digests, CycloneDX SBOM, checksums, Sigstore signatures and build attestations.
- Versioned AMD64 and ARM64 server images: [Docker Hub](https://hub.docker.com/r/mrdaggubati/tabfeed/tags). See [container installation](docs/container.md).
- Unsigned release XPIs are build artifacts, not permanent browser installers.
- Install the signed extension from Firefox Add-ons; GitHub releases contain the verified unsigned build artifact.
- See [Publishing and release operations](docs/publishing.md) for the approval gate, release flow and recovery procedure.

## License and maintenance

[MIT License](LICENSE). Independently maintained and provided as-is. External contributions and dedicated support are not offered at this time.

<a id="security-caveat"></a>

**Security caveat:** 
   - Tab Feed uses token-based authentication, with tokens currently included in queue and feed URLs.
   - These tokens may appear in browser history, screenshots and access logs.
   - Tab Feed is intended for personal, self-hosted use within trusted environments. 
   - Do not expose it directly to the public internet. Use HTTPS for remote access.
   - Session-based authentication and credential-free queue URLs are planned improvements.

### Release verification

Release tags are GPG-signed using the Infer Origins OSS signing key.

- Identity: `oss.git@inferorigins.com`
- Fingerprint: `E6E7 B2B6 0D6D 7791 348F EE54 9089 E95C CB23 7BFE`
- [Public signing key](SIGNING-KEY.asc)

```sh
gpg --import SIGNING-KEY.asc
git verify-tag v0.2.0-beta.6
```

Release artifacts include SHA-256 checksums, Sigstore signatures, SBOMs and build provenance.

Standalone views include compact, detailed, magazine and flat grouped layouts with a dynamic topic filter. The inline preview displays saved link information only. No website content extraction or external metadata service is used.

### Standalone queue development

Run `make client-local` and load `dist/tab-feed-local.xpi` temporarily. The build generates the local queue shell from the existing Python queue renderer and copies the canonical `server/queue.js` and `server/queue.css`. Do not load the unbuilt source directory for local queue testing. Local collection policies are not yet applied to server synchronization. Inline preview displays saved link information only. Open the original website to read its content.
