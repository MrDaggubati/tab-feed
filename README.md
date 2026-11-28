# Tab Feed

![Status: Beta](https://img.shields.io/badge/status-beta-orange) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

*Less browser clutter. Retain what matters.*

Capture browser tabs, organize them into categories, find them instantly, and burn links when you no longer need them.

<h3 align="center">Capture → Close → Search → Organize → Revisit → 🔥 Burn</h3>

<h3 align="left">Why</h3>
With chat interfaces tabs may be bygone era's headache yet a 100+ opened tabs is still quite common for an inquisitive mind.
This combines rss, queue, tab management into one interface\


![Tab Feed — Reading workspace](./screenshot.png)

- Delivered as a browser plugin and a companion docker container self managed as local/ remote 
- See the [security caveat](#security-caveat).


## Quick start

Requires Git, Make, OpenSSL, Docker or Podman, and Firefox or Waterfox.

```sh
git clone https://github.com/MrDaggubati/tab-feed.git
cd tab-feed
make server
make url
```

**Install the extension:**

- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/7dc3379626e74e5c9c10/) — public approval pending.
- [GitHub Releases](https://github.com/MrDaggubati/tab-feed/releases) — use a Mozilla-signed XPI for permanent manual installation, when available.
- **Try locally now:** run `make client` (requires `zip`), then open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on**, and choose `dist/tab-feed.xpi`.

Enter the server URL and token from `make url` in the extension and select **Save and sync now**. Open the printed reading queue URL. Verify that links appear before closing browser tabs.

## Features

- Persistent reading queue with automatic tab capture and categorization.
- Search titles, URLs, groups and optional structured page metadata.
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

Tab titles, URLs, groups and optional metadata are sent to your configured server. Private browsing tabs are excluded. Full page bodies and cookies are not collected.

- Metadata enrichment is opt-in and requires site access.
- Keep tokens, queue URLs and generated local extension packages private.
- The server stores data as plaintext JSON and uses a shared read/write token.
- Use HTTPS and restricted network access for remote deployments. Do not expose the default HTTP endpoint to the internet.

Tab Feed is beta software for personal use, not public multi-tenant hosting. Browser compatibility and metadata extraction are best effort.

## Releases and verification

- Tagged releases are signed with GPG 
- Release artifacts include container archives, OCI digests, CycloneDX SBOM, checksums, Sigstore signatures and build attestations.
- Container registry publication is optional not done.
- Unsigned release XPIs are build artifacts, not permanent browser installers.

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
