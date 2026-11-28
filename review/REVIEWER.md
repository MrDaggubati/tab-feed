# Tab Feed — Mozilla reviewer instructions

Tab Feed is a self-hosted reading queue. The extension requires a separate local HTTP server; no developer account, external service, or private repository access is required. The JavaScript in `extension/` is the directly executable source. No transpilation or bundling is required.

## Start a disposable server

From the extracted archive, with Python 3.12 or compatible Python 3 installed:

```sh
export TABFEED_TOKEN=review-only-$(python3 -c 'import secrets; print(secrets.token_hex(16))')
printf 'Reviewer token: %s\n' "$TABFEED_TOKEN"
python3 server/tabfeed.py --host 127.0.0.1 --port 8787 --state /tmp/tabfeed-amo-review-$(date +%s).json
```

Alternatively, with GNU Make, OpenSSL and Docker or Podman installed, run `make server TARGET=local HOST=127.0.0.1 BIND=127.0.0.1 NAME=tabfeed-review IMAGE=tabfeed-review VOLUME=tabfeed-review-data PORT=8787`, then `make url TARGET=local PORT=8787` to print the token. Use a fresh extracted directory.

## Test the extension

1. Use a fresh Firefox test profile. Install the submitted extension, or load `extension/manifest.json` via `about:debugging#/runtime/this-firefox` → Load Temporary Add-on.
2. Open two or three non-sensitive test websites. Open the Tab Feed toolbar popup, enter `http://127.0.0.1:8787` and the generated token, then select Save and sync now. Grant server site access if prompted.
3. Open `http://127.0.0.1:8787/queue?token=YOUR_TOKEN` (replace YOUR_TOKEN). Confirm the links appear. Close an unpinned test tab; its captured link remains in the queue.
4. Search and move a link into another group. Revisit a link and verify tab reuse when the browser integration is enabled.
5. Burn a test link. It disappears from the unread queue; a matching unpinned tab in the same browser container may close after server acknowledgement. A pinned test tab must not close automatically.
6. Optional: enable page metadata in the popup, grant the requested website access and revisit test pages. Inspect the detailed queue view. Disable metadata to stop further enrichment.
7. Stop the Python server with Ctrl+C, or stop the container with `make stop TARGET=local NAME=tabfeed-review`. Remove disposable test state when finished.

The extension sends browsing information only to the server configured by the user. Use a test profile and test sites, not personal browsing data. See PRIVACY.md. No personal credentials or private deployment endpoint are needed.
