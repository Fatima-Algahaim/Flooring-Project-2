# Customer billing integration

The combined website uses Anna’s protected Billing and Disputes modules and authenticated customer routes. See the README for sign-in and database setup.

## Local setup

1. Start MySQL and configure the application's existing database connection. For a fresh database, load `database/schema.sql` first.
2. Back up the database, stop billing writes, and run `node database/migrations/007_restore_single_bill_payment.js`. Fresh schemas already enforce `UNIQUE payments.bill_id`. The migration restores the constraint on previously upgraded databases and stops before changing the schema if any bill version has multiple payment records.
3. Run `node app.js`. The default URL is `http://localhost:5050/admin/`, or use the port printed on startup.
4. Complete an installation with an accepted, itemized quote. Open Billing, choose Create Bill, and select the installation. Record one payment for the full remaining balance on the current bill. Use Revise Bill to save changed charges as a new version.

## Bill and payment rules

- A completed installation with accepted pricing is eligible for one initial bill. The first bill copies the accepted quote's itemized quantities and prices and verifies the total against the order's agreed price. Installation measurements do not change the agreed price.
- Revisions to open bills create a new version and mark the predecessor `superseded`. The new total must be at least the amount received. Settled bills are closed to revisions. The API only accepts new payments on the current bill.
- New payments cover the full balance due and each bill version accepts at most one receipt. Historical balances include receipts from that version and earlier ones. A legacy partial receipt remains on its original version. If a version that already has a receipt still has a balance, Anna can issue a revision so the customer can pay the remaining amount on the new version.
- A bill with a positive balance is `unpaid` unless actively `disputed`. A bill with no remaining balance is `paid` unless actively disputed. Partially paid is an amount-derived label. Paying a disputed bill does not close its dispute.
- Total bills counts saved versions. Outstanding, partially paid, and paid counts apply to current bills. Total payments sums the ledger once.
- The existing bill notes field stores optional due dates and item categories alongside the human-readable notes. Use the service/API representation to read them. Old plain-text notes remain readable. No default due period is applied.
- Payments record method and date. The schema has no customer transaction-reference field. The API uses an internal submission key for retries. Payment recording handles amounts already received and never collects card details.

## Admin API

List routes accept `search`, `status`, `page`, and `pageSize`. They return the named collection, `counts`, `matched`, `page`, and `pageSize`. Decimal amounts are returned as strings. Date-only values use `YYYY-MM-DD`. Timestamp fields use the database clock.

| Endpoint | Body | Response |
| --- | --- | --- |
| `GET /api/admin/bills` | None | `{ bills, counts, matched, page, pageSize }`. Status is `all`, `unpaid`, `disputed`, `paid`, or `superseded`. |
| `GET /api/admin/bills/eligible-orders` | None | `{ orders }` with completed, unbilled installations and customer/order context. |
| `GET /api/admin/bills/payment-clock` | None | Current billing timestamp and UTC offset in minutes. |
| `GET /api/admin/bills/orders/:orderId/draft` | None | `{ order, items, materialCost, laborCost, otherCharges, discount, subtotal, totalAmount }`. |
| `POST /api/admin/bills` | `{ orderId, dueDate?, notes? }` | 201 with `{ billId, orderId, versionNumber, status, totalAmount }`. Amounts come from the accepted quote. |
| `GET /api/admin/bills/:billId` | None | A bill with order/customer context, `items`, `payments`, and `versions`. |
| `GET /api/admin/bills/:billId/revisions` | None | `{ bills }` for the order, latest version first. |
| `POST /api/admin/bills/:billId/revisions` | `{ dueDate?, notes?, items: [{ type, description, quantity, unitPrice }] }` | 201 with the new bill identifiers, status and amount. Omitted notes and due date carry forward. Explicit null clears the field. |
| `GET /api/admin/bills/:billId/payments` | None | `{ payments }` through the selected bill version. |
| `POST /api/admin/bills/:billId/payments` | `{ amount, paymentDate, paymentTime?, paymentMethod, idempotencyKey }` | 201 with the payment, or 200 with the same payment and `idempotent: true` on replay. Reuse the same key and payload for a retry. |
| `GET /api/admin/disputes` | None | `{ disputes, counts, matched, page, pageSize }`. Status is `all`, `open`, `under_review`, `resolved`, or `rejected`. |
| `GET /api/admin/disputes/:disputeId` | None | A dispute with `history`, `bill` (original), and `currentBill`, including itemized prices and payments. |
| `POST /api/admin/disputes/:disputeId/responses` | `{ kind?: "reply" or "clarification", message }` | 201 with `{ disputeId, responseId, status }`. |
| `PATCH /api/admin/disputes/:disputeId/status` | `{ status: "under_review", "resolved", or "rejected", message? }` | 200 with `{ disputeId, responseId, status }`. An explanation is required for rejection. |

