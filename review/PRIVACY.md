# Tab Feed — Privacy disclosure draft

Tab Feed captures non-private HTTP(S) browser tab titles, URLs and group information and transmits them to the server configured by the user. This is necessary for synchronization and the persistent reading queue. URLs can contain sensitive information. Users should configure a trusted server and use HTTPS for non-loopback deployments.

Optional metadata enrichment collects page descriptions, canonical URLs, authors, publishers, content types, dates, topics, headings, language and bounded favicon data where available. It requires additional website access and can be disabled. The extension does not intentionally collect full page bodies or cookie values. Browser cookie-store identifiers are used for container-aware tab operations, not cookie content extraction.

The server stores captured links, metadata and reading state in local JSON storage. Closing a tab does not delete its retained link. Burning a link removes it from the unread queue but retains read state to prevent it from reappearing. Disabling enrichment does not necessarily remove previously captured metadata. Users control the server and its stored data; removing server data is the way to clear persisted records. Uninstalling the extension does not delete server-side records.

The configured server URL, access token and extension preferences are stored locally by the browser extension. The token is used to authenticate requests to the configured server. Tab Feed has no separate developer-operated analytics or metadata service in the supplied implementation.

This draft is intended for review against the exact submitted source and deployment model before publication in the AMO privacy policy field.
