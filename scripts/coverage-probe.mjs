import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import inspector from 'node:inspector';
import { dirname, join, relative, resolve } from 'node:path';

function loadSourceMapSync(mapPath) {
  try {
    return JSON.parse(readFileSync(mapPath, 'utf8'));
  } catch {
    return undefined;
  }
}

const covDir = process.env.DSH_E2E_COV_DIR;

if (covDir) {
  mkdirSync(covDir, { recursive: true });
  const session = new inspector.Session();
  try {
    session.connect();
    session.post('Profiler.enable', () => {
      session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true }, () => {
        const dump = () =>
          new Promise((resolveDump) => {
            session.post('Profiler.takePreciseCoverage', (error, result) => {
              if (error || !result) {
                resolveDump('');
                return;
              }
              const file = join(covDir, `dsh-pid-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
              writeFileSync(file, JSON.stringify({ result: result.result }), 'utf8');
              resolveDump(file);
            });
          });
        setInterval(() => {
          void dump();
        }, 15_000).unref();
        const server = http.createServer(async (_request, response) => {
          const file = await dump();
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ file }));
        });
        server.unref();
        server.listen(0, '127.0.0.1', () => {
          const address = server.address();
          if (address && typeof address === 'object') {
            appendFileSync(join(covDir, 'probe-urls.txt'), `http://127.0.0.1:${address.port}/\n`, 'utf8');
          }
        });
      });
    });
  } catch {}
}
void loadSourceMapSync;
void existsSync;
void dirname;
void relative;
void resolve;
