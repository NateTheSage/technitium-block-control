# Changelog

All notable changes to this project will be documented in this file.

The format is based on **Keep a Changelog**, and this project follows **Semantic Versioning** where possible.

## [Unreleased]
### Added
- Experimental support for Firefox 140 and newer, built from the same code with `npm run build:firefox`.
- In Firefox, **Test connection** detects when Firefox's own encrypted DNS bypasses your servers.

## [0.5.0] - 2027-01-02
### Added
- Support for several Technitium servers in the same network. Their query logs are combined, and every change applies to all of them. If a server is unreachable, the others keep working and the popup names it.
- Support for Technitium clusters. One server in the settings is enough: the others are found automatically. Independent servers and clusters can be combined.
- **Test connection** in the settings checks the API token, its permissions, and whether the browser uses these servers for DNS.
- The popup shows when blocking or an allow entry differs between servers.
- Failed actions, such as switching blocking off, are now reported in the popup.

### Fixed
- Replacing the query logging app, or switching to another server, no longer breaks the blocked list.

### Changed
- Temporary allows are tracked per server. Removing a server ends its temporary allows first.
- Unreachable servers are detected after 3 seconds.
- Settings are stored in a new format. Existing settings are carried over, and the old connection settings are kept in case you return to 0.4.0. Let temporary allows run out before you do.

## [0.4.0] - 2026-12-27
### Added
- Automated browser tests against a mock Technitium server, run in GitHub Actions.
- The popup shows when a temporary allow ends, and offers **Allow** to make it permanent.
- The popup shows temporary allows that have expired but could not be removed yet.

- Entries in the blocked lists are labelled **upstream** (blocked by an upstream DNS server) or **not found** (the domain doesn't exist, or an upstream server hides it). They no longer offer **Allow**, which has no effect on them.

### Fixed
- The popup now uses the log window from the settings instead of always 120 seconds.
- Blocked domains are no longer missing from the list when the device makes many other DNS queries.
- Devices that reach the DNS server over both IPv4 and IPv6 now see the entries of all detected addresses.
- A changed client IP address is detected after 5 minutes instead of 24 hours.
- Error messages from the background service now appear in the selected language instead of always in German.
- The options page no longer claims that blocking is controlled per client. Switching blocking off and allowing domains affect every device that uses the DNS server.
- Removing an expired temporary allow is now retried until it succeeds. Previously, one failed attempt could leave the domain allowed permanently.
- Making a temporary allow permanent, or removing it, now cancels its timer.
- **Temp Allow** no longer removes an allow entry that already existed.
- Temporarily allowing several domains at the same time no longer loses some of the timers.
- A domain is no longer shown as allowed when only one of its subdomains is.
- Pauses started or changed outside the extension (e.g. in the web console) are shown correctly and no longer cut short.

### Changed
- The Technitium server alone ends a blocking pause; the extension no longer sets its own timer for it.
- **Temp Allow** now requires the **Allowed: View** permission.
- Client IP detection looks up a name under `home.arpa`, instead of `example.com`. Technitium 15.3 and newer answer it themselves by default, so the lookup no longer leaves your network.
- The API token is sent in the `Authorization` header instead of the URL, where it could end up in logs. Technitium versions before 15 only accept it in the URL, so the extension falls back to that for them.
- API requests time out after 25 seconds.

## [0.3.2] - 2026-03-03
### Changed
- The "Show Allow Status" feature is now permanently enabled to improve user experience. The corresponding option has been removed from the settings page.
- All source code comments have been translated to German to improve maintainability.

## [0.3.1] - 2026-03-02
### Fixed
- Blocked main domains (including NxDomain cases) now reliably appear in the popup, even when the browser shows an internal error page instead of the original site.

### Changed
- Improved blocked-entry detection in the background service worker:
  - A log entry is considered blocked if its `responseType` indicates a blocked response (e.g. `Blocked`, `CacheBlocked`, `UpstreamBlocked`) or if the DNS `RCODE` corresponds to `NxDomain`.
- The global blocked list (`blockedList` action) once again filters by the current client IP address (based on the “Magic IP” trick), so only queries from the active client are shown in multi-client setups.
- The domain-specific fallback query (`blockedForDomain` action) intentionally does **not** filter by client IP to robustly catch blocked/NxDomain entries for the active tab’s domain, even in environments where the logged client IP does not exactly match the detected one.
- The popup now falls back to the tab URL’s hostname when a performance snapshot cannot be created (e.g. on error pages), ensuring correct domain matching for blocked main domains.

## [0.3.0] - 2026-02-01
### Added
- Theme toggle button in the popup (top-right) to quickly switch themes.
- New **Grey** theme in addition to Light/Dark/Auto.
- Resource-type badges next to blocked domains (derived from `performance.getEntriesByType("resource")` / `initiatorType`), e.g. IMG/JS/CSS/FONT/XHR/FRAME/MEDIA.
- Toolbar-style compact top controls (status + enable/disable + temporary disable) to reduce vertical space.

### Changed
- Theme toggle icon now shows the **next** theme in the cycle:
  - Light → shows 🌙 (Grey next)
  - Grey → shows ✦ (Dark next)
  - Dark → shows ☀ (Light next)
- Improved visibility of the theme toggle in Light mode (better contrast).
- Popup header now includes the extension icon next to “Technitium Adblock Control”.
- Minutes input field is compact (3-digit width) for a cleaner toolbar layout.
- Removed the extra hint text “Temporarily disable (1–1440 minutes)” to slim down the UI.

## [0.2.1] - 2026-02-01
### Added
- Multilingual UI (German/English) with automatic system language detection and manual override in Options.
- Popup: live view of blocked domains in the context of the currently open page (resource hostnames ↔ DNS query logs).
- Global blocking toggle + temporary disable with timer.
- Allow / Temp Allow actions for domains (including remove allow when applicable).
- Automatic client IP detection via DNS-log trick to filter relevant query log entries.
