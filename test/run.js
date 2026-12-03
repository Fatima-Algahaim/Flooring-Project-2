const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');

require('dotenv').config({ quiet: true });

const root = path.join(__dirname, '..');
const host = process.env.DB_HOST;
if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    console.error('npm test requires a local MySQL connection. See the README for test setup.');
    process.exit(1);
}

function run(args, env) {
    const child = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(args[0] + ' failed.');
}

function waitForServer(server) {
    return new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => finish(new Error('Test server did not start.')), 15000);
        function finishedEarly() { finish(new Error('Test server exited before startup.')); }
        function finish(error, url) {
            clearTimeout(timer);
            server.off('error', finish);
            server.off('exit', finishedEarly);
            server.stdout.off('data', check);
            if (error) reject(error);
            else resolve(url);
        }
        function check(chunk) {
            output += chunk;
            const match = /Server running on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
            if (match) finish(null, match[1]);
        }
        server.stdout.on('data', check);
        server.once('error', finish);
        server.once('exit', finishedEarly);
    });
}

async function main() {
    const directory = await mkdtemp(path.join(tmpdir(), 'flooring-tests-'));
    const schemaName = 'flooring_integration_' + randomBytes(8).toString('hex');
    let connection;
    let schemaCreated = false;
    let server;

    try {
        connection = await mysql.createConnection({
            host, port: Number(process.env.DB_PORT), user: process.env.DB_USER,
            password: process.env.DB_PASSWORD, multipleStatements: true
        });
        const schema = await readFile(path.join(root, 'database/schema.sql'), 'utf8');
        const basePrefix = /^CREATE DATABASE IF NOT EXISTS flooring_db;\s*USE flooring_db;\s*/;
        if (!basePrefix.test(schema)) throw new Error('The test runner could not isolate the base schema.');
        await connection.query('CREATE DATABASE ??', [schemaName]);
        schemaCreated = true;
        await connection.query('USE ??', [schemaName]);
        await connection.query(schema.replace(basePrefix, ''));

        const anna = { email: 'anna.integration@example.test', password: randomBytes(18).toString('hex') };
        const credentials = path.join(directory, 'anna.json');
        const manifest = path.join(directory, 'analytics.json');
        await writeFile(credentials, JSON.stringify(anna), { mode: 0o600 });
        const env = {
            ...process.env, DB_NAME: schemaName, HOST: '127.0.0.1', PORT: '0',
            UPLOADS_DIR: path.join(directory, 'uploads'), DOTENV_CONFIG_QUIET: 'true',
            SESSION_SECRET: randomBytes(32).toString('hex'), SESSION_COOKIE_SECURE: 'false', REPORTS_LOCAL_DEMO: '0',
            ANNA_EMAIL: anna.email, ANNA_PASSWORD_HASH: await bcrypt.hash(anna.password, 12),
            ANALYTICS_MANIFEST: manifest, INTEGRATION_AUTH_FILE: credentials
        };
        run(['test/payment-migration.js'], env);
        run(['database/analytics-demo.js', 'seed', manifest], env);

        server = spawn(process.execPath, ['app.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
        server.stdout.pipe(process.stdout, { end: false });
        env.INTEGRATION_URL = await waitForServer(server);
        run(['test/integration.js'], env);
    } finally {
        try {
            if (server?.pid && server.exitCode === null && server.signalCode === null) {
                const stopped = once(server, 'exit');
                server.kill();
                await stopped;
            }
            if (schemaCreated) await connection.query('DROP DATABASE ??', [schemaName]);
        } finally {
            await connection?.end();
            await rm(directory, { recursive: true, force: true });
        }
    }
}

main().catch((error) => {
    console.error('Test suite failed:', error.code || error.message);
    process.exitCode = 1;
});
