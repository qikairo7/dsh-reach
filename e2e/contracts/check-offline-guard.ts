#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok, runChecks } from '../../scripts/gates-lib.ts';

const COMPILED = import.meta.url.endsWith('.js');
const GUARD = new URL(`../lib/offline-guard${COMPILED ? '.js' : '.ts'}`, import.meta.url).href;
const TSX = import.meta.resolve('tsx');

interface FixtureOutcome {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function runFixture(source: string, timeoutMs = 20_000): FixtureOutcome {
  const dir = mkdtempSync(join(tmpdir(), 'offline-guard-fixture-'));
  const file = join(dir, 'case.mjs');
  writeFileSync(file, source, 'utf8');
  try {
    const args = COMPILED ? ['--import', GUARD, file] : ['--import', TSX, '--import', GUARD, file];
    const result = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: timeoutMs });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      error: result.error,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function expectBlocked(label: string, source: string, channels: readonly string[], markers: readonly string[]): void {
  const outcome = runFixture(source);
  ok(outcome.error === undefined, `${label}: fixture failed to run: ${String(outcome.error)}`);
  ok(outcome.status !== 0, `${label}: blocked fixture must exit non-zero, got ${String(outcome.status)}`);
  for (const channel of channels) {
    ok(
      outcome.stderr.includes(`channel=${channel} code=WEB_OFFLINE_BLOCKED`),
      `${label}: stderr must report channel=${channel} code=WEB_OFFLINE_BLOCKED, got ${JSON.stringify(outcome.stderr)}`,
    );
  }
  for (const marker of markers) {
    ok(outcome.stdout.includes(marker), `${label}: stdout must include ${JSON.stringify(marker)}, got ${JSON.stringify(outcome.stdout)}`);
  }
  ok(!outcome.stdout.includes('UNEXPECTED'), `${label}: a blocked call reached the transport: ${outcome.stdout}`);
}

const HTTP_FIXTURE = `
import http from 'node:http';
import https from 'node:https';
try {
  await fetch('https://example.com/');
  console.log('UNEXPECTED fetch');
} catch (error) {
  console.log('fetch=' + error.code);
}
try {
  http.request({ hostname: 'example.com', port: 80, path: '/' }).end();
  console.log('UNEXPECTED http');
} catch (error) {
  console.log('http=' + error.code);
}
try {
  https.request({ hostname: 'example.com', port: 443, path: '/' }).end();
  console.log('UNEXPECTED https');
} catch (error) {
  console.log('https=' + error.code);
}
`;

const DNS_FIXTURE = `
import dns from 'node:dns';
import { lookup } from 'node:dns/promises';
try {
  await lookup('example.com');
  console.log('UNEXPECTED promise');
} catch (error) {
  console.log('promise=' + error.code);
}
try {
  await lookup('127.0.0.1', { family: 99 });
  console.log('UNEXPECTED invalid');
} catch (error) {
  console.log('invalid=' + error.code);
}
await new Promise((settle) => {
  dns.lookup('example.com', (error, address) => {
    console.log('callback=' + (error && error.code));
    console.log('callbackAddress=' + String(address));
    settle();
  });
});
await new Promise((settle) => {
  dns.lookup('example.com', { all: true }, (error, addresses) => {
    console.log('all=' + (error && error.code));
    console.log('allAddresses=' + String(addresses));
    settle();
  });
});
`;

const SOCKET_FIXTURE = `
import net from 'node:net';
import tls from 'node:tls';
try {
  net.connect({ host: 'example.com', port: 80 }).on('error', () => {});
  console.log('UNEXPECTED net-connect');
} catch (error) {
  console.log('netConnect=' + error.code);
}
try {
  net.createConnection(80, 'example.com').on('error', () => {});
  console.log('UNEXPECTED net-create');
} catch (error) {
  console.log('netCreate=' + error.code);
}
try {
  new net.Socket().connect({ host: 'example.com', port: 80 }).on('error', () => {});
  console.log('UNEXPECTED socket-connect');
} catch (error) {
  console.log('socketConnect=' + error.code);
}
try {
  tls.connect({ host: 'example.com', port: 443 }).on('error', () => {});
  console.log('UNEXPECTED tls');
} catch (error) {
  console.log('tlsConnect=' + error.code);
}
for (const [label, port] of [['plusPort', '+80'], ['spacePort', '80 '], ['newlinePort', '80\\n'], ['hexPort', '0x50']]) {
  try {
    net.connect(port, '192.0.2.1').on('error', () => {});
    console.log('UNEXPECTED ' + label);
  } catch (error) {
    console.log(label + '=' + error.code);
  }
}
try {
  new net.Socket().connect('0x50', '192.0.2.1').on('error', () => {});
  console.log('UNEXPECTED hexSocket');
} catch (error) {
  console.log('hexSocket=' + error.code);
}
`;

const NAMED_ESM_FIXTURE = `
import { request } from 'node:https';
import { connect, createConnection } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { lookup } from 'node:dns';
import { lookup as promisesLookup } from 'node:dns/promises';
try {
  request({ hostname: 'example.com', port: 443, path: '/' }).end();
  console.log('UNEXPECTED named-https');
} catch (error) {
  console.log('namedHttps=' + error.code);
}
try {
  connect({ host: 'example.com', port: 80 }).on('error', () => {});
  console.log('UNEXPECTED named-net');
} catch (error) {
  console.log('namedNetConnect=' + error.code);
}
try {
  createConnection({ host: 'example.com', port: 80 }).on('error', () => {});
  console.log('UNEXPECTED named-create');
} catch (error) {
  console.log('namedNetCreate=' + error.code);
}
try {
  tlsConnect({ host: 'example.com', port: 443 }).on('error', () => {});
  console.log('UNEXPECTED named-tls');
} catch (error) {
  console.log('namedTlsConnect=' + error.code);
}
await new Promise((settle) => {
  lookup('example.com', (error) => {
    console.log('namedDns=' + (error && error.code));
    settle();
  });
});
try {
  await promisesLookup('example.com');
  console.log('UNEXPECTED named-promises');
} catch (error) {
  console.log('namedPromises=' + error.code);
}
`;

const LOOPBACK_FIXTURE = `
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const httpServer = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain' });
  response.end('loopback-ok');
});
await new Promise((settle) => httpServer.listen(0, '127.0.0.1', settle));
const port = httpServer.address().port;

const directFetch = await fetch('http://127.0.0.1:' + port + '/');
if (directFetch.status !== 200 || (await directFetch.text()) !== 'loopback-ok') throw new Error('loopback fetch failed');
const localFetch = await fetch('http://localhost:' + port + '/');
if (localFetch.status !== 200 || (await localFetch.text()) !== 'loopback-ok') throw new Error('localhost fetch failed');

function httpGet(makeRequest) {
  return new Promise((settle, reject) => {
    const request = makeRequest((response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => settle({ status: response.statusCode, body }));
    });
    request.on('error', reject);
    request.end();
  });
}

const byUrl = await httpGet((callback) => http.request('http://127.0.0.1:' + port + '/', callback));
if (byUrl.status !== 200 || byUrl.body !== 'loopback-ok') throw new Error('loopback http.request url failed');
const byOptions = await httpGet((callback) => http.request({ hostname: '127.0.0.1', port, path: '/' }, callback));
if (byOptions.status !== 200 || byOptions.body !== 'loopback-ok') throw new Error('loopback http.request options failed');
const byLocalhost = await httpGet((callback) => http.request({ hostname: 'localhost', port, path: '/' }, callback));
if (byLocalhost.status !== 200 || byLocalhost.body !== 'loopback-ok') throw new Error('localhost http.request failed');

const echoServer = net.createServer((socket) => {
  socket.on('data', (chunk) => socket.write(chunk));
});
await new Promise((settle) => echoServer.listen(0, '127.0.0.1', settle));
const echoPort = echoServer.address().port;

function roundTrip(makeSocket) {
  return new Promise((settle, reject) => {
    const socket = makeSocket();
    let received = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write('ping'));
    socket.on('data', (chunk) => {
      received += chunk;
      if (received === 'ping') {
        socket.end();
        settle(received);
      }
    });
    socket.on('error', reject);
  });
}

if ((await roundTrip(() => net.connect({ host: '127.0.0.1', port: echoPort }))) !== 'ping') throw new Error('net.connect loopback failed');
if ((await roundTrip(() => net.createConnection({ host: 'localhost', port: echoPort }))) !== 'ping') {
  throw new Error('net.createConnection localhost failed');
}
if ((await roundTrip(() => new net.Socket().connect({ host: '127.0.0.1', port: echoPort }))) !== 'ping') {
  throw new Error('Socket.prototype.connect loopback failed');
}

const pipeDir = mkdtempSync(join(tmpdir(), 'offline-guard-pipe-'));
const pipePath = process.platform === 'win32' ? '\\\\\\\\.\\\\pipe\\\\dsh-reach-offline-' + process.pid + '-' + Date.now() : join(pipeDir, 'echo.sock');
const pipeServer = net.createServer((socket) => {
  socket.on('data', (chunk) => socket.write(chunk));
});
await new Promise((settle, reject) => {
  pipeServer.once('error', reject);
  pipeServer.listen(pipePath, settle);
});
try {
  if ((await roundTrip(() => net.createConnection(pipePath))) !== 'ping') throw new Error('pipe string connect failed');
  if ((await roundTrip(() => net.createConnection({ path: pipePath }))) !== 'ping') throw new Error('pipe options connect failed');
  if ((await roundTrip(() => new net.Socket().connect(pipePath))) !== 'ping') throw new Error('pipe socket connect failed');
} finally {
  await new Promise((settle) => pipeServer.close(settle));
  rmSync(pipeDir, { recursive: true, force: true });
}

const lookedUp = await dnsPromises.lookup('127.0.0.1');
if (lookedUp.address !== '127.0.0.1') throw new Error('loopback dns.promises.lookup failed');
const callbackLookedUp = await new Promise((settle, reject) =>
  dns.lookup('localhost', (error, address) => (error ? reject(error) : settle(address))),
);
if (callbackLookedUp !== '127.0.0.1' && callbackLookedUp !== '::1') throw new Error('localhost dns.lookup failed');

httpServer.closeAllConnections();
httpServer.close();
echoServer.close();
console.log('LOOPBACK_OK');
`;

await runChecks(
  [
    [
      'block-http-fetch',
      () => {
        expectBlocked(
          'fetch/http/https',
          HTTP_FIXTURE,
          ['globalThis.fetch', 'http.request', 'https.request'],
          ['fetch=WEB_OFFLINE_BLOCKED', 'http=WEB_OFFLINE_BLOCKED', 'https=WEB_OFFLINE_BLOCKED'],
        );
        return 'fetch, http.request and https.request to external hosts throw WEB_OFFLINE_BLOCKED';
      },
    ],
    [
      'block-dns',
      () => {
        expectBlocked(
          'dns.promises and callback dns.lookup',
          DNS_FIXTURE,
          ['dns.lookup'],
          [
            'promise=WEB_OFFLINE_BLOCKED',
            'invalid=WEB_OFFLINE_BLOCKED',
            'callback=WEB_OFFLINE_BLOCKED',
            'callbackAddress=undefined',
            'all=WEB_OFFLINE_BLOCKED',
            'allAddresses=undefined',
          ],
        );
        return 'dns.promises.lookup and callback dns.lookup block external names and invalid options';
      },
    ],
    [
      'block-net-tls',
      () => {
        expectBlocked(
          'net and tls sockets',
          SOCKET_FIXTURE,
          ['net.connect', 'tls.connect'],
          [
            'netConnect=WEB_OFFLINE_BLOCKED',
            'netCreate=WEB_OFFLINE_BLOCKED',
            'socketConnect=WEB_OFFLINE_BLOCKED',
            'tlsConnect=WEB_OFFLINE_BLOCKED',
            'plusPort=WEB_OFFLINE_BLOCKED',
            'spacePort=WEB_OFFLINE_BLOCKED',
            'newlinePort=WEB_OFFLINE_BLOCKED',
            'hexPort=WEB_OFFLINE_BLOCKED',
            'hexSocket=WEB_OFFLINE_BLOCKED',
          ],
        );
        return 'net.connect, net.createConnection, Socket.prototype.connect and tls.connect block external hosts and non-decimal string ports';
      },
    ],
    [
      'block-named-esm',
      () => {
        expectBlocked(
          'named ESM imports',
          NAMED_ESM_FIXTURE,
          ['https.request', 'net.connect', 'tls.connect', 'dns.lookup'],
          [
            'namedHttps=WEB_OFFLINE_BLOCKED',
            'namedNetConnect=WEB_OFFLINE_BLOCKED',
            'namedNetCreate=WEB_OFFLINE_BLOCKED',
            'namedTlsConnect=WEB_OFFLINE_BLOCKED',
            'namedDns=WEB_OFFLINE_BLOCKED',
            'namedPromises=WEB_OFFLINE_BLOCKED',
          ],
        );
        return 'named ESM exports of http, net, tls and dns stay synchronized with the guard';
      },
    ],
    [
      'allow-loopback-and-pipes',
      () => {
        const outcome = runFixture(LOOPBACK_FIXTURE);
        ok(outcome.error === undefined, `loopback fixture failed to run: ${String(outcome.error)}`);
        ok(
          outcome.status === 0,
          `loopback fixture must exit 0, got ${String(outcome.status)} (stdout: ${outcome.stdout}, stderr: ${outcome.stderr})`,
        );
        ok(outcome.stdout.includes('LOOPBACK_OK'), `loopback fixture did not finish: ${outcome.stdout}`);
        ok(outcome.stderr === '', `loopback fixture must not write guard blocks, got ${JSON.stringify(outcome.stderr)}`);
        return 'loopback fetch, http.request, sockets, localhost DNS, Unix socket and named pipe round trips all pass';
      },
    ],
  ],
  { note: 'colon' },
);
