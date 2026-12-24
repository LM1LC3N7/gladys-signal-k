// The HTTP exchanges against the fake servers of the kit (loopback).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import { SignalKClient } from '../src/client.js';
import { exchange, parseDate, parseJson, parseRetryAfter } from '../src/http.js';
import { certs } from './kit/certs.mjs';
import { httpServer, httpsServer, impostorServer, reply } from './kit/http.mjs';
import { TOKEN } from './helpers/app.js';

const SELF = 'GET /signalk/v1/api/vessels/self';
const JSON_TYPE = { 'Content-Type': 'application/json' };
const at = (server, scheme = 'http') => ({ scheme, host: '127.0.0.1', port: server.port });
const client = (server, options = {}) =>
  new SignalKClient({ address: at(server), token: TOKEN, ...options });

async function start(t, routes, options) {
  const server = await httpServer({ routes, ...options });
  t.after(() => server.close());
  return server;
}
const kind =
  (expected, extra = {}) =>
  (err) => {
    assert.equal(err.kind, expected, `${err.kind}: ${err.message}`);
    for (const [key, value] of Object.entries(extra)) assert.equal(err[key], value, key);
    assert.ok(!`${err.message}${err.stack}`.includes(TOKEN));
    return true;
  };

test('discovery: without the token; another program is told apart', async (t) => {
  const routes = {
    'GET /signalk': { endpoints: { v1: { version: '1.7.0' } }, server: { version: '2.38.0' } },
  };
  const server = await start(t, routes);
  assert.deepEqual(await client(server).discover(), { version: '2.38.0' });
  assert.equal(server.requests[0].headers.authorization, undefined);
  for (const answer of [{ hello: 1 }, reply(200, '<html>'), reply(404, 'no')]) {
    server.routes['GET /signalk'] = answer;
    await assert.rejects(client(server).discover(), kind('not_signalk'));
  }
  for (const status of [401, 403]) {
    server.routes['GET /signalk'] = reply(status, 'no');
    await assert.rejects(client(server).discover(), kind('proxy', { status }));
  }
  server.routes['GET /signalk'] = reply(503, '', { 'Retry-After': '120' });
  await assert.rejects(client(server).discover(), kind('unavailable', { retryAfter: 120_000 }));
});

test('the vessel: token sent, clock of the server from its Date header', async (t) => {
  const date = 'Wed, 23 Dec 2026 20:35:33 GMT';
  const server = await start(t, {
    [SELF]: () => reply(200, '{"uuid":"u"}', { ...JSON_TYPE, Date: date }),
  });
  const { tree, serverNow } = await client(server).readSelf();
  assert.deepEqual(tree, { uuid: 'u' });
  assert.equal(serverNow, Date.UTC(2026, 11, 23, 20, 35, 33));
  assert.equal(server.requests[0].headers.authorization, `Bearer ${TOKEN}`);
  await client(server, { token: null }).readSelf();
  assert.equal(server.requests[1].headers.authorization, undefined);
});

test('the errors of the vessel route, whatever the type of the body', async (t) => {
  const server = await start(t, {});
  for (const [answer, expected, extra] of [
    [reply(401, '<html>'), 'unauthorized', { status: 401 }],
    [reply(403, '{}'), 'unauthorized', { status: 403 }],
    [reply(429, '', { 'Retry-After': '7' }), 'rate_limited', { retryAfter: 7000 }],
    [reply(500, 'x'), 'unavailable', { retryAfter: undefined }],
    [reply(418, 'x'), 'http', { status: 418 }],
    [reply(204, ''), 'bad_response'],
    [reply(200, 'not json', JSON_TYPE), 'bad_response'],
    [reply(200, '{"uuid":', JSON_TYPE), 'bad_response'],
    [reply(200, '[]', JSON_TYPE), 'bad_response'],
    [reply(200, '"401"', JSON_TYPE), 'bad_response'],
    ['drop', 'network', { maySent: true }],
  ]) {
    server.routes[SELF] = answer;
    await assert.rejects(client(server).readSelf(), kind(expected, extra));
  }
});

