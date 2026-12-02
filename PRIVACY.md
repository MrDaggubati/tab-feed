# Privacy

Standalone mode reads tab URLs and titles through the browser Tabs API and retains queue data in extension-local storage. It does not collect page bodies, forms, cookies or credentials from websites and does not send queue data to an external service. Opening a saved link initiates ordinary browser navigation. Private tabs are excluded. URLs and titles themselves may contain confidential information; common token-bearing URL parameters and embedded credentials are rejected in standalone mode, but this is not comprehensive secret detection. Local storage is not encrypted by Tab Feed.

Optional server mode sends tab metadata to the user-configured endpoint, which may be local or remote. Optional page enrichment in either mode requires separate consent and may read page metadata and retrieve favicons. No developer-operated collection service or analytics is configured. Server storage is plaintext JSON; protect tokens and use HTTPS for remote access. The browser permissions for optional functionality remain in the extension manifest.

Mozilla approval of a published version is not a security certification or approval of subsequent changes.

Optional enrichment is available in both modes with separate page-access consent. Preview image caching is separately opt-in and may contact the original publisher (same-origin only, without credentials or referrer). Cached images are embedded raster data; rendering the queue does not request remote images.
