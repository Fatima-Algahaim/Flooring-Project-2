# Flooring Project 2

## Local Safari demo

1. Start MySQL in XAMPP. From the project folder, run `node database/demo.js` once to create a fresh set of fictional accounts and starter records. Save its printed emails and demo password. Each run adds a new set.
2. Start the website with `REPORTS_ACCESS_KEY='choose-your-local-key' node app.js`. Replace the example with your own temporary key. In Safari, open [the customer login](http://localhost:5050/login.html) and [Anna's reports](http://localhost:5050/reports.html) in separate tabs. Enter the temporary key when the reports page prompts for it.
3. Run the reports before making changes, then run each again after the action below. For report 3, select the current month and year.

| Report | Website action | Expected change |
| --- | --- | --- |
| 1. Best Customers | Sign in as Jordan and pay the unpaid bill in My Bills with the demo card ending in 4242. | Jordan moves to the top. |
| 2. Window Shoppers | Run the report before Casey accepts the pending quote in My Quotes. | Casey drops off the report. |
| 3. This Month’s Flooring Sales | Run the report before Casey accepts the same quote. After acceptance, also check My Orders. | Casey’s sale appears for the month and one scheduled order appears in My Orders. |
| 4. Registered but Inactive Clients | Sign in as Morgan and submit a request through New Project. | Morgan drops off the report. |
| 5. Largest Flooring Project | After Casey accepts, use Renee’s installation screen to record the installed area and complete Casey’s order. Use the `plannedArea` printed by the fixture. | Casey’s completed order replaces Jordan’s. Recording exactly Jordan’s installed area instead produces a tie. |

To check negotiation history, send Casey’s counterproposal before accepting. Once Renee’s quote screen is available, have Anna respond and issue a revised quote, then compare both versions in My Quotes. To check bill history, dispute Jordan’s bill before paying and have Anna respond and issue a revised bill. Use a fresh fixture if the original bill has already been paid. No phpMyAdmin steps are required for routine use.

## Integration with Renee’s branch

- Link Anna’s dashboard to `/reports.html`. Grant `req.session.isAnna = true` only after Anna’s authenticated login. Customer sessions use the existing `req.session.client_id`. The optional local access key is for standalone report demos.
- Acquire a row lock on the parent request before changing its status, issuing a quote, or revising an active quote. Insert a new numbered quote, mark the previous pending version superseded, and preserve message rows in `negotiations` with sender `anna`. Customer acceptance creates the order, so Anna’s installation screen should load it from `orders` and `order_items`.
- For material estimates, write one quote line with `item_type = 'material'` per room and product, with its estimated quantity, pricing unit, and quote unit price. Without that line, acceptance estimates square-foot products by room area and box products by coverage per box. Other units and boxes without coverage require a quoted quantity. At completion, write actual area to each `order_items.installed_sqft` and set the order’s completion date and status.
- Acquire a row lock on the parent order before issuing or revising a bill. Issue a higher bill version, preserve previous versions and `bill_responses`, and record Anna’s replies with sender `anna`. Keep paid orders closed for further billing. Query 1 uses actual payment records for completed orders.
- The five report statements are in `sql.txt`. The report router reads only their numbered sections. Query 3 receives the start of the selected month and the start of the following month as parameters. Queries 6–10 can be appended separately.
