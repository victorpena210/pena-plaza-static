import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const PORT = 18080;
const url = `http://127.0.0.1:${PORT}/api/inquiry`;
const good = { 'form-name': 'leasing-inquiry', 'bot-field': '', name: 'Test Person', email: 'test@example.com', building: 'building-1', request: 'tour', language: 'English', message: 'Línea uno\r\nLine two' };
const post = (fields, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams(fields) });
const until = async check => { for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail('timed out'); };

test('inquiry handler', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'forms-'));
    const mails = [];
    let status = 200;
    const api = createServer(async (req, res) => {
        let body = ''; for await (const c of req) body += c;
        mails.push({ headers: req.headers, body: JSON.parse(body) });
        res.writeHead(status).end('{}');
    }).listen(0, '127.0.0.1');
    await once(api, 'listening');
    const shared = [];
    let portalStatus = 503;
    const portal = createServer(async (req, res) => {
        let body = ''; for await (const c of req) body += c;
        shared.push({ headers: req.headers, url: req.url, body: JSON.parse(body) });
        res.writeHead(portalStatus).end('stored');
    }).listen(0, '127.0.0.1');
    await once(portal, 'listening');
    await writeFile(path.join(dir, 'portal-token'), 'secret-token\n');
    const child = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT, DATA_DIR: dir, RESEND_KEY_FILE: path.join(dir, 'key'), RESEND_API_URL: `http://127.0.0.1:${api.address().port}`, PORTAL_URL: `http://127.0.0.1:${portal.address().port}/api/inquiries`, PORTAL_TOKEN_FILE: path.join(dir, 'portal-token'), MAIL_FROM: 'Site <site@example.com>', MAIL_TO: 'owner@example.com', RETRY_MS: 200, PER_VISITOR: 2, PER_SITE: 6 } });
    await once(child.stdout, 'data');
    t.after(async () => { child.kill(); api.close(); portal.close(); await rm(dir, { recursive: true }); });
    const count = async name => (await readdir(path.join(dir, name))).length;
    const goes = async (response, location) => { const r = await response; assert.equal(r.status, 303); assert.equal(r.headers.get('location'), location); };

    await t.test('rejects bad input and drops spam without saving', async () => {
        for (const change of [{ email: 'nope' }, { name: '  ' }, { building: 'building-9' }, { building: '__proto__' }, { 'form-name': 'constructor' }, { message: 'x'.repeat(4001) }, { message: 'x'.repeat(40000) }]) await goes(post({ ...good, ...change }), '/inquiry-error.html');
        await goes(post(good, { Origin: 'https://evil.example' }), '/inquiry-error.html');
        await goes(post({ ...good, 'bot-field': 'spam' }), '/thank-you.html');
        assert.equal((await fetch(url)).status, 405);
        assert.equal(await count('pending'), 0);
    });
    await t.test('saves before a key exists, then emails once it does', async () => {
        await goes(post(good, { Origin: 'https://penaplaza.com' }), '/thank-you.html');
        await goes(post({ ...good, 'form-name': 'leasing-inquiry-es', name: 'Ana\r\nBcc: x' }), '/gracias.html');
        assert.equal(await count('pending'), 2);
        assert.equal(mails.length, 0);
        await writeFile(path.join(dir, 'key'), 're_test\n');
        await until(async () => await count('sent') === 2);
        assert.equal(mails.length, 2);
        const { headers, body } = mails[0];
        assert.equal(headers.authorization, 'Bearer re_test');
        assert.ok(headers['idempotency-key']);
        assert.deepEqual(body.to, ['owner@example.com']);
        assert.equal(body.reply_to, 'test@example.com');
        assert.match(body.text, /Building: Building 1/);
        assert.match(body.text, /Línea uno\nLine two/);
        assert.ok(!/[\r\n]/.test(mails[1].body.subject));
    });
    await t.test('emails while PlazaPortal is down, then shares each inquiry once', async () => {
        assert.equal(await count('in-portal'), 0);
        portalStatus = 201;
        await until(async () => await count('in-portal') === 2);
        const before = shared.length;
        await new Promise(r => setTimeout(r, 600));
        assert.equal(shared.length, before);
        const first = shared.findLast(({ body }) => body.name === 'Test Person');
        assert.equal(first.headers.authorization, 'Bearer secret-token');
        assert.equal(first.url, '/api/inquiries');
        assert.equal(first.body.building, 'Building 1');
        assert.equal(first.body.request, 'Request a tour');
        assert.equal(first.body.message, 'Línea uno\nLine two');
        assert.match(first.body.id, /^[0-9a-f-]{36}$/);
    });
    await t.test('keeps and retries when the email service fails', async () => {
        status = 500;
        await goes(post(good), '/thank-you.html');
        await until(() => mails.length >= 4);
        await until(async () => await count('in-portal') === 3);
        assert.equal(await count('pending'), 1);
        status = 200;
        await until(async () => await count('sent') === 3);
    });
    await t.test('limits repeats per visitor and overall', async () => {
        const ip = { 'X-Visitor-IP': '192.0.2.1' };
        await goes(post(good, ip), '/thank-you.html');
        await goes(post(good, ip), '/thank-you.html');
        await goes(post(good, ip), '/inquiry-error.html');
        await goes(post(good), '/thank-you.html');
        await goes(post(good), '/inquiry-error.html');
    });
});
