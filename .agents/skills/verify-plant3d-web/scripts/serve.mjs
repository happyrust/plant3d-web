#!/usr/bin/env node
/**
 * verify-plant3d-web 的站点进程：把一份构建产物挂在 127.0.0.1 上，`/api` 与 `/files/` 转发给后端，
 * 和服务器上 nginx 的做法一致（同源 `/api`）。由 `verify.mjs launch` 拉起，不要单独手工启动。
 *
 *   node serve.mjs --dist <构建目录> --port <端口> --backend <后端地址> --run <runId>
 *
 * 另外只多出两个地址，供 doctor / cleanup 认领自己起的实例：
 *   GET  /__verify/instance            → { runId, pid, backend, distDir, startedAt }
 *   POST /__verify/shutdown?run=<id>   → runId 对得上才退出
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';

function readArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    args[argv[i].replace(/^--/, '')] = argv[i + 1];
  }
  return args;
}

const args = readArgs(process.argv.slice(2));
if (!args.dist || !args.port || !args.backend || !args.run) {
  console.error('usage: node serve.mjs --dist <dir> --port <port> --backend <origin> --run <runId>');
  process.exit(2);
}

const distDir = path.resolve(args.dist);
const port = Number(args.port);
const backend = new URL(args.backend);
const backendIsTls = backend.protocol === 'https:';
const backendPort = Number(backend.port || (backendIsTls ? 443 : 80));
const runId = args.run;
const startedAt = new Date().toISOString();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};
// 带扩展名的静态资源找不到就是 404；其余路径（如 /review/3d-view）回落到 SPA 入口，与 nginx 模板同形
const ASSET_EXT = /\.(js|mjs|css|map|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot|wasm|bcmap|icc|pfb|json)$/i;

function isProxied(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/files/');
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function proxy(req, res) {
  const request = (backendIsTls ? https : http).request(
    {
      hostname: backend.hostname,
      port: backendPort,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: backend.host },
    },
    (upstream) => {
      res.writeHead(upstream.statusCode ?? 502, upstream.headers);
      upstream.pipe(res);
    },
  );
  request.on('error', (error) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`verify-plant3d-web proxy error: ${error.message}`);
  });
  req.pipe(request);
}

function sendIndex(res) {
  fs.readFile(path.join(distDir, 'index.html'), (error, buffer) => {
    if (error) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('index.html missing in dist');
      return;
    }
    res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
    res.end(buffer);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');

  if (url.pathname === '/__verify/instance') {
    sendJson(res, 200, { runId, pid: process.pid, backend: backend.origin, distDir, startedAt });
    return;
  }
  if (url.pathname === '/__verify/shutdown') {
    if (req.method !== 'POST' || url.searchParams.get('run') !== runId) {
      sendJson(res, 403, { ok: false, reason: 'run id mismatch' });
      return;
    }
    sendJson(res, 200, { ok: true, runId });
    setTimeout(() => process.exit(0), 100);
    return;
  }
  if (isProxied(url.pathname)) {
    proxy(req, res);
    return;
  }

  let filePath = path.join(distDir, decodeURIComponent(url.pathname));
  if (filePath !== distDir && !filePath.startsWith(distDir + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  fs.stat(filePath, (statError, stat) => {
    if (!statError && stat.isDirectory()) filePath = path.join(filePath, 'index.html');
    fs.readFile(filePath, (readError, buffer) => {
      if (readError) {
        if (ASSET_EXT.test(url.pathname)) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
        sendIndex(res);
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(buffer);
    });
  });
});

// WebSocket 一律原样转给后端（校审现在走轮询，模型任务流仍可能用到 /api/v1/ws）
server.on('upgrade', (req, socket, head) => {
  const connect = backendIsTls
    ? (onReady) => tls.connect({ host: backend.hostname, port: backendPort, servername: backend.hostname }, onReady)
    : (onReady) => net.connect(backendPort, backend.hostname, onReady);
  const upstream = connect(() => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const key = req.rawHeaders[i];
      lines.push(`${key}: ${key.toLowerCase() === 'host' ? backend.host : req.rawHeaders[i + 1]}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.on('error', (error) => {
  console.error(`[verify-serve] ${error.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[verify-serve] run=${runId} pid=${process.pid} ${distDir} -> http://127.0.0.1:${port} (proxy /api, /files -> ${backend.origin})`);
});
