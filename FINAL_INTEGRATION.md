# Final integration report

The integrated app is on the isolated local branch `codex/flooring-final-integration`, based on Fatima’s `16e4bd0`. Renee’s original `renee/admin-side` stayed at `ea174ed`. The original status and SHA-256 checks for all 38 Stage 1–7 files match the retained backup. The integrated changes are uncommitted. `main` and GitHub remain outside the integration.

## Resolved conflicts and changes

| Area | Resolution |
| --- | --- |
| Application startup | Combined Fatima’s customer routers and session middleware with Renee’s admin routes, Overview, and reporting in [app.js](app.js). Kept one listener and database pool. |
| Access control | Added Anna sign-in and logout in [auth.js](auth.js) and `public/anna-login.*`. Created anonymous and customer access boundaries for the admin site and report API. Moved dashboard and report files under `private/` while preserving their website URLs. Added same-origin checks to writes. |
| Customer adapters | Replaced separate workflow writes in [routes/customer-work.js](routes/customer-work.js) with shared services. Updated [customer-work.js](public/customer-work.js) to show saved quote lines, current and previous bills, remaining balances, full payments, and dispute replies. Kept Fatima’s registration, login, request forms, and public page layout. |
| Photos | Kept the root `uploads/` directory private. [privateUploads.js](privateUploads.js), [routes/requests.js](routes/requests.js), and [requestRoutes.js](requestRoutes.js) share the private file lookup. Customer access uses request ownership. Anna access runs through the guarded admin API. |
| Quotes and installation | [quoteService.js](quoteService.js) preserves the optional decline note in negotiation history and leaves the request open for revision. Canceling closes it. [orderService.js](orderService.js) requires saved material lines with quantities and units covering every room before a new order can be committed. Legacy offers with incomplete materials stay pending so Anna can issue an explicit itemized replacement. |
| Billing and disputes | [billingService.js](billingService.js) uses one locked payment transaction for Anna and authenticated customers. It credits receipts from earlier versions, preserves payment history, and records one full-balance payment per bill version. Customer receipts use the server time. Same-key retries return the existing receipt. Fully paid bills cannot be revised, including fully paid disputed bills. Outstanding bills can be corrected by issuing a new version. |
| SQL and database | Kept the base schema and connection configuration. Restored the original unique payment constraint with a guarded migration and retained Renee’s corrected Query 1. Queries 2–5 match the latest Fatima branch byte for byte. Retained Renee’s Queries 6–10 and the numbered sections. |

## Database and testing

The original database was backed up before testing. The source checkout had no private upload directory or photo rows, so the uploads backup records an empty directory. Backups were restored and checked before testing. The final migration preserved an existing receipt on a disposable legacy schema, rejected a second payment against the same bill version, and preserved the bill foreign key. It also refused to alter a schema containing two receipts for one version. The migration was applied to the backed-up local database. A full dump comparison confirmed that only the payment index changed.

The authenticated [integration suite](test/integration.js) passed from a fresh disposable copy. It covered registration and login, anonymous and customer access boundaries, a cross-origin write rejection, private uploads, quote revisions, decline and cancellation, preservation of negotiation messages, concurrent and idempotent acceptance, completion measurements, bill creation and revision, owner checks, earlier-version receipt credit, concurrent full-payment retries, partial and overpayment rejection, paid-bill closure, and the dispute lifecycle. The original database was outside the test writes.

All ten reports were verified through the combined site before and after changes. The authenticated browser displayed populated results for every report. In the single-payment run the reports continued to count earlier-version receipts. The test sent concurrent requests for the same full payment, received one receipt, and verified closed bills cannot be revised. The customer browser showed one $300 receipt and a zero remaining balance, and Anna’s browser showed populated tables for all ten reports.

| Query | Clean test rows before → after | Verified change |
| --- | --- | --- |
| 1 | 1 → 1 | Challenger led with $2,200 across two bill versions and one completed order. |
| 2 | 2 → 1 | Casey left on acceptance, and Avery remained. |
| 3 | 20 → 22 | The selected month included Casey’s $4,200 acceptance and the test workflow’s accepted quote. |
| 4 | 2 → 5 | Morgan left after submitting a request. Pat remained, and the newly registered accounts without projects appeared. |
| 5 | 1 → 1 | Casey led with 1,100 actual installed sq ft. |
| 6 | 4 → 4 | Maple’s completed area rose to 1,100 sq ft. The inactive and unused products stayed represented. |
| 7 | 1 → 2 | Casey appeared at 20% over estimate and $800 additional cost using the saved rate. |
| 8 | 4 → 3 | Slow’s revised bill left after settlement. An overdue disputed balance remained. |
| 9 | 2 → 1 | Slow left after settlement within the grace period. Late remained. |
| 10 | 2 → 4 | Credited qualified after paying the remaining balance. The separate workflow’s customer also qualified. |

## Run and review

Follow [local setup](README.md) to provision Anna and configure the app. Use [the ten-report demo](ANALYTICS_DEMO.md) for manual reproduction through both portals. Run `npm test` with a local MySQL account that can create and drop test schemas. The runner provisions fresh disposable schemas, an isolated HTTP server, and temporary test credentials and uploads. See the [README](README.md) for configuration and customer password recovery.

Customer payments remain simulated. Legacy quotes without saved itemization require Anna’s review. Public deployment requires HTTPS and a persistent session store. A refund or correction workflow for settled bills is outside this integration.


## Submitted database design

The ER diagram, relational schema, and database design PDF already show a unique bill foreign key and zero or one receipt per bill version. The schema matches those artifacts. The application descriptions in the relational schema and PDF can clarify that one payment covers the current outstanding balance after any historical credits. The shared billing contract documents that compatibility rule.
