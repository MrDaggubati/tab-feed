# Tab Feed. Run `make help` for the list.
#
#   make server                    build + run the server on this machine
#   make server TARGET=ionas       ...or on another machine over SSH (ssh config alias,
#                                  user@host[:port], or ssh://user@host)
#   make client                    build the browser extension, URL + token already inside
#
# Put TARGET=ionas in local.mk (git-ignored) to make it the default.

IMAGE      ?= docker.io/mrdaggubati/tabfeed
VERSION    ?= dev
NAME       ?= tabfeed
PORT       ?= 8787
VOLUME     ?= tabfeed-data
# Podman if present, otherwise Docker
CONTAINER ?= $(shell command -v podman 2>/dev/null || command -v docker 2>/dev/null)
# Waterfox: on PATH, or in the usual tarball spots, or as a flatpak. Override with BROWSER=/path/to/waterfox
BROWSER    ?= $(or $(shell command -v waterfox 2>/dev/null),$(wildcard /opt/waterfox/waterfox ~/waterfox/waterfox),$(shell flatpak info net.waterfox.waterfox >/dev/null 2>&1 && echo "flatpak run net.waterfox.waterfox"))

# Where the container runs: "local" (this machine) or an SSH destination.
# The local docker CLI talks to the remote Docker daemon over SSH, so nothing is
# installed or checked out on the remote machine except the image and its volume.
-include local.mk
TARGET     ?= local

