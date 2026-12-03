'use strict';
/**
 * MusicXML 中文乱码修复 —— 网页版（零依赖，只用 Node 内置模块）
 *
 * 启动：node server.js
 * 环境变量：PORT（默认 5171）、HOST（默认 0.0.0.0）、MAX_MB（单文件上限，默认 80）
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fixXmlBuffer } = require('./lib/textfix');
const { processMxl } = require('./lib/mxl');
const { processMusx, processMus } = require('./lib/finale');

const VERSION = require('./package.json').version;
const PORT = Number(process.env.PORT || 5171);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BYTES = Number(process.env.MAX_MB || 80) * 1024 * 1024;
const TTL_MS = 30 * 60 * 1000;
const MAX_RESULTS = 60;

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/** 结果暂存区：id → {buf, outName, mime, at} */
const results = new Map();

function putResult(buf, outName, mime) {
  const id = crypto.randomBytes(16).toString('hex');
  results.set(id, { buf, outName, mime, at: Date.now() });
  while (results.size > MAX_RESULTS) {
    results.delete(results.keys().next().value);
  }
  return id;
}

setInterval(() => {
  const now = Date.now();
  for (const [id, r] of results) if (now - r.at > TTL_MS) results.delete(id);
}, 5 * 60 * 1000).unref();

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error(`文件超过 ${Math.round(limit / 1024 / 1024)} MB 上限`), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** 只取文件名本身，去掉路径、控制字符与可疑符号 */
function safeName(raw) {
  let name = String(raw || 'upload.musicxml');
  name = name.replace(/\\/g, '/').split('/').pop() || 'upload.musicxml';
  name = name.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim();
  if (!name) name = 'upload.musicxml';
  if (name.length > 120) {
    const ext = path.extname(name);
    name = name.slice(0, 120 - ext.length) + ext;
  }
  return name;
}

function contentDisposition(name) {
  // 老客户端只认 filename，中文字符会被丢掉；现代浏览器用 filename*（RFC 5987）
  let ascii = name.replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '').trim();
  ascii = ascii.replace(/^[_\-\s]+|[_\-\s]+$/g, '');
  if (!/[A-Za-z0-9]/.test(ascii)) ascii = 'fixed' + (path.extname(name) || '.musicxml');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function convert(buf, name) {
  const ext = path.extname(name).toLowerCase();
  const base = path.basename(name, path.extname(name));
  const started = Date.now();

  if (ext === '.musx') {
    const r = processMusx(buf);
    return {
      kind: 'musx',
      outName: r.changed ? `${base}_fixed.musx` : name,
      mime: 'application/vnd.makemusic.notation',
      out: r.out,
      changed: r.changed,
      report: !!r.report,
      srcEncoding: r.srcEncoding,
      declFixed: false,
      pairs: r.stats.pairs,
      chars: r.stats.chars,
      samples: r.stats.samples,
      detail: r.detail,
      ms: Date.now() - started,
    };
  }

  if (ext === '.mus') {
    const r = processMus(buf, name);
    return {
      kind: 'mus',
      outName: `${base}_诊断.txt`,
      mime: 'text/plain; charset=utf-8',
      out: r.out,
      changed: false,
      report: true,
      srcEncoding: r.srcEncoding,
      declFixed: false,
      pairs: 0,
      chars: 0,
      samples: [],
      detail: r.detail,
      ms: Date.now() - started,
    };
  }

  if (ext === '.mxl') {
    const r = processMxl(buf);
    return {
      kind: 'mxl',
      outName: `${base}_fixed.mxl`,
      mime: 'application/vnd.recordare.musicxml',
      out: r.out,
      changed: r.changed,
      srcEncoding: r.srcEncoding,
      declFixed: r.declFixed,
      pairs: r.stats.pairs,
      chars: r.stats.chars,
      samples: r.stats.samples,
      detail: `主文件 ${r.rootName}，改动 ${r.changedEntries} 个 XML 条目`,
      ms: Date.now() - started,
    };
  }

  const r = fixXmlBuffer(buf);
  return {
    kind: 'xml',
    outName: `${base}_fixed${ext || '.musicxml'}`,
    mime: 'application/vnd.recordare.musicxml+xml',
    out: r.out,
    changed: !r.out.equals(buf),
    srcEncoding: r.srcEncoding,
    declFixed: r.declFixed,
    pairs: r.stats.pairs,
    chars: r.stats.chars,
    samples: r.stats.samples,
    detail: '',
    ms: Date.now() - started,
  };
}

async function handleConvert(req, res, url) {
  const rawName = url.searchParams.get('name') || req.headers['x-filename'] || '';
  const name = safeName(decodeURIComponent(rawName));
  const ext = path.extname(name).toLowerCase();
  if (!['.musicxml', '.xml', '.mxl', '.musx', '.mus'].includes(ext)) {
    return json(res, 415, { ok: false, error: '只支持 .musicxml / .xml / .mxl / .musx / .mus 文件' });
  }

  let buf;
  try {
    buf = await readBody(req, MAX_BYTES);
  } catch (e) {
    return json(res, e.code || 400, { ok: false, error: e.message });
  }
  if (!buf.length) return json(res, 400, { ok: false, error: '文件为空' });

  try {
    const r = convert(buf, name);
    const id = putResult(r.out, r.outName, r.mime);
    return json(res, 200, {
      ok: true,
      id,
      filename: name,
      outName: r.outName,
      kind: r.kind,
      changed: r.changed,
      report: !!r.report,
      srcEncoding: r.srcEncoding,
      declFixed: r.declFixed,
      pairs: r.pairs,
      chars: r.chars,
      samples: r.samples,
      detail: r.detail,
      sizeIn: buf.length,
      sizeOut: r.out.length,
      ms: r.ms,
      downloadUrl: `api/download?id=${id}`,
    });
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    return json(res, 400, { ok: false, error: `转换失败：${msg}` });
  }
}

function handleDownload(req, res, url) {
  const id = url.searchParams.get('id') || '';
  const r = results.get(id);
  if (!r) return json(res, 404, { ok: false, error: '下载已过期，请重新转换' });
  res.writeHead(200, {
    'Content-Type': r.mime || 'application/octet-stream',
    'Content-Length': r.buf.length,
    'Content-Disposition': contentDisposition(r.outName),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(r.buf);
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.replace(/\/+$/, '') || '/';

  try {
    if (p === '/api/health') {
      return json(res, 200, { ok: true, version: VERSION, node: process.version, uptime: Math.round(process.uptime()) });
    }
    if (p === '/api/convert') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: '请使用 POST' });
      return await handleConvert(req, res, url);
    }
    if (p === '/api/download') return handleDownload(req, res, url);
    if (p.startsWith('/api/')) return json(res, 404, { ok: false, error: '接口不存在' });
    return serveStatic(req, res, url);
  } catch (e) {
    console.error('[error]', e);
    if (!res.headersSent) json(res, 500, { ok: false, error: '服务器内部错误' });
  }
});

server.headersTimeout = 120000;
server.requestTimeout = 300000;

server.listen(PORT, HOST, () => {
  console.log(`MusicXML 中文乱码修复 v${VERSION}`);
  console.log(`  监听: http://${HOST}:${PORT}`);
  console.log(`  单文件上限: ${Math.round(MAX_BYTES / 1024 / 1024)} MB，结果保留 30 分钟`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`\n收到 ${sig}，正在关闭…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
