# Privacy

Standalone mode reads tab URLs and titles through the browser Tabs API and retains queue data in extension-local storage. It does not collect page bodies, forms, cookies or credentials from websites and does not send queue data to an external service. Opening a saved link initiates ordinary browser navigation. Private tabs are excluded. URLs and titles themselves may contain confidential information; common token-bearing URL parameters and embedded credentials are rejected in standalone mode, but this is not comprehensive secret detection. Local storage is not encrypted by Tab Feed.

Optional server mode sends tab metadata to the user-configured endpoint, which may be local or remote. Website content extraction and publisher image fetching are disabled. The optional server-origin permission supports queue navigation and tab controls only. No developer-operated collection service or analytics is configured. Server storage is plaintext JSON; protect tokens and use HTTPS for remote access. The browser permissions for optional functionality remain in the extension manifest.

Mozilla approval of a published version is not a security certification or approval of subsequent changes.

Previously collected structured metadata on a self-hosted server is not automatically deleted by an extension upgrade. Review existing server state if necessary.

The `cookies` browser permission is required for container-aware tab navigation (`tabs.create` with `cookieStoreId`). Tab Feed does not call the cookies API. Optional HTTP(S) host permissions are requested for the configured server hostname only; browser match patterns cannot restrict ports, so queue navigation also checks the exact server origin at runtime.
