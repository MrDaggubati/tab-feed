# Reading queue controls

Browser indicators describe matching tabs in the current browser container, not whether a saved link is retained.

| Indicator | Meaning |
| --- | --- |
| ● | Matching browser tab is open. |
| ○ | No matching tab is open. The saved link remains. |
| 📌 | At least one matching tab is pinned. Pinned tabs remain open. |
| × | Close matching unpinned tabs; disabled if none is open. |
| ⊟ | Ungroup matching browser tabs; retains saved links. |
| ↪ | Move a saved link to another queue group. Dragging also works. |
| 🔥 | Remove a link from the queue and RSS. |

Browser state, Close and Ungroup require extension 1.3 or later and site access. A pinned indicator can coexist with an eligible unpinned tab; Close remains available in that case. Ungroup also depends on browser support. With extension 1.2 or later and site access, individual Burn closes matching unpinned tabs in the same browser container after server confirmation. Bulk Burn is disabled during filtering. Group actions operate on visible links. Browser zoom changes layout, not browser state or action eligibility.

## Reading space and recurring links

The page-level lifecycle heading remains centered. Group controls wrap below titles. Compact mode shows titles and domains; hover for the complete title and URL. Detailed, maximized and single-group views show full titles, URLs and available metadata. A single visible group spans the workspace. Metadata is optional and is not inferred by AI.

Three or more distinct URLs in the same queue group with matching numeric or UUID path structure are displayed as an expandable collection. Host, scheme, stable path segments, query and fragment remain distinct. Search expands matching collections. Collections are presentation only: every link is retained, independently searchable and exported to RSS. No automatic exclusion or deletion occurs.

## Protected groups

Use Protect on a group to prevent Burn group and Burn all from removing its links. Protection is enforced by the server, including one-link bulk requests, and persists in a companion JSON file in the existing state directory. Back up both state files. Unprotect explicitly to permit bulk removal. Individual Burn, Close, Ungroup and Move remain available. Protection is separate from browser pinning and follows the exact effective queue group name, not links moved to another group.

Bulk Burn on extension 1.9 or later can close acknowledged matching unpinned browser tabs. With older extensions, bulk Burn on the updated server removes unprotected links but does not close browser tabs; individual Burn remains compatible. Bulk operations stay disabled during filtering. A collapsed recurring collection does not exclude its links from a group-wide operation.

## Browser connection

Click a link to focus an exact URL match in the same browser container, preferring pinned and then recently active tabs; create a tab only if no match exists. Different containers and private tabs remain isolated. The connection indicator shows whether the extension is connected. If disconnected, grant site access using Save and sync now and refresh the page. Modified clicks retain browser navigation. Redirected or otherwise different URLs are not treated as exact matches. Extension 1.9 or later is required for the updated connection indicator and bulk Burn protocol.
