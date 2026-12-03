'use strict';
/**
 * .mxl（压缩 MusicXML）处理：定位主谱、修复包内 XML、按原顺序重新打包。
 */
const { readZip, writeZip } = require('./zip');
const { fixXmlBuffer } = require('./textfix');

const isXmlName = (n) => /\.(xml|musicxml)$/i.test(n);

function attrOf(text, attr) {
  const p = text.indexOf(attr);
  if (p < 0) return null;
  const rest = text.slice(p + attr.length);
  const m = rest.match(/["']/);
  if (!m) return null;
  const quote = m[0];
  const q = rest.indexOf(quote);
  const end = rest.indexOf(quote, q + 1);
  if (end < 0) return null;
  return rest.slice(q + 1, end);
}

/** 依据 META-INF/container.xml 定位 rootfile，失败时按内容兜底 */
function findRootfile(entries) {
  const container = entries.find((e) => e.name.toLowerCase() === 'meta-inf/container.xml');
  if (container) {
    const text = container.data.toString('utf8');
    const p = attrOf(text, 'full-path');
    if (p && entries.some((e) => e.name === p)) return p;
  }
  for (const e of entries) {
    if (e.isDir || !isXmlName(e.name)) continue;
    if (e.name.toLowerCase().endsWith('meta-inf/container.xml')) continue;
    const head = e.data.subarray(0, Math.min(4096, e.data.length)).toString('latin1').toLowerCase();
    if (head.includes('<score-partwise') || head.includes('<score-timewise')) return e.name;
  }
  return null;
}

function mergeStats(into, from) {
  into.pairs += from.pairs;
  into.chars += from.chars;
  for (const s of from.samples) {
    if (into.samples.length >= 24) break;
    if (!into.samples.some((x) => x[0] === s[0])) into.samples.push(s);
  }
}

/**
 * @param {Buffer} buf
 * @returns {{out: Buffer, rootName: string, changedEntries: number, srcEncoding: string, declFixed: boolean, stats: object}}
 */
function processMxl(buf) {
  const { entries } = readZip(buf);
  const root = findRootfile(entries);
  if (!root) throw new Error('压缩包内未找到 MusicXML 主文件（META-INF/container.xml）');

  const stats = { pairs: 0, chars: 0, samples: [] };
  let srcEncoding = '-';
  let declFixed = false;
  let changedEntries = 0;

  for (const e of entries) {
    if (e.isDir || !isXmlName(e.name)) continue;
    const r = fixXmlBuffer(e.data);
    mergeStats(stats, r.stats);
    if (!r.out.equals(e.data)) {
      changedEntries += 1;
      e.data = r.out;
    }
    if (e.name === root) {
      srcEncoding = r.srcEncoding;
      declFixed = r.declFixed;
    }
  }

  const changed = changedEntries > 0;
  return {
    out: changed ? writeZip(entries) : buf,
    rootName: root,
    changedEntries,
    srcEncoding,
    declFixed,
    stats,
    changed,
  };
}

module.exports = { processMxl, findRootfile };
