// Receives Peña Plaza leasing inquiries, saves each one to disk, then emails it through Resend.
// It also sends each one to PlazaPortal, when that is configured, so the owners see it there.
// An inquiry is acknowledged once it is saved. Unsent ones are retried, so an outage loses nothing.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const env = process.env;
const PORT = Number(env.PORT || 8080);
const DATA = env.DATA_DIR || '/data';
const KEY_FILE = env.RESEND_KEY_FILE || '/secrets/resend_api_key';
const API = env.RESEND_API_URL || 'https://api.resend.com/emails';
// Blank turns PlazaPortal delivery off. The token must match INQUIRY_TOKEN there.
const PORTAL_URL = env.PORTAL_URL || '';
const PORTAL_TOKEN_FILE = env.PORTAL_TOKEN_FILE || '/secrets/portal_token';
const MAIL_FROM = env.MAIL_FROM;
const MAIL_TO = env.MAIL_TO;
const ORIGINS = new Set((env.ALLOWED_ORIGINS || 'https://penaplaza.com,https://www.penaplaza.com').split(','));
const RETRY_MS = Number(env.RETRY_MS || 60_000);
const PER_VISITOR = Number(env.PER_VISITOR || 5);
const PER_SITE = Number(env.PER_SITE || 60);
const WINDOW_MS = 10 * 60_000;
const MAX_BODY = 32 * 1024;
if (!MAIL_FROM || !MAIL_TO) throw new Error('Set MAIL_FROM and MAIL_TO.');

const THANKS = { 'leasing-inquiry': '/thank-you.html', 'leasing-inquiry-es': '/gracias.html' };
const FAILED = '/inquiry-error.html';
// Field name, label in the email, and the longest accepted value. Limits match the page forms.
const FIELDS = [
    ['name', 'Name', 160], ['email', 'Email', 254], ['phone', 'Phone', 40], ['business', 'Business', 180],
    ['building', 'Building', 20], ['request', 'Request', 20], ['business-type', 'Business type', 180],
    ['size', 'Space needed', 100], ['timing', 'Move-in timing', 100], ['language', 'Preferred language', 20],
    ['message', 'Message', 4000]
];
const CHOICES = {
    building: { either: 'Either building', 'building-1': 'Building 1', 'building-2': 'Building 2' },
    request: { availability: 'Availability and pricing', tour: 'Request a tour', question: 'Leasing question' },
    language: { English: 'English', Spanish: 'Spanish' }
};
const PENDING = path.join(DATA, 'pending');
const SENT = path.join(DATA, 'sent');
// Holds one empty file per inquiry PlazaPortal has accepted.
const IN_PORTAL = path.join(DATA, 'in-portal');
const log = message => console.log(`${new Date().toISOString()} ${message}`);

const hits = new Map();
function limited(key, max) {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter(time => now - time < WINDOW_MS);
    if (recent.length >= max) { hits.set(key, recent); return true; }
    hits.set(key, [...recent, now]);
    return false;
}

function parse(body) {
    const params = new URLSearchParams(body);
    const form = params.get('form-name');
    if (!Object.hasOwn(THANKS, form)) return { error: 'unknown form' };
    if (params.get('bot-field')) return { form, bot: true };
    const values = {};
    for (const [key, , max] of FIELDS) {
        // Browsers send line breaks as CRLF but count each as one character.
        let value = (params.get(key) || '').replace(/\r\n?/g, '\n').trim();
        value = key === 'message' ? value.replace(/[^\P{Cc}\n\t]/gu, '') : value.replace(/\p{Cc}+/gu, ' ');
        if (value.length > max) return { form, error: `${key} too long` };
        if (CHOICES[key] && value && !Object.hasOwn(CHOICES[key], value)) return { form, error: `invalid ${key}` };
        values[key] = value;
    }
    if (!values.name || !values.building) return { form, error: 'missing required field' };
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+$/.test(values.email)) return { form, error: 'invalid email' };
    return { form, values };
}

async function save(record) {
    const file = `${record.receivedAt.replace(/[:.]/g, '-')}-${record.id}.json`;
    const temporary = path.join(DATA, `${file}.tmp`);
    await writeFile(temporary, JSON.stringify(record, null, 2), { mode: 0o600, flush: true });
    await rename(temporary, path.join(PENDING, file));
}

const shown = (key, value) => CHOICES[key]?.[value] || value;
function email(record) {
    const v = record.values;
    const lines = FIELDS.filter(([key]) => key !== 'message' && v[key]).map(([key, label]) => `${label}: ${shown(key, v[key])}`);
    const received = new Date(record.receivedAt).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' });
    return {
        from: MAIL_FROM,
        to: [MAIL_TO],
        reply_to: v.email,
        subject: `Peña Plaza inquiry: ${v.name} (${shown('building', v.building)})`,
        text: `New leasing inquiry from penaplaza.com\n\n${lines.join('\n')}\n\nMessage:\n${v.message || '(none)'}\n\nReceived ${received} Central, ${record.form === 'leasing-inquiry-es' ? 'Spanish' : 'English'} form.\nReply to this email to answer ${v.name} directly.\n`
    };
}

function portalInquiry({ id, receivedAt, values: v }) {
    return {
        id, receivedAt, name: v.name, email: v.email, phone: v.phone, business: v.business,
        building: shown('building', v.building), request: shown('request', v.request), businessType: v['business-type'],
        spaceNeeded: v.size, timing: v.timing, language: v.language, message: v.message
    };
}