test('does the server refuse a reading without a token?', async (t) => {
  const server = await start(t, {});
  for (const [answer, refuses] of [
    [reply(401, ''), true],
    [reply(200, '{"uuid":"u"}', JSON_TYPE), false],
    [reply(404, ''), false],
  ]) {
    server.routes[SELF] = answer;
    assert.equal(await client(server).refusesAnonymous(), refuses);
    assert.equal(server.requests.at(-1).headers.authorization, undefined);
  }
  server.routes[SELF] = reply(503, '');
  await assert.rejects(client(server).refusesAnonymous(), kind('unavailable'));
  server.routes[SELF] = 'silent';
  const since = performance.now();
  await assert.rejects(client(server).refusesAnonymous(80), kind('timeout'));
  assert.ok(performance.now() - since < 5000);
});

test('a redirect is never followed, the token stays here', async (t) => {
  const other = await start(t, {});
  const server = await start(t, {
    [SELF]: reply(302, '', { Location: `http://127.0.0.1:${other.port}/signalk` }),
  });
  await assert.rejects(client(server).readSelf(), kind('redirect'));
  assert.equal(other.requests.length, 0);
});

test('bounds: duration, size, abort', async (t) => {
  const server = await start(t, { [SELF]: 'silent', 'GET /big': reply(200, 'x'.repeat(5000)) });
  const options = { timeout: 80, maxBytes: 1000 };
  await assert.rejects(
    exchange(at(server), '/signalk/v1/api/vessels/self', options),
    kind('timeout'),
  );
  await assert.rejects(
    exchange(at(server), '/big', { timeout: 5000, maxBytes: 1000 }),
    kind('size'),
  );
  const controller = new AbortController();
  const pending = client(server, { signal: controller.signal }).readSelf();
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, kind('aborted'));
  await assert.rejects(
    client(server, { signal: controller.signal }).readSelf(),
    kind('aborted', { maySent: false }),
  );
});

test('an answer cut in the middle is an error, never a value', async (t) => {
  const raw = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n{"uuid":"u"}');
    });
  });
  await new Promise((resolve) => raw.listen(0, '127.0.0.1', resolve));
  t.after(() => raw.close());
  await assert.rejects(client(raw.address()).readSelf(), kind('network', { maySent: true }));
});

test('nothing sent when the server is not there', async () => {
  const raw = net.createServer();
  await new Promise((resolve) => raw.listen(0, '127.0.0.1', resolve));
  const { port } = raw.address();
  await new Promise((resolve) => raw.close(resolve));
  await assert.rejects(
    client({ port }).put('a.state', 1, 1000),
    kind('network', { maySent: false }),
  );
});

test('HTTPS: an unknown certificate gets nothing; its fingerprint opens it', async (t) => {
  const server = await httpsServer({ routes: { [SELF]: { uuid: 'u' } } });
  t.after(() => server.close());
  const seen = new X509Certificate(certs.device.cert).fingerprint256;
  const secure = (fingerprint) => client(server, { address: at(server, 'https'), fingerprint });
  await assert.rejects(
    secure(null).readSelf(),
    kind('certificate', { fingerprint: seen, maySent: false }),
  );
  assert.equal(server.requests.length, 0);
  assert.deepEqual((await secure(seen).readSelf()).tree, { uuid: 'u' });
  const wrong = new X509Certificate(certs.impostor.cert).fingerprint256;
  await assert.rejects(secure(wrong).readSelf(), kind('certificate', { fingerprint: seen }));
  assert.equal(server.requests.length, 1);
});

test('HTTPS: an impostor receives not one byte, its forged answer is not read', async (t) => {
  const impostor = await impostorServer({ body: '{"uuid":"forged"}' });
  t.after(() => impostor.close());
  const fingerprint = new X509Certificate(certs.device.cert).fingerprint256;
  const c = client(impostor, { address: at(impostor, 'https'), fingerprint });
  await assert.rejects(c.readSelf(), kind('certificate', { maySent: false }));
  await assert.rejects(c.put('a.state', 1, 1000), kind('certificate'));
  assert.equal(impostor.received, 0);
});

