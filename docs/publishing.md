# Publishing Tab Feed

The release workflow submits the extension to the existing public Mozilla listing (AMO listed channel) and distributes the resulting signed XPI through GitHub Releases. The server image and existing supply-chain artifacts remain part of the release.

## Release flow

```mermaid
flowchart TD
  A[Update manifest version and documentation] --> B[Commit and push to protected main branch]
  B --> C[Create and push GPG-signed vX.Y.Z tag]
  C --> D{Verify main ancestry, tag signer and manifest version}
  D -->|Fail| X[Stop and correct source]
  D -->|Pass| E[Reusable CI workflow]
  E --> F[Python and JS tests; server smoke; generated XPI lint]
  E --> G[Static security scans]
  E --> H[AMD64 and ARM64 tests; scans; SBOMs; build artifacts]
  F --> I{All required jobs pass?}
  G --> I
  H --> I
  I -->|No| X
  I -->|Yes| J[Manual approval: amo-release environment]
  J -->|Reject| X
  J -->|Approve| K[Verify CI checksums and extract unsigned XPI]
  K --> L[Submit listed package to Mozilla]
  L --> M{Signed XPI returned?}
  M -->|No| N[Inspect AMO status; do not blindly resubmit]
  M -->|Yes| O[Check signed payload; save XPI and metadata]
  O --> Q[Publish and sign versioned Docker Hub index]
  Q --> P[Export OCI; checksums; Cosign; attestations]
  P --> R[Create or resume draft GitHub Release]
  R --> S[Upload all assets]
  S --> T[Publish release and report URL]
```

## One-time configuration

In repository Settings > Environments, create `amo-release`, configure required reviewers, allow self-approval if operating alone, and restrict deployments to release tags. Protect release tags and the release branch. The workflow alone does not enforce approval. Configure environment secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. Retain repository variables `OSS_GPG_PUBLIC_KEY` and `OSS_GPG_FINGERPRINT`. Add environment secret `DOCKER_HUB_PUBLISH_TOKEN` (Docker Hub user `mrdaggubati`, read/write access). Configure immutable numeric version tags on Docker Hub; leave development tags and `latest` mutable. Never store server tokens or AMO credentials in source or screenshots.

## Prepare a release

1. Test local and server modes, collection controls, and the remaining reader limitations. Replace `screenshot.png` with the new workspace screenshot if desired; additional screenshots can be linked from README. Remove private URLs, tokens and personal data from screenshots.
2. Choose a previously unused three-component numeric manifest version. The Git tag must exactly match it with a `v` prefix. Do not reuse a version submitted to AMO.
3. Run `make client-local`, `make client-test`, `make test-container`, and `make smoke`. Use `CONTAINER=/usr/bin/podman` locally if needed. Install the unsigned XPI temporarily through browser debugging.
4. Merge accepted changes into protected `main` through a pull request. Review main CI results before tagging.

Example (replace the version with an unused version matching the manifest):

```sh
git switch main
git pull --ff-only origin main
git tag -s v1.11.0 -m 'Tab Feed 1.11.0'
make check-release-version && git push origin v1.11.0
```

Open Actions, inspect the tag verification and CI reports, then approve the `amo-release` deployment. Checkov remains advisory; the other existing blocking checks retain their configured severity policies. No AMO credentials are needed in CI verification jobs.

## Publication and recovery

The signing job verifies the CI artifact checksums and extracts the verified unsigned XPI without rebuilding it. It submits through the existing Makefile using the listed channel and waits up to five hours for approval, checks the returned XPI version and signature material, compares the signed payload (excluding Mozilla signature files), and saves the XPI and release metadata as a workflow artifact. Signature material checks are not independent cryptographic Mozilla signature verification; test installation in a browser.

The approved signing job also publishes the verified AMD64 and ARM64 images as one Docker Hub index tagged `X.Y.Z`, verifies both child config digests, and signs the index with Cosign. The release job creates the existing AMD64 OCI archive, includes the ARM64 Docker archive and separate SBOM, records the registry index digest, signs checksums and attests artifacts. The AMD64 OCI archive digest is not the registry index digest. `latest` is not automatically promoted; use `make promote-latest` explicitly from the clean signed release checkout. It creates a draft GitHub Release, uploads assets, then publishes it. A failed publication job can be rerun while the signing artifact remains available (30 days; CI artifacts 14 days). An existing published release is not overwritten. If signing fails after Mozilla accepted the version, inspect the Developer Hub and recover the signed XPI before proceeding; automated recovery is not implemented. Do not blindly rerun signing or move a published tag. If registry publication fails after AMO signing, retain the signed workflow artifact and recover publication manually from the verified architecture archives. If the version tag already exists, verify its digest and signature; do not overwrite it. Automated recovery of the combined approval job is not implemented. See [container installation](container.md).

- [Latest release](https://github.com/MrDaggubati/tab-feed/releases/latest)
- [Signed XPI](https://github.com/MrDaggubati/tab-feed/releases/latest/download/tab-feed-signed.xpi)
- [Release metadata](https://github.com/MrDaggubati/tab-feed/releases/latest/download/release-metadata.json)

The download links become available after a successful release. Install the signed XPI via the browser add-on manager. Verify the SHA-256 checksum against `SHA256SUMS` and follow the README for GPG tag verification. GitHub generates release notes from the tagged changes.

If Mozilla review exceeds the approval timeout, stop and check Developer Hub. Do not retry submission of an accepted version. Recover the signed listed XPI and validate it against the retained CI artifact before manually completing publication. Automated delayed-review recovery is not implemented.
