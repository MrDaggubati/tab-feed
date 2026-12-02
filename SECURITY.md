# Security policy

Tab Feed is beta software. Security fixes are provided on a best-effort basis for the current default branch. No support or remediation SLA is guaranteed.

## Report a vulnerability

Use the repository's Security tab and **Report a vulnerability** if private vulnerability reporting is enabled. If it is unavailable, ask the maintainer for a private reporting channel without disclosing technical details publicly.

Include the affected revision, impact, reproduction steps and suggested mitigation. Remove tokens, private browsing data and feed URLs from all reports. Do not open a public issue containing credentials or exploitable details.

## Automated checks

The CI workflow runs on pushes, pull requests, manual requests and weekly. It performs unit tests, container smoke tests, extension lint, Checkov configuration checks, Bandit static analysis, Gitleaks history scanning and Trivy container vulnerability scanning. Reports and a CycloneDX SBOM are available as workflow artifacts for 14 days. Checkov is advisory during beta; scanner diagnostics are retained. Medium/high Bandit findings, detected secrets, all critical container vulnerabilities and high-severity container vulnerabilities with an available fix fail CI. High-severity vulnerabilities without an available fix remain visible in full JSON and SARIF reports and require review; they are not classified as non-exploitable. Trivy execution failures also fail CI. CI pulls a fresh base image and applies available distribution package updates before scanning. Branch protection must be configured separately to require these jobs before merging.

The server uses Python's standard library and the extension has no declared third-party package dependencies. The container scan covers known vulnerabilities in the base image and its installed packages; it does not prove the absence of vulnerabilities in application logic.

## Standalone threat boundary

Standalone mode does not require an HTTP server or transmit queue data. URLs and titles may still expose sensitive information at rest. Browser-profile access, extension permissions and automatic tab closure remain security and reliability considerations. Never assume a URL is safe merely because the originating website supplied it.

## Deployment precautions

Keep `.token`, `local.mk`, runtime state and generated extension packages private. Use HTTPS for network access, restrict access to trusted clients and rotate exposed tokens. Do not publish a personalised XPI.

## Build integrity

CI exports the scanned Docker image as a compressed archive and a generic unsigned extension, with SHA-256 checksums and a CycloneDX container SBOM. On successful pushes to the public repository's default branch, GitHub generates signed provenance for both archives and an SBOM attestation for the container archive. No registry publishing or browser-store signing is performed. The attestations identify the archive bytes, not a registry manifest digest.

Download the `tabfeed-build` workflow artifact, then verify using the GitHub CLI:

```sh
sha256sum -c SHA256SUMS
gh attestation verify tabfeed-image.tar.gz --repo OWNER/REPO
gh attestation verify tab-feed-unsigned.xpi --repo OWNER/REPO
```

The SBOM describes the container, not the browser extension or CI toolchain. Attestation does not establish a specific SLSA build level or guarantee absence of vulnerabilities.
