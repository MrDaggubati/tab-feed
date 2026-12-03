# Publishing Tab Feed

The release workflow submits the extension to the existing public Mozilla listing (AMO listed channel) without waiting for review. The server image and existing supply-chain artifacts remain part of the release.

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
  L --> O[Record submission status; no review wait]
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

The approved job verifies CI checksums, extracts the verified unsigned XPI and submits it to the listed AMO channel with `AMO_APPROVAL_TIMEOUT=0`. A successful submission is recorded in release metadata; it does not establish Mozilla approval. No signed XPI is required or distributed by GitHub. Install from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/7dc3379626e74e5c9c10/) after review.

After successful submission, the same approved job publishes the verified AMD64 and ARM64 images as a versioned Docker Hub index, verifies child config digests and signs the index with Cosign. The release job exports the AMD64 OCI archive, includes the ARM64 archive and separate SBOM, signs checksums and attests artifacts. The AMD64 OCI archive digest differs from the registry index digest. `latest` is promoted explicitly with `make promote-latest`. See [container installation](container.md).

If submission or publication fails, check Developer Hub before retrying. Do not resubmit an accepted version or overwrite an immutable registry tag. Recover remaining publication manually from retained verified CI artifacts; automated partial-publication recovery is not implemented. Mozilla review does not consume runner time after submission.

- [Latest release](https://github.com/MrDaggubati/tab-feed/releases/latest)
- [Release metadata](https://github.com/MrDaggubati/tab-feed/releases/latest/download/release-metadata.json)
