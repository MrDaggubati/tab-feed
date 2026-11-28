# Tab Feed. Run `make help` for the list.
#
#   make server                    build + run the server on this machine
#   make server TARGET=ionas       ...or on another machine over SSH (ssh config alias,
#                                  user@host[:port], or ssh://user@host)
#   make client                    build the browser extension, URL + token already inside
#
# Put TARGET=ionas in local.mk (git-ignored) to make it the default.

IMAGE      ?= tabfeed
VERSION    ?= latest
NAME       ?= tabfeed
PORT       ?= 8787
VOLUME     ?= tabfeed-data
# docker if present, otherwise podman
CONTAINER  ?= $(shell command -v docker 2>/dev/null || command -v podman 2>/dev/null)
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

LOCAL      := env -u DOCKER_HOST
EXT_BUILD  := build/extension
XPI        ?= $(or $(lastword $(sort $(wildcard dist/signed/*.xpi))),dist/tab-feed.xpi)

.DEFAULT_GOAL := help
.PHONY: help check-runtime token build run server stop restart logs status url test test-container smoke \
        client client-lint client-run client-sign client-install clean purge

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
	$(LOCAL) $(CONTAINER) run --rm --user root -v $(CURDIR)/tests:/app/tests:ro $(IMAGE):$(VERSION) \
		python -m unittest discover -s tests -v

smoke: check-runtime ## End-to-end check with a throwaway container on this machine
	$(LOCAL) $(CONTAINER) build -t $(IMAGE):$(VERSION) .
	$(LOCAL) env CONTAINER=$(CONTAINER) IMAGE=$(IMAGE):$(VERSION) sh ./scripts/smoke.sh

client: token ## Build the extension with SERVER_URL and the token baked in -> dist/tab-feed.xpi
	rm -rf build dist/tab-feed.xpi
	mkdir -p build dist
	cp -r extension $(EXT_BUILD)
	printf 'const TABFEED_DEFAULTS = %s;\n' '{"serverUrl": "$(SERVER_URL)", "token": "'$$(cat .token)'"}' > $(EXT_BUILD)/config.js
	cd $(EXT_BUILD) && zip -qr ../../dist/tab-feed.xpi .
	@echo "Built dist/tab-feed.xpi for $(SERVER_URL)"

client-lint: client ## Validate the extension with web-ext (needs node/npx)
	npx --yes web-ext lint --source-dir $(EXT_BUILD)

client-run: client ## Start a throwaway browser profile with the extension loaded (BROWSER=/path/to/waterfox)
	@test -n "$(BROWSER)" || { echo "Could not find Waterfox: run make client-run BROWSER=/path/to/waterfox"; exit 1; }
	npx --yes web-ext run --source-dir $(EXT_BUILD) --firefox=$(BROWSER)

AMO_CHANNEL ?= unlisted
export AMO_JWT_ISSUER AMO_JWT_SECRET

client-sign: ## Sign via addons.mozilla.org (free, unlisted). Signs a copy WITHOUT your token; needs AMO_JWT_ISSUER and AMO_JWT_SECRET
	@test -n "$$AMO_JWT_ISSUER" -a -n "$$AMO_JWT_SECRET" || { echo "Set AMO_JWT_ISSUER and AMO_JWT_SECRET (addons.mozilla.org > Developer Hub > Manage API Keys)"; exit 1; }
	rm -rf build/extension-public && mkdir -p build dist
	cp -r extension build/extension-public
	@npx --yes web-ext sign --channel $(AMO_CHANNEL) --source-dir build/extension-public --artifacts-dir dist/signed \
		--api-key "$$AMO_JWT_ISSUER" --api-secret "$$AMO_JWT_SECRET"
	@echo "Signed. Install dist/signed/*.xpi, then enter the server URL and token in the extension popup (make url prints them)."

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

clean: ## Remove build output and caches
	rm -rf build dist tests/__pycache__ server/__pycache__

purge: stop ## Also delete the saved feed state volume and the token
	-$(CONTAINER) volume rm $(VOLUME)
	rm -f .token
