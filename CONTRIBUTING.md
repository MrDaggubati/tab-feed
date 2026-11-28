# Contributing to Tab Feed

Tab Feed is beta software. Submit reproducible issues and sanitized logs; never share tokens, private URLs or browser snapshots.

## Tests

Run `make test-container`, `make smoke`, and `make client-lint` as appropriate. Test changes in a compatible browser before release.

## Maintainer extension distribution

The published Firefox extension is generic. Consumers do not need Mozilla credentials. For development, `make client` produces a local XPI with deployment credentials; never publish this file. `make client-run` starts a temporary development installation.

Supply Mozilla Add-ons API credentials securely in the environment (`AMO_JWT_ISSUER`, `AMO_JWT_SECRET`) only when signing. Use `make client-sign AMO_CHANNEL=listed` for public listing submission and `make client-sign AMO_CHANNEL=unlisted` for private distribution. Follow Mozilla review and publication requirements. Signed artifacts appear in `dist/signed/`. Do not commit credentials or upload them to CI.

## Source and build integrity

Sign Git commits and release tags locally. CI uses GitHub OIDC for artifact attestations; do not upload private GPG keys.
