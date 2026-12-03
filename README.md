# Flooring Project 2

The combined Express app serves the customer portal, Anna Johnson’s dashboard, and all ten reports from one MySQL database.

## Local setup

1. Run `npm ci` and start MySQL. For a new database, load `database/schema.sql`. That file selects `flooring_db` explicitly. Use an isolated schema when testing against a copy.
2. Configure `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` in the project’s local `.env` file. Back up the database and the project-root `uploads/` directory before applying migrations.
3. Configure `SESSION_SECRET` with a fresh random value. Generate one with `node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'`.
4. Configure `ANNA_EMAIL` and `ANNA_PASSWORD_HASH`. Generate a bcrypt hash of a unique Anna password with the commands below. Set the hash in `.env` and keep the password in a password manager.
5. Run `node database/migrations/007_restore_single_bill_payment.js`, then `node app.js`. Fresh schemas already have the unique constraint. If a previously migrated database contains two receipts on the same bill version, the migration stops and preserves them. The default listener is `127.0.0.1:5050`. Set `PORT` to use another port.
6. Open [the customer portal](http://127.0.0.1:5050/login.html) or [Anna’s sign-in](http://127.0.0.1:5050/anna-login.html). Use the same hostname and port throughout each session. Anna can open **Analytics** from the admin sidebar.

```sh
read -r -s anna_password
printf '%s' "$anna_password" | node -e 'process.stdout.write(require("bcryptjs").hashSync(require("node:fs").readFileSync(0, "utf8"), 12) + "\n")'
unset anna_password
```

Local sessions are held in memory and expire when the server restarts. A public deployment requires HTTPS and a persistent session store with correctly configured secure cookies. Payments are simulated through the customer portal. Anna may also record money already received outside the portal. Keep secrets, uploads, and production data outside version control.

## Customer password resets

Customer registration and sign-in accept passwords with at least 6 characters and at most 72 UTF-8 bytes. An older account with a longer password needs an operator-assisted reset. Verify the customer’s identity through a trusted channel before running the reset on the configured database. Enter the replacement password without echoing it or placing it in a command argument.

```sh
read -r -s reset_password
printf '%s' "$reset_password" | node scripts/reset-customer-password.js customer@example.test
unset reset_password
```

Give the replacement credential to the verified customer through a private channel. The reset keeps the account and its project history and invalidates previously signed-in customer sessions.

## Automated tests

With MySQL running locally, run `npm test`. Use a local MySQL account that can create and drop test schemas. The runner creates uniquely named disposable schemas from `database/schema.sql`, starts its own local server with temporary uploads and credentials, seeds fictional data, and runs both suites. It removes the schemas and test files afterward. The configured application database is used outside these test writes.

## Database and demonstration

Use [the ten-report demonstration](ANALYTICS_DEMO.md) to seed and remove a marked set of fictional records. Use a disposable database. `database/seed.sql` is an optional sample catalog for an empty database and can add duplicates if rerun.

The earlier five-report demo, `database/demo.js`, remains available for inspecting legacy data. It inserts new sample rows on each run. Its pending Casey quote has no saved material lines. To accept that project, have Anna create an itemized replacement with agreed quantities and prices. The ten-report demo supplies itemized fixtures for its website actions.

## Shared workflows

- Customer sessions use `req.session.client_id`. Customer routes verify ownership and call the shared quote, order, billing, and dispute services. Anna’s separate authenticated session grants access to the dashboard, admin APIs, and reports.
- Quote acceptance uses the current pending version and creates one installation order with the saved material lines. Declining keeps the request open for a revision. Canceling closes the request. Earlier quotes and messages remain available.
- Each bill version accepts one payment for the full amount still due after historical credits. A settled bill is closed to revisions. If the current version already has a legacy partial receipt, Anna can issue an outstanding revision and carry that receipt forward.
- Customer photos are stored under the private project-root `uploads/` directory. Retain this directory alongside database backups. Customers can access their own photos, and Anna can access them through the admin request details.
- Query 1 counts receipts across versions for completed projects with a paid current bill. Queries 2–5 retain Fatima’s original statements. Queries 6–10 use the saved installation measurements and historical payment records.

See the [quote contract](CUSTOMER_QUOTE_INTEGRATION.md), [billing contract](CUSTOMER_BILLING_INTEGRATION.md), and [integration report](FINAL_INTEGRATION.md).
