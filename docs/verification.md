# Madres Order Pad verification

A dated log of automated check results and owner-reported hardware evidence, **newest first**. Each entry describes the code as it was on that date; later entries supersede earlier ones. For current behavior, read [README](../README.md). Automated checks use mocks and in-memory doubles; they never prove physical output, cutting or USB behavior.

Fiona's Order Pad's own log, from before the fork, stays in that repository. Its hardware results are about the same station and printer, not about Madres tickets.

## Customer copy prints first (uncommitted) — 2026-12-08

The customer slip is now the first page of the job and the prep ticket the second (`receiptPages`). `PageCutType=PartialCutPage` still cuts between them. `npm run check`: 0 errors and 0 warnings; `npm run lint`, `npm run build` and `npm run build:printer`: passed; `npx playwright test`: 190 passed; `npm test`: 338 passed, with the same 85 Windows-only failures. The Postgres suites weren't rerun, because nothing they cover changed. Still not verified on paper: checklist item 8 in [linux-printing.md](linux-printing.md), now including that the slip comes away with a light pull.

## Order input, toppings and customer copy (uncommitted) — 2026-12-07

Working-tree changes on Windows, not yet committed or released:

- **Taps:** each protein tap adds one taco, and lines have −/+ steppers.
- **Toppings:** per-taco toppings left off (`without`) print in bold English (`NO ONION`, `PLAIN`) or as a small `CON TODO`, and reset after each tap.
- **Customer name:** the field moved to the end of the form and capitalizes its first letter.
- **Customer copy:** an optional slip, saved as `customerCopy` with the attempt, prints as a second page of the same job with `PageCutType=PartialCutPage`.
- **Text cap:** the ticket's text limit rose to 300 lines.

Automated results:

- `npm run check`: 0 errors and 0 warnings.
- `npm run lint`: passed.
- `npm run build` and `npm run build:printer`: passed.
- `npx playwright test`: 190 passed.
- `npm test`: 338 passed, and 85 failed in `admin-http.test.ts` and `ops/updater.test.ts`. Those two suites need Unix sockets, which Windows lacks, and fail the same way without these changes.
- `npm run test:postgres`: 44 passed against a throwaway `postgres:18` (18.4) container. That includes the new test that a dispatch claim is refused unless its `customerCopy` matches the committed attempt.
- `npm run test:postgres:volume`: passed.

Not verified: any of this on paper. The topping notes and the customer copy need items 7 and 8 of the acceptance checklist in [linux-printing.md](linux-printing.md). For the customer copy, the open questions are whether the variable page length trims the blank space under the slip and whether the cuts are right.

## Owner report: printed on paper — 2026-12-07

The owner reported that printing on paper was verified and successful on the station's Star TSP143IIIU with `v0.1.0-local.4` in CUPS mode, and that the app overall was a success. The report gave no detail on individual items of the acceptance checklist in [linux-printing.md](linux-printing.md), on reprints or access-code slips, or on printing back to back with Fiona's Order Pad, so those are not recorded here.

## The reset starts the taco tally over too — 2026-12-06

`reset-numbers` now also starts the **Today** tally at 0: the tally counts only `submitted` events after the reset mark it already records, so no migration was needed. `npm run test:postgres`: 43 passed (one new test: the tally drops to 0 at a reset and counts the next order). `npm run check` 0 errors and 0 warnings; `npm test`: all 411 passed in a Linux container, which built `v0.1.0-local.4`. Installed on the station through `madres-order-pad-ops apply` (backup first, no migration). The owner's earlier `reset-numbers` had already set the mark, so the station's three earlier orders stopped counting toward the tally and none count after it; both services were active afterwards.

## On-demand order-number reset — 2026-12-06

`npm run access -- reset-numbers` (`sudo madres-order-pad-access reset-numbers` on a station) starts numbering over at #0001, refused while any order is open; migration `20261206000000_order_number_reset` adds `station.numbers_after_event`. On Windows: `npm run check` 0 errors and 0 warnings, `npm run lint` passed, `npm run test:postgres` 42 passed (three new reset tests: refused while open, numbers start over and tickets stay, registrations after a reset still count). `npm test` passed in full in a Linux `node:24-bookworm` container, which also built `v0.1.0-local.3` from the uncommitted tree with LF line endings. The command was run against the local development database, where nothing had been numbered, and refused as expected.

