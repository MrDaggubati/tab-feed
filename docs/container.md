# Tab Feed container image

The server is optional. Standalone browser collection does not require a container.

[Docker Hub tags](https://hub.docker.com/r/mrdaggubati/tabfeed/tags) | [GitHub releases](https://github.com/MrDaggubati/tab-feed/releases)

## Run a published release

Use Docker or Podman on Linux, or a Linux container runtime on macOS or Windows. The versioned manifest selects Linux AMD64 or ARM64 automatically. Replace `X.Y.Z` with a published version from Docker Hub. No source checkout is required.

```sh
export TABFEED_TOKEN="$(openssl rand -hex 16)"
podman run -d --name tabfeed --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v tabfeed-data:/data \
  -e TABFEED_TOKEN docker.io/mrdaggubati/tabfeed:X.Y.Z
```

Keep the token securely for future restarts and extension configuration. Open `http://127.0.0.1:8787/` and configure server mode in the extension with that URL and token. Replace `podman` with `docker` if appropriate. For remote access, use a trusted HTTPS endpoint; do not expose the plain HTTP service publicly. Back up the `tabfeed-data` volume before upgrading. Removing the container does not remove the named volume.

## Tags and verification

| Tag | Purpose |
| --- | --- |
| `X.Y.Z` | Immutable release matching signed Git tag `vX.Y.Z` and extension manifest |
| `multiarch-dev` | Mutable development test image; not a stable release |
| `latest` | Optional explicit promotion of a published stable release |

Inspect architectures with `podman manifest inspect docker://docker.io/mrdaggubati/tabfeed:X.Y.Z`. The GitHub release asset `DOCKER-INDEX-DIGEST` records the signed registry index digest. Verify it using Cosign:

```sh
cosign verify \
  --certificate-identity https://github.com/MrDaggubati/tab-feed/.github/workflows/release.yaml@refs/tags/vX.Y.Z \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/mrdaggubati/tabfeed@sha256:REPLACE_WITH_INDEX_DIGEST
```

The release includes separate AMD64 and ARM64 SBOMs and Docker archives. The OCI archive is AMD64 only. See [publishing](publishing.md) for release controls and recovery.

## Development

```sh
make testbuild-multiarch
make test-multiarch
podman login docker.io
make push-test-multiarch CONFIRM_TEST_PUSH=yes
```

Only maintainers with registry write access can publish. Development publication does not change numeric release tags or `latest`.
