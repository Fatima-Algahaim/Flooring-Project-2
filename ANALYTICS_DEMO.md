# Analytics demonstration

Stage 7 uses the ten numbered sections in [sql.txt](sql.txt). Queries 1–5 came from Fatima’s `fatima` branch at commit `7fa433e79442f1f87cb74435c2c17bcf4dd0314e`. Query 1 retains its original columns and counts payments from every version when the current bill is paid. Queries 2–5 are unchanged.

## Run locally

Use the [combined website setup](README.md) and a disposable local database. Run the migration first, then seed the demo.

```sh
node database/migrations/007_restore_single_bill_payment.js
node database/analytics-demo.js seed /tmp/flooring-analytics-demo.json
PORT=5063 node app.js
```

Open `http://localhost:5063/anna-login.html`, sign in as the configured Anna account, and select **Analytics**. Use the month and year in the manifest for Query 3. Complete the demonstration in the same session because the fixture uses the database clock. A separate local demo database gives predictable rankings for the top-result reports.

Run the customer actions at `http://127.0.0.1:5063/login.html` and keep Anna at `http://localhost:5063`. The two hostnames keep their session cookies separate. Use the fictional account emails and password in the owner-only manifest. The manifest also contains the bill IDs and the historical payment timestamp for the overdue example. Retain it for cleanup.

## Before and after

Run all ten reports before taking any action. Then perform the actions below and rerun the reports. All before and after states have results. Report 8 and Report 9 share the Slow fixture. Reports 2, 3, 5, 6, and 7 share Casey’s quote and order.

| Query | Initial data and result | Website action | Expected result and reason |
| --- | --- | --- | --- |
| **1 · Best Customers** | Leader has paid $1,600 for a completed project. Challenger’s current $2,200 bill has $500 credited from version 1 and a $1,700 balance. | Sign in as Challenger and pay the full $1,700 remaining balance on the current bill under **My Bills**. | Challenger leads with one completed project and $2,200 paid. The report adds both receipts while counting the order once. |
| **2 · Window Shoppers** | Casey and Avery each have three requests and no accepted quote. | Sign in to the customer portal as Casey, open **View Quotes**, and accept the pending quote in `actions.casey`. | Casey leaves the report and Avery remains. Casey now has an accepted quote. |
| **3 · This Month’s Flooring Sales** | The selected month has accepted quotes, including Leader’s. Casey’s quote is pending. | Accept Casey’s quote as in Query 2. Rerun Query 3 with the manifest’s month and year. | Casey’s $4,200 sale and proposed schedule appear. Acceptance sets the quote’s acceptance timestamp and creates a scheduled order. |
| **4 · Registered but Inactive Clients** | Morgan and Pat have registered without submitting a request. | Sign out of Casey’s account, sign in as Morgan, and select **Get Started**. Submit a fictional project with one active flooring product, a 12 × 10 room, and a positive budget. Leave photos empty. | Morgan leaves the report and Pat remains. Morgan now has a request. |
| **5 · Largest Flooring Project** | Leader’s completed order has 800 actual installed sq ft across two rooms. Casey’s installation is pending. | After acceptance, start Casey’s new order in Anna’s **Installation Orders**. Complete it with 1,100 installed sq ft and 1,200 actual material units. | Casey replaces Leader in an isolated demo database. Only completed installations with recorded actual area qualify. |
| **6 · Most Popular Flooring Materials** | Oak has 880 installed sq ft, inactive Birch has 55, and Maple and Unused have zero. The fixture’s scheduled Maple work is excluded. | Complete Casey’s Maple installation as in Query 5. | Maple reaches 1,100 installed sq ft and leads. Oak, Birch, and Unused keep their totals. |
| **7 · Material Cost Analysis** | Measured’s Office used 110 units against 100 estimated and appears at exactly 10% over with $30 additional cost at its saved $3 price. Another room is below estimate. | Complete Casey’s installation with 1,200 actual units against 1,000 estimated as in Query 5. | Casey appears at 20% over and $800 additional cost, using the saved $4 quote price. Measured’s qualifying room remains. |
| **8 · Overdue Bills** | Slow’s latest version has a $200 balance after a $100 payment on version 1. The first bill is nine days old. Slow also has a disputed bill with a balance. | Record the remaining $200 on `actions.slow.billId` in Billing. Use the date and time in `actions.slow.paymentDate` and `actions.slow.paymentTime`. | The settled bill leaves the report. Other overdue bills, including the outstanding disputed bill, remain. |
| **9 · Problem Customers** | Slow and Late each have two overdue bills and no full settlement during the seven-day grace period. Grace had an overdue bill settled during that period and is excluded. | Record Slow’s payment as in Query 8, using the manifest’s historical date and time. | Slow leaves the report and Late remains. The payment records full settlement on day eight, within the grace period. |
| **10 · Excellent Customers** | Prompt has two bills fully paid in 19 and 24 hours. SameTerms paid in one hour before a later same-amount revision. Credited’s four-hour-old bill has $100 credited and a $200 balance. | Sign in as Credited and pay the full $200 remaining balance on the current bill within 24 hours of seed time. | Credited joins Prompt and SameTerms. The invoice qualifies once the current payment and the previous version’s receipt cover the total. The two versions count as one bill. Customers with late or unpaid bills remain excluded. |

If a demonstration action was performed out of sequence, clean up and seed a fresh set rather than altering timestamps or balances directly.

## Billing and settlement definitions

- Query 8 uses the first issue date and the latest version’s ID and total. A bill is overdue once more than seven elapsed days have passed. Its current balance deducts all payments for the order, including superseded versions. Current unpaid or disputed bills with a positive balance qualify. The report ignores optional dates stored in bill notes.
- Queries 9 and 10 treat one order as one invoice. They consider the latest positive bill amount and order all timestamped receipts across bill versions by payment time and payment ID. Settlement occurs once their cumulative amount covers the latest total. The effective settlement time cannot precede the latest price change, or the first issue time if the price has stayed the same. A same-amount revision does not reset the clock.
- Query 9 considers invoices that passed the seven-day overdue threshold before settlement, or remain unsettled after that threshold. It excludes customers with any overdue invoice settled by the end of day 14. An open invoice in the grace period is overdue at the report time and can still be settled in time to change the customer’s result. Invoices with positive undated or pre-issue payments are omitted from this timing test.
- Query 10 requires each applicable invoice to have documented full settlement at or before 24 elapsed hours. It counts invoices once, sums dated payments credited after issue, and averages the elapsed hours from issue to settlement. Unpaid, late, or undocumented settlements disqualify the customer. Zero-charge invoices require no payment and are outside both timing reports.
- Analytics uses MySQL’s clock. Billing now records the entered time along with the payment date. Date-only API callers retain the previous midnight default. Historical times remain as recorded, and pre-issue timestamps do not establish timely settlement.

## Access and integration

Anna’s authenticated session protects the report page, its assets, and the report API. The combined UI uses Anna’s login for everyday and demonstration use. For a standalone local API demonstration, the opt-in `REPORTS_LOCAL_DEMO=1` switch and `REPORTS_ACCESS_KEY` allow bearer access over direct loopback connections. This grants API access only. Use Anna sign-in for the report page.

## Cleanup

After the demonstration, run this command from the Renee project directory. It verifies the fixture identities and removes their dependent records, including the records created by the website actions above.

```sh
node database/analytics-demo.js cleanup /tmp/flooring-analytics-demo.json
```