test('PUT: the value typed as given, one request, the inner code read', async (t) => {
  const path = 'PUT /signalk/v1/api/vessels/self/electrical/switches/bank/10/1/state';
  const server = await start(t, { [path]: reply(202, '{"state":"PENDING"}', JSON_TYPE) });
  const put = (signal) =>
    client(server).put('electrical.switches.bank.10.1.state', 1, 1000, signal);
  assert.deepEqual(await put(), { done: false });
  assert.equal(server.requests.length, 1);
  assert.equal(String(server.requests[0].body), '{"value":1}');
  for (const [answer, status] of [
    [reply(403, ''), 403],
    [reply(405, ''), 405],
    [reply(200, '{"state":"COMPLETED","statusCode":502}', JSON_TYPE), 502],
    [reply(200, '{"state":"COMPLETED","statusCode":400}', JSON_TYPE), 400],
  ]) {
    server.routes[path] = answer;
    await assert.rejects(
      client(server).put('electrical.switches.bank.10.1.state', 1, 1000),
      (err) => err.status === status,
    );
  }
  server.routes[path] = reply(200, '{"state":"COMPLETED","statusCode":200}', JSON_TYPE);
  assert.deepEqual(await put(), { done: true });
  server.routes[path] = 'silent';
  const controller = new AbortController();
  const pending = put(controller.signal);
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, kind('aborted'));
});

test('access request: no token sent, only a path of ours is polled', async (t) => {
  const post = 'POST /signalk/v1/access/requests';
  const href = '/signalk/v1/requests/11111111-aaaa';
  const server = await start(t, {
    [post]: reply(202, JSON.stringify({ state: 'PENDING', href }), JSON_TYPE),
  });
  const c = client(server);
  const request = { clientId: 'id', description: 'Gladys Assistant', permissions: 'readonly' };
  assert.deepEqual(await c.requestAccess(request), { href });
  assert.equal(server.requests[0].headers.authorization, undefined);
  assert.deepEqual(JSON.parse(String(server.requests[0].body)), request);
  for (const bad of [
    'http://evil.example/x',
    '//evil.example',
    '/signalk/v1/requests/../../x',
    12,
  ]) {
    server.routes[post] = reply(202, JSON.stringify({ href: bad }), JSON_TYPE);
    await assert.rejects(c.requestAccess(request), kind('bad_response'), String(bad));
  }
  const poll = async (data) => {
    server.routes[`GET ${href}`] = data;
    return c.pollAccess(href);
  };
  const done = (accessRequest) => ({ state: 'COMPLETED', statusCode: 200, accessRequest });
  assert.deepEqual(await poll({ state: 'PENDING' }), { state: 'pending' });
  assert.deepEqual(await poll(done({ permission: 'DENIED' })), { state: 'denied' });
  assert.deepEqual(await poll(done({ permission: 'APPROVED', token: TOKEN })), {
    state: 'approved',
    token: TOKEN,
  });
  assert.deepEqual(await poll(done({ permission: 'APPROVED', token: 'a\nb' })), {
    state: 'denied',
  });
  await assert.rejects(poll({ hello: 1 }), kind('bad_response'));
  assert.equal(server.requests.at(-1).headers.authorization, undefined);
});

test('small readers: Retry-After, dates, JSON', () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(parseRetryAfter('30', now), 30_000);
  assert.equal(parseRetryAfter('Thu, 01 Jan 2026 00:01:00 GMT', now), 60_000);
  assert.equal(parseRetryAfter('Wed, 31 Dec 2025 00:00:00 GMT', now), 0);
  for (const bad of ['', 'soon', '-5', '1e3', undefined])
    assert.equal(parseRetryAfter(bad, now), undefined);
  assert.equal(parseDate('12'), undefined);
  assert.equal(parseJson('{"a":1,"__proto__":{"b":2}}').b, undefined);
  assert.equal(parseJson('{'), undefined);
});