// Email and PlazaPortal are delivered separately, so one being down does not hold up the other.
let sharing = false;
let shareAgain = false;
async function share() {
    if (!PORTAL_URL) return;
    if (sharing) { shareAgain = true; return; }
    sharing = true;
    try {
        do {
            shareAgain = false;
            const accepted = new Set(await readdir(IN_PORTAL));
            // Pending is listed first: an inquiry emailed in between then shows up in both, not in neither.
            const waiting = new Map();
            for (const folder of [PENDING, SENT]) for (const file of await readdir(folder)) if (file.endsWith('.json') && !accepted.has(file)) waiting.set(file, folder);
            if (!waiting.size) continue;
            const token = (await readFile(PORTAL_TOKEN_FILE, 'utf8').catch(() => '')).trim();
            if (!token) { log(`no PlazaPortal token: ${waiting.size} not shared`); return; }
            for (const [file, folder] of [...waiting].sort()) {
                try {
                    const text = await readFile(path.join(folder, file), 'utf8').catch(() => readFile(path.join(SENT, file), 'utf8'));
                    const record = JSON.parse(text);
                    const response = await fetch(PORTAL_URL, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(portalInquiry(record)),
                        redirect: 'error',
                        signal: AbortSignal.timeout(15_000)
                    });
                    if (!response.ok) { log(`PlazaPortal refused ${record.id}: HTTP ${response.status}; will retry`); continue; }
                    await writeFile(path.join(IN_PORTAL, file), '', { mode: 0o600 });
                    log(`shared ${record.id} with PlazaPortal`);
                } catch (error) { log(`PlazaPortal failed for ${file}: ${error.name}; will retry`); }
            }
        } while (shareAgain);
    } catch (error) { log(`PlazaPortal check failed: ${error.message}`); } finally { sharing = false; }
}

let delivering = false;
let again = false;
let waitingForKey = false;
async function deliver() {
    if (delivering) { again = true; return; }
    delivering = true;
    try {
        do {
            again = false;
            const files = (await readdir(PENDING)).filter(file => file.endsWith('.json')).sort();
            if (!files.length) continue;
            // Read every time, so adding or replacing the key needs no restart.
            const key = (await readFile(KEY_FILE, 'utf8').catch(() => '')).trim();
            if (!key) {
                if (!waitingForKey) log(`no Resend key yet: ${files.length} saved, not emailed`);
                waitingForKey = true;
                return;
            }
            waitingForKey = false;
            for (const file of files) {
                try {
                    const record = JSON.parse(await readFile(path.join(PENDING, file), 'utf8'));
                    const response = await fetch(API, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': `inquiry-${record.id}`, 'User-Agent': 'penaplaza-forms/1.0' },
                        body: JSON.stringify(email(record)),
                        signal: AbortSignal.timeout(15_000)
                    });
                    if (!response.ok) { log(`email failed for ${record.id}: HTTP ${response.status}; will retry`); continue; }
                    await rename(path.join(PENDING, file), path.join(SENT, file));
                    log(`emailed ${record.id}`);
                } catch (error) { log(`email failed for ${file}: ${error.name}; will retry`); }
            }
        } while (again);
    } catch (error) { log(`delivery check failed: ${error.message}`); } finally { delivering = false; }
}

async function readBody(request) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY) return null;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

const server = createServer(async (request, response) => {
    const reply = (status, headers = {}) => response.writeHead(status, { 'Cache-Control': 'no-store', ...headers }).end();
    const fail = reason => { log(`rejected: ${reason}`); reply(303, { Location: FAILED, Connection: 'close' }); };
    try {
        if (request.url === '/health') return reply(204);
        if (request.url !== '/api/inquiry') return reply(404);
        if (request.method !== 'POST') return reply(405, { Allow: 'POST' });
        if (request.headers.origin && !ORIGINS.has(request.headers.origin)) return fail('other origin');
        if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers['content-type'] || '')) return fail('content type');
        const body = await readBody(request);
        if (body === null) return fail('too large');
        const { form, values, bot, error } = parse(body);
        if (bot) { log('dropped: honeypot'); return reply(303, { Location: THANKS[form] }); }
        if (error) return fail(error);
        const visitor = request.headers['x-visitor-ip'];
        if ((visitor && limited(`ip:${visitor}`, PER_VISITOR)) || limited('site', PER_SITE)) return fail('rate limit');
        const record = { id: randomUUID(), receivedAt: new Date().toISOString(), form, values };
        await save(record);
        log(`saved ${record.id}`);
        reply(303, { Location: THANKS[form] });
        deliver();
        share();
    } catch (error) {
        log(`error: ${error.message}`);
        if (!response.headersSent) reply(303, { Location: FAILED });
    }
});

await mkdir(PENDING, { recursive: true, mode: 0o700 });
await mkdir(SENT, { recursive: true, mode: 0o700 });
await mkdir(IN_PORTAL, { recursive: true, mode: 0o700 });
server.requestTimeout = 20_000;
server.listen(PORT, () => log(`listening on ${PORT}`));
setInterval(() => {
    const now = Date.now();
    for (const [key, times] of hits) if (times.every(time => now - time >= WINDOW_MS)) hits.delete(key);
    deliver();
    share();
}, RETRY_MS);
deliver();
share();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