ifneq ($(filter-out local,$(TARGET)),)
REMOTE     := 1
DOCKER_URL := $(if $(filter ssh://%,$(TARGET)),$(TARGET),ssh://$(TARGET))
export DOCKER_HOST := $(DOCKER_URL)
# host part of the destination (no ssh://, user@ or :port), then resolved through
# ~/.ssh/config so an alias like "ionas" becomes its real HostName
SSH_NAME   := $(firstword $(subst :, ,$(lastword $(subst @, ,$(patsubst ssh://%,%,$(DOCKER_URL))))))
ifndef HOST
HOST       := $(or $(shell ssh -G $(SSH_NAME) 2>/dev/null | awk '$$1=="hostname"{print $$2; exit}'),$(SSH_NAME))
endif
endif
HOST       ?= 127.0.0.1
# Localhost only by default; on a remote machine it has to listen on the LAN.
BIND       ?= $(if $(REMOTE),0.0.0.0,127.0.0.1)
SERVER_URL ?= http://$(HOST):$(PORT)

LOCAL      := env -u DOCKER_HOST -u CONTAINER_HOST -u CONTAINER_CONNECTION
NODE_IMAGE ?= docker.io/library/node:22-bookworm-slim
WEB_EXT_VERSION ?= 10.7.0
TOOL_USER = $(if $(findstring podman,$(notdir $(CONTAINER))),--userns=keep-id --user $(shell id -u):$(shell id -g),--user $(shell id -u):$(shell id -g))
NODE_RUN = $(LOCAL) $(CONTAINER) run --rm $(TOOL_USER) -e HOME=/tmp -e npm_config_cache=/tmp/npm-cache
EXT_BUILD  := build/extension
XPI        ?= $(or $(lastword $(sort $(wildcard dist/signed/*.xpi))),dist/tab-feed.xpi)

.DEFAULT_GOAL := help
.PHONY: help check-runtime token build run server stop restart logs status url test test-container smoke \
        client client-lint client-run client-sign client-install client-update client-publish client-test clean purge

help: ## Show this help
	@awk 'BEGIN{FS=":.*## "} /^[a-zA-Z_-]+:.*## /{printf "  %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

check-runtime:
	@test -n "$(CONTAINER)" || { echo "No docker or podman found. Install one or set CONTAINER=..."; exit 1; }

token: ## Create .token if it does not exist yet
	@set -eu; if [ ! -f .token ]; then \
		command -v openssl >/dev/null || { echo "Install OpenSSL to generate a token" >&2; exit 1; }; \
		(umask 077; tmp=$$(mktemp .token.XXXXXX); trap 'rm -f "$$tmp"' EXIT; \
		 openssl rand -hex 16 > "$$tmp"; \
		 if ln "$$tmp" .token 2>/dev/null; then echo "Created .token"; else test -f .token; fi); \
	fi; grep -Eq '^[0-9a-f]{32}$$' .token || { echo "Invalid .token" >&2; exit 1; }

build: check-runtime ## Build the container image (on TARGET when set)
	$(CONTAINER) build -t $(IMAGE):$(VERSION) .

# Release targets use the exact signed Git tag, never a caller-selected version.
REGISTRY_IMAGE ?= $(IMAGE)
RELEASE_VERSION = $(patsubst v%,%,$(shell git describe --exact-match --tags HEAD 2>/dev/null))
RELEASE_IMAGE = $(REGISTRY_IMAGE):$(RELEASE_VERSION)
.PHONY: check-release-version build-multiarch inspect-multiarch push-multiarch promote-latest
DEV_MANIFEST := $(REGISTRY_IMAGE):multiarch-dev
PLATFORMS := linux/amd64,linux/arm64
.PHONY: testbuild-multiarch test-multiarch push-test-multiarch
check-release-version:
	@set -eu; fail() { echo "Release validation: $$*" >&2; exit 1; }; \
		tags=$$(git tag --points-at HEAD | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$$' || true); \
		test "$$(printf '%s\n' "$$tags" | grep -c . || true)" = 1 || fail "HEAD must have exactly one release tag vX.Y.Z"; \
		git verify-tag "$$tags" || fail "Invalid tag signature"; \
		git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main || fail "Cannot fetch origin/main"; \
		git merge-base --is-ancestor HEAD refs/remotes/origin/main || fail "Release commit must belong to origin/main"; \
		test -z "$$(git status --porcelain)" || fail "Working tree must be clean"; \
		test "$$tags" = "v$$(python3 -c 'import json; print(json.load(open("extension/manifest.json"))["version"])')" || fail "Manifest version differs from Git tag"; \
		test "$(RELEASE_VERSION)" = "$${tags#v}" || fail "Resolved release version differs from Git tag"

# Use a fresh manifest for each build, so stale architecture entries cannot survive.
define build_architectures
	$(LOCAL) $(CONTAINER) manifest rm "$(1)" 2>/dev/null || true
	$(LOCAL) $(CONTAINER) manifest create "$(1)"
	@set -eu; for arch in amd64 arm64; do \
		$(LOCAL) $(CONTAINER) build --platform "linux/$$arch" --tag "$(1)-$$arch" .; \
		$(LOCAL) $(CONTAINER) manifest add "$(1)" "containers-storage:$(1)-$$arch"; \
	done
	$(LOCAL) $(CONTAINER) manifest inspect "$(1)" | jq -e '[.manifests[].platform | .os + "/" + .architecture] | sort == ["linux/amd64","linux/arm64"]'
endef

testbuild-multiarch: check-runtime ## Build a local development manifest without a release tag
	$(call build_architectures,$(DEV_MANIFEST))

# Mount build-time inputs separately; retain the packaged server in /app.
define test_image
	$(LOCAL) $(CONTAINER) run --rm --pull=never $(2) --user root \
		-v "$(CURDIR)/tests:/app/tests:ro" \
		-v "$(CURDIR)/scripts:/app/scripts:ro" \
		-v "$(CURDIR)/server:/app/server:ro" \
		-v "$(CURDIR)/extension:/app/extension:ro" \
		-e PYTHONDONTWRITEBYTECODE=1 "$(1)" python -m unittest discover -s tests -v
endef

test-multiarch: check-runtime ## Run unit and smoke tests for both development architectures
	$(call test_image,$(DEV_MANIFEST)-amd64,--platform linux/amd64)
	$(LOCAL) env CONTAINER=$(CONTAINER) IMAGE="$(DEV_MANIFEST)-amd64" sh ./scripts/smoke.sh
	$(call test_image,$(DEV_MANIFEST)-arm64,--platform linux/arm64)
	$(LOCAL) env CONTAINER=$(CONTAINER) IMAGE="$(DEV_MANIFEST)-arm64" sh ./scripts/smoke.sh

push-test-multiarch: check-runtime ## Push the development manifest (explicit opt-in)
	@test "$(CONFIRM_TEST_PUSH)" = yes || { echo 'Set CONFIRM_TEST_PUSH=yes to publish a non-release test image' >&2; exit 1; }
	$(LOCAL) $(CONTAINER) manifest inspect "$(DEV_MANIFEST)" | jq -e '[.manifests[].platform | .os + "/" + .architecture] | sort == ["linux/amd64","linux/arm64"]'
	$(MAKE) test-multiarch
	$(LOCAL) $(CONTAINER) manifest push --all "$(DEV_MANIFEST)" "docker://$(DEV_MANIFEST)"

build-multiarch: check-runtime check-release-version ## Build the tagged AMD64/ARM64 release locally
	$(call build_architectures,$(RELEASE_IMAGE))

inspect-multiarch: check-runtime check-release-version ## Inspect the local release manifest
	$(LOCAL) $(CONTAINER) manifest exists "$(RELEASE_IMAGE)"
	$(LOCAL) $(CONTAINER) manifest inspect "$(RELEASE_IMAGE)"

# Registry must enforce immutable version tags; latest remains mutable.
push-multiarch: inspect-multiarch ## Publish the tagged release (requires registry login)
	$(LOCAL) $(CONTAINER) manifest push --all "$(RELEASE_IMAGE)" "docker://$(RELEASE_IMAGE)"

promote-latest: check-release-version ## Promote the published release without rebuilding (requires skopeo)
	skopeo copy --all --preserve-digests "docker://$(RELEASE_IMAGE)" "docker://$(REGISTRY_IMAGE):latest"

run: check-runtime token ## Start the container (restarts automatically after reboots)
	-@$(CONTAINER) rm -f $(NAME) >/dev/null 2>&1
	@$(CONTAINER) run -d --name $(NAME) \
		--restart unless-stopped \
		-p $(BIND):$(PORT):8787 \
		-v $(VOLUME):/data \
		-e TABFEED_TOKEN=$$(cat .token) \
		$(IMAGE):$(VERSION)
	@$(MAKE) --no-print-directory url

server: build run ## Build and start the server (add TARGET=... to deploy it on another machine)

stop: check-runtime ## Stop and remove the container (feed state is kept in the volume)
	-$(CONTAINER) rm -f $(NAME)

restart: stop run ## Stop, then start again

logs: check-runtime ## Follow container logs
	$(CONTAINER) logs -f $(NAME)

status: check-runtime ## Show container state and health
	@$(CONTAINER) ps -a --filter name=^$(NAME)$$ --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'

url: token ## Print the server URL, token and feed URLs
	@echo "Server URL        : $(SERVER_URL)"
	@echo "Token             : $$(cat .token)"
	@echo "Reading queue     : $(SERVER_URL)/queue?token=$$(cat .token)"
	@echo "Feed (all tabs)   : $(SERVER_URL)/feed.xml?token=$$(cat .token)"
	@echo "OPML (per group)  : $(SERVER_URL)/opml.xml?token=$$(cat .token)"

test: test-container ## Run the unit tests in the container

test-container: check-runtime ## Run the unit tests inside the image (always on this machine)
	$(LOCAL) $(CONTAINER) build -t $(IMAGE):$(VERSION) .
	$(call test_image,$(IMAGE):$(VERSION),)

smoke: check-runtime ## End-to-end check with a throwaway container on this machine
	$(LOCAL) $(CONTAINER) build -t $(IMAGE):$(VERSION) .
	$(LOCAL) env CONTAINER=$(CONTAINER) IMAGE=$(IMAGE):$(VERSION) sh ./scripts/smoke.sh

client: token ## Build the extension with SERVER_URL and the token baked in -> dist/tab-feed.xpi
	rm -rf build dist/tab-feed.xpi
	mkdir -p build dist
	cp -r extension $(EXT_BUILD)
	python3 scripts/build-local-ui.py $(EXT_BUILD)
	printf 'const TABFEED_DEFAULTS = %s;\n' '{"serverUrl": "$(SERVER_URL)", "token": "'$$(cat .token)'"}' > $(EXT_BUILD)/config.js
	cd $(EXT_BUILD) && zip -qr ../../dist/tab-feed.xpi .
	@echo "Built dist/tab-feed.xpi for $(SERVER_URL)"

client-lint: check-runtime ## Validate the credential-free source extension in a tool container
	$(NODE_RUN) -v "$(CURDIR)/extension:/workspace:ro" -w /workspace $(NODE_IMAGE) npx --yes web-ext@$(WEB_EXT_VERSION) lint --source-dir /workspace

client-test: check-runtime ## Run extension logic tests in a tool container
	$(NODE_RUN) -v "$(CURDIR)/extension:/workspace/extension:ro" -v "$(CURDIR)/tests:/workspace/tests:ro" -w /workspace $(NODE_IMAGE) sh -c 'node --test tests/*.cjs'

client-run: client ## Start a throwaway browser profile (optional host npx required) with the extension loaded (BROWSER=/path/to/waterfox)
	@test -n "$(BROWSER)" || { echo "Could not find Waterfox: run make client-run BROWSER=/path/to/waterfox"; exit 1; }
	npx --yes web-ext run --source-dir $(EXT_BUILD) --firefox=$(BROWSER)

AMO_CHANNEL ?= unlisted
SIGNED_DIR ?= dist/signed
AMO_METADATA ?= $(CURDIR)/amo-metadata.json
ifeq ($(AMO_CHANNEL),listed)
AMO_METADATA_MOUNT = -v "$(abspath $(AMO_METADATA)):/amo-metadata.json:ro"
AMO_APPROVAL_TIMEOUT ?= 0
AMO_METADATA_ARGS = --amo-metadata /amo-metadata.json --approval-timeout $(AMO_APPROVAL_TIMEOUT)
endif
export AMO_JWT_ISSUER AMO_JWT_SECRET

client-sign: check-runtime ## Sign via addons.mozilla.org (AMO_CHANNEL=unlisted or listed). Signs a copy WITHOUT your token; needs AMO_JWT_ISSUER and AMO_JWT_SECRET
	@test -n "$$AMO_JWT_ISSUER" -a -n "$$AMO_JWT_SECRET" || { echo "Set AMO_JWT_ISSUER and AMO_JWT_SECRET (addons.mozilla.org > Developer Hub > Manage API Keys)"; exit 1; }
	rm -rf build/extension-public && mkdir -p build "$(SIGNED_DIR)"
	@if [ -n "$(VERIFIED_SIGN_SOURCE)" ]; then \
		test -f "$(VERIFIED_SIGN_SOURCE)/manifest.json" && \
		cp -r "$(VERIFIED_SIGN_SOURCE)" build/extension-public; \
	else \
		cp -r extension build/extension-public && \
		python3 scripts/build-local-ui.py build/extension-public; \
	fi
	@test -w "$(SIGNED_DIR)" -a -x "$(SIGNED_DIR)" || { echo "Signing output is not writable by the current user: $(abspath $(SIGNED_DIR))"; exit 1; }
	$(NODE_RUN) -v "$(abspath $(SIGNED_DIR)):/artifacts:rw" $(NODE_IMAGE) sh -c 'set -e; f=$$(mktemp /artifacts/.write-test.XXXXXX); rm -f "$$f"'
	@WEB_EXT_API_KEY="$$AMO_JWT_ISSUER" WEB_EXT_API_SECRET="$$AMO_JWT_SECRET" \
		$(NODE_RUN) -e WEB_EXT_API_KEY -e WEB_EXT_API_SECRET $(AMO_METADATA_MOUNT) \
		-v "$(CURDIR)/build/extension-public:/source:rw" -v "$(abspath $(SIGNED_DIR)):/artifacts:rw" \
		-w /tmp $(NODE_IMAGE) npx --yes web-ext@$(WEB_EXT_VERSION) sign $(AMO_METADATA_ARGS) --channel $(AMO_CHANNEL) --source-dir /source --artifacts-dir /artifacts
	@if [ "$(AMO_CHANNEL)" = listed ]; then \
		echo "Public submission completed. Check AMO Developer Hub for review status."; \
	else echo "Signing completed. Check $(SIGNED_DIR) for returned artifacts."; fi

client-install: ## Open the newest signed .xpi (or the unsigned one) in the browser (BROWSER=/path/to/waterfox)
	@test -f "$(XPI)" || { echo "Nothing to install yet: run 'make client' or 'make client-sign'"; exit 1; }
	@if [ -z "$(BROWSER)" ]; then \
		echo "Could not find Waterfox. Either run: make client-install BROWSER=/path/to/waterfox"; \
		echo "or in Waterfox open about:addons > gear menu > Install Add-on From File and pick:"; \
		echo "  $(abspath $(XPI))"; exit 1; fi
	@if echo "$(BROWSER)" | grep -q '^flatpak'; then \
		mkdir -p "$$HOME/Downloads" && cp "$(XPI)" "$$HOME/Downloads/" && \
		echo "Flatpak Waterfox cannot see $(CURDIR); copied the file to ~/Downloads" && \
		$(BROWSER) "$$HOME/Downloads/$(notdir $(XPI))"; \
	else $(BROWSER) $(abspath $(XPI)); fi


client-update: ## Validate, sign and open the new extension for local installation
	$(MAKE) client-lint
	+@set -eu; mkdir -p dist/signed; \
		out=$$(mktemp -d dist/signed/local-update.XXXXXX); \
		$(MAKE) client-sign AMO_CHANNEL=unlisted SIGNED_DIR="$$out"; \
		set -- "$$out"/*.xpi; \
		if [ "$$#" -ne 1 ] || [ ! -f "$$1" ]; then \
			echo "Expected exactly one newly signed XPI in $$out; installation aborted" >&2; exit 1; \
		fi; \
		$(MAKE) client-install XPI="$$1"

client-publish: ## Validate and submit the extension for public Mozilla listing
	$(MAKE) client-lint
	$(MAKE) client-sign AMO_CHANNEL=listed

clean: ## Remove build output and caches
	rm -rf build dist tests/__pycache__ server/__pycache__

purge: stop ## DESTRUCTIVE: delete the saved feed state volume and token
	-$(CONTAINER) volume rm $(VOLUME)
	rm -f .token

include reviewer.mk

.PHONY: client-local
client-local: ## Build credential-free standalone extension
	mkdir -p dist
	rm -f dist/tab-feed-local.xpi
	rm -rf build/extension-local
	mkdir -p build
	cp -r extension build/extension-local
	python3 scripts/build-local-ui.py build/extension-local
	cd build/extension-local && zip -qr ../../dist/tab-feed-local.xpi .