Revision charge types are `material`, `labor`, `other`, and `discount`. Use positive discount amounts. The server calculates each quantity-times-price subtotal, rounds to cents, adds the charges, and subtracts discounts once.

A bill includes `billId`, `orderId`, `versionNumber`, `isCurrent`, `billDate`, `dueDate`, `notes`, `status`, cost components, `totalAmount`, `amountPaid`, `remainingBalance`, `hasVersionPayment`, and `partiallyPaid`. A payment includes `paymentId`, `billId`, `billVersion`, `amount`, `paymentDate`, and `paymentMethod`.

The optional `paymentTime` accepts 24-hour `HH:mm` or `HH:mm:ss` and is stored with `paymentDate`. Date-only callers retain the midnight default. Enter the actual receipt time in the database clock shown in Anna’s form. The API compares it with the current database time and rejects future receipts. Customer demo payments use the same database clock.

A dispute includes `disputeId`, `billId`, `orderId`, `status`, `reason`, `disputeDate`, and `lastResponse`. A timeline entry includes `responseId`, `sender`, `action`, `message`, and `createdAt`. No disputed-amount column exists. The original bill total is available separately.

## Authenticated customer routes

The routes take the verified client ID from the session. Financial reads are private and use `Cache-Control: no-store`. The Billing page groups one current version and its history per order.

| Endpoint | Contract |
| --- | --- |
| `GET /api/customer/bills` | Returns `{ orders, cardLastFour, disputes }`. Each order contains `current` and `historical` bill details. |
| `GET /api/customer/bills/:billId` | Returns the owned bill, its line items, versions, and receipts through the selected version. |
| `POST /api/customer/bills/:billId/payments` | Takes `{ amount, idempotencyKey }`. Records a simulated full-balance payment using the server clock. Returns 201 for a new receipt or 200 for replay of the same payment. |
| `POST /api/customer/bills/:billId/disputes` | Takes `{ reason }`. Returns 201 with the dispute ID and status. |
| `GET /api/customer/disputes/:disputeId` | Returns the owned dispute, original and current bills, and timeline. |
| `POST /api/customer/disputes/:disputeId/responses` | Takes `{ message }`. Returns 201 with the appended response. |

A customer can open a dispute on the current bill, including a paid bill. Each new dispute uses the ID of its opening customer response. A legacy disputed bill without an opening event uses a stable `legacy-<billId>` identifier. Treat dispute IDs as opaque values in links. Review, responses, clarification requests, and closing decisions are appended to `bill_responses`. The bill remains `disputed` through review. Closing restores `paid` or `unpaid` based on recorded payments. A bill revision keeps the open dispute linked to the original bill and all communication stays with that case.

Map `WorkflowError.status` and return `{ message }`. Invalid input is 400, unknown or unowned records are 404, and incompatible transitions, duplicate bills, payment conflicts, or overpayments are 409. Return generic HTTP 500 JSON for unexpected errors. Anna records received payments and makes dispute decisions. Customers record simulated full payments on their own current bills and can send dispute messages.
