.PHONY: amo-review-package amo-review-server amo-review-stop
amo-review-package: ## Export committed source for Mozilla review (no Git history)
	@bash scripts/amo-review-package.sh
amo-review-server: ## Start isolated reviewer server on localhost:18787
	$(MAKE) -f Makefile server TARGET=local HOST=127.0.0.1 BIND=127.0.0.1 PORT=18787 NAME=tabfeed-review IMAGE=tabfeed-review VOLUME=tabfeed-review-data
amo-review-stop: ## Stop reviewer server without removing data
	$(MAKE) -f Makefile stop TARGET=local NAME=tabfeed-review
