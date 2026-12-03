# Customer quote integration

The combined Express application serves Fatima’s customer portal and Anna’s admin dashboard. Customer quote actions go through the shared [quote service](quoteService.js), and acceptance creates an installation order for Anna to manage.

## Authentication and ownership

The [mounted customer router](routes/customer-work.js) uses the customer’s verified session for the client ID. The service checks request ownership and returns 404 for missing or unowned requests. The application checks the origin of cookie-authenticated writes and sends `Cache-Control: no-store` for customer quote responses. Anna’s quote writes use the separate admin session.

## Mounted customer routes

| Method and path | Request body | Success |
| --- | --- | --- |
| `GET /api/customer/quotes` | None | 200 with `{ projects: [...] }`. Each owned project includes its quotes, items, and negotiation history. |
| `POST /api/customer/quotes/:requestId/negotiate` | `{ quote_id, message?, proposed_price? }` | 201 with the saved counterproposal and a confirmation message. Supply a note or proposed price. |
| `POST /api/customer/quotes/:requestId/accept` | `{ quote_id }` | 201 with the order ID. A repeat of the accepted quote returns 200 with the same order ID and `idempotent: true`. |
| `POST /api/customer/quotes/:requestId/reject` | `{ quote_id, message? }` | 200. Declines the quote and leaves the request open for revision. |
| `POST /api/customer/quotes/:requestId/cancel` | None | 200. Closes the request and cancels its pending quotes. |

A quote includes `quoteId`, `requestId`, `versionNumber`, `status`, `materialCost`, `laborCost`, `otherCharges`, `discount`, `totalPrice`, `installationDate`, `installationEndDate`, `quoteDate`, `acceptedAt`, and `notes`. Quote detail also has `customerName`, `serviceAddress`, `requestStatus`, `isCurrent`, and `items`. Each item includes IDs for its available room and product, their names, item type, description, quantity, waste percentage, estimated square footage, pricing unit, unit price, and subtotal. Monetary amounts and fractional quantities are decimal strings. Dates use `YYYY-MM-DD`. Timestamp values include time in the database clock without a time-zone suffix.

A timeline entry has `negotiationId`, `quoteId`, `versionNumber`, `sender`, `message`, `proposedPrice`, and `createdAt`. The quote link and proposed price may be null. A counterproposal changes the request to `negotiating` and preserves the original quote. Declining the current quote also moves the request to `negotiating` so Anna can revise it. Canceling an open request cancels its pending quotes and closes further quote actions. Invalid input returns 400, missing or unowned records return 404, and incompatible states or outdated quotes return 409.

## Acceptance and historical data

Call `acceptQuote` as the sole acceptance operation. It locks the request, verifies ownership and the current pending version, records acceptance, creates the installation order, and copies the quote's room-linked flooring lines in one database transaction. If a legacy pending quote is missing saved material quantities or units for a room, Anna must issue a replacement quote before acceptance. The response supplies the order ID for the customer's confirmation screen. A write failure rolls back acceptance and order creation together.

For new quotes with flooring lines, the quote service stores immutable room and product names with the optional notes in a versioned representation in the existing `quotes.notes` field. The service returns the human notes separately and supplies the saved names on quote items. Use the service serializers when displaying quotes. Older plain-text quotes remain readable. If a legacy quote has no saved labels, its order takes the names available at acceptance. The order stores the quoted unit price, quantity, pricing unit, and estimated area, including waste, as its material plan.

## Admin quote writes

`POST /api/admin/requests/:requestId/quotes` takes `installationDate`, `installationEndDate`, optional `notes`, `baseQuoteId` (null for the first version or the latest quote ID for a revision), and `items`. A line supplies `itemType`, `description`, and applicable `roomId`, `productId`, `quantity`, `wastePercentage`, `estimatedSqft`, `pricingUnit`, and `unitPrice`. Flooring items derive the unit and estimated area from the current product and room. The product's current unit price is used when the quote does not specify a price. A revision can include `response: { message, proposedPrice }` to save Anna's response alongside the new version.

Item types are `material`, `removal`, `installation`, `underlayment`, `trim`, `stairs`, `delivery`, `other`, and `discount`. Removal, installation, trim, and stairs contribute to labor. Underlayment, delivery, and other items contribute to other charges. Discounts are positive line amounts subtracted once. Box quantities round up from the exact waste-adjusted area. Square-foot quantities are recorded to two decimal places. Piece and custom units require a manual quantity. Subtotals round to cents before summation.
