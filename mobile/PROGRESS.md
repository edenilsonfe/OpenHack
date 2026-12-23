# Mobile reconstruction · implementation and validation

The existing SDK, uploads, inventories, Ghidra records and Java Function Lab remain independently usable. Recovery reads package data in isolated workers. A working test APK, a reference match and an original application running on a device have different meanings.

| Workstream | Status | Acceptance evidence |
| --- | --- | --- |
| 1 · Application model, readers and storage | Core exercised | Typed fragments, provenance checks, cancellation, local dashboard API, paginated results, compressed retention, old inventory and source opt-in tests |
| 2 · Managed and Android code | Readers exercised | Verified managed store, PE metadata and ILSpy output on a local XAPK, JADX on compiled Kotlin and build-ID matching on Flutter release. Source and class budgets apply. |
| 3 · Screen and resource recovery | Exercised on three input technologies | The dashboard expanded 4 Android controls in the Kotlin sample, 7 Flutter controls from debug Kernel and 133 distinct controls on six selected .NET views. The AOT control hierarchy remained unknown. |
| 4 · Relationships and behavior | Partial by design | Typed edges and references, reviewed buttons and routes. The two samples match independent cases at 0, 42 and 100. The real-world exercise uses user-edited links and a separate simulated data source. |
| 5 · Independent application | Android exports exercised | Both trusted runtimes compiled. Three dashboard ZIPs rebuilt with Gradle offline. The three downloaded apps used independent identities and requested no permissions. Portable targets have separate limits. |
| 6 · Validation | Local emulator exercised | Dashboard-initiated builds passed on a disposable API 28 AVD. Tested opening, direct navigation, a six-view path, back, synthetic failure, conversion, report, history and restart. Benchmark checks pending. |

## Validation checklist

- [x] Import the actual packages through the dashboard, inspect screens, generate and export a plan, then release package memory.
- [x] Check the exported project against the plan, run its local cases and rebuild the ZIP independently.
- [x] Check the downloaded APK against the trusted runtime, app identity, permissions and selected model before device tests.
- [x] Exercise timing-sensitive UI transitions on a clean emulator and record screenshots and outcomes outside the repository.
- [x] Test local emulator pairing, consent, expiry, cancellation and plan isolation with a fake SDK client.
- [x] Run the same flow through the live dashboard connection. The six-view case passed 27 checks. Both single-screen examples passed launch, independently expected output and process survival.
- [x] Compare real emulator layouts and screen captures in the dashboard. Self-comparison produced 23 of 23 matched nodes and zero changed sample points. The two synthetic apps shared 20 matched nodes, with differences in 420 of 18,432 sampled points.
- [ ] Verify a common synthetic benchmark and the full release checks.

Never count method declarations as recovered workflows. An absent edge is unknown unless the reader covers its complete source. Keep private binaries, device captures and local build reports outside the repository.