On the station, `madres-order-pad-ops apply v0.1.0-local.3 --now` waited out the quiet period, backed up the database, applied the migration and switched from `v0.1.0-local.2`; `madres-order-pad.service` and Fiona's `order-pad.service` were both active afterwards. The station had no orders yet, so the command has not been run there. The station is back in `ORDER_PAD_PRINT_MODE=cups` (since before this upgrade), which the owner kept; no print on paper has been reported.

## Hand-installed on the station beside Fiona's Order Pad — 2026-12-06

`v0.1.0-local.2`, built in a Linux container from the uncommitted working tree (its `release.json` names the baseline commit), was copied to the station and staged where `install-station.sh` expects a verified release, then installed with `--verify sha256`. No GitHub repository or release exists yet, so the update timer is off. The first build, `v0.1.0-local.1`, was packaged from a Windows checkout with `core.autocrlf=true` and carried CRLF line endings into the installer, `updater.conf.example` and the migrations; it was removed before installing.

On the station: PostgreSQL 18 in Compose project `madres-order-pad` on 127.0.0.1:5433 (all seven migrations applied, the menu seeded with four proteins and two sides, a pre-install backup in `/var/backups/madres-order-pad/`), `madres-order-pad.service` active on 127.0.0.1:4176 in CUPS mode with queue `Star_TSP143`, and the tailnet admin page served on `:8443`. Fiona's `order-pad.service` stayed active on 4174 with its database on 5432 and its admin page on `:443`. Locally, `/` redirects to sign-in and `/api/menu` answers 401 without a session; `/api/auth/config` answers 403 to requests without Cloudflare's headers, as Fiona's does in `cloudflare` proxy mode.

Later the same day the owner added the Cloudflare hostname and Turnstile keys, minted a code without a slip and signed in at `https://orders.madrestacoshop.com` (one earlier attempt was a mistyped code). With the printer unavailable, the station was switched to `ORDER_PAD_PRINT_MODE=pdf`: tickets are saved to `/var/lib/madres-order-pad-receipts` (a `StateDirectory` drop-in, because the unit is sandboxed) with DejaVu Sans Mono, and orders still take numbers, reach the queue and count in the tally. Not yet done: the tailnet grant for `tcp:8443`, and any print on paper. CUPS reported `Star_TSP143` as unplugged or turned off.

## Fork from Fiona's Order Pad — 2026-12-06

The taco domain (plates of taco lines with per-plate sides, order-number names, the station taco tally), the Madres look and the side-by-side station identity (`madres-order-pad` units and paths, port 4176, Postgres on 5433, `__Host-madres-*` cookies, Serve on `:8443`) replaced Fiona's ice cream order pad. Checks run on the Windows development machine with Node 24 unless noted:

- `npm run check`: 0 errors and 0 warnings. `npm run lint` passed.
- `npm test`: 326 of 411 passed on Windows. The other 85 are the tailnet admin listener tests (Unix sockets) and 9 updater tests (symlinks), which cannot run on Windows. All 411 passed in a Linux `node:24-bookworm` container.
- `npm run test:postgres`: 39 tests passed against a disposable `madres_order_pad_test` database on PostgreSQL 18 (Docker, port 5433), including the tally's day boundary and that reprints, Done and Undo never count. `npm run test:postgres:volume` passed.
- `npm run build`, `npm run build:printer`, and `npm run test:e2e`: 183 Chromium tests passed, including the builder at 390×844, 820×1180 and 1280×800.
- A walkthrough of the real `createApp` with in-memory repositories, the test authentication double and stubbed CUPS, at the same three sizes: a one-plate order and a two-plate order printed, the tally and its per-protein breakdowns, and the On the Grill cards. The two tickets were also rendered to PDF with Consolas. Signing in to a locally run service with Cloudflare's public test Turnstile keys was refused, as designed, because their verification reports a different hostname. A localhost-configured Turnstile widget is needed to sign in to a local service.

Not yet run: any print on the physical printer, printing back to back with Fiona's Order Pad on the shared queue, the Release workflow, `install-station.sh` and the systemd units on the station. No station data was changed.
