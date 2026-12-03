'use strict';
/**
 * 文本层修复：编码识别、Latin-1 / Windows-1252 乱码还原为 GBK 简体中文、XML 声明纠正。
 * 与 Rust 版 src/textfix.rs 逻辑一一对应，输出应与之一致。
 */
const gbk = require('./gbk');

// CP1252 在 0x80..=0x9F 区间的可打印字符 → 原始字节
const CP1252_HIGH = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84],
  [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
  [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);

/** 仅 0x80..=0xFF 与 CP1252 特殊字符可映射回单字节 */
function byteOf(cp) {
  if (cp >= 0x80 && cp <= 0xff) return cp;
  const b = CP1252_HIGH.get(cp);
  return b === undefined ? null : b;
}

/** 任意 0x00..=0xFF 都可映射（整段回退用） */
function byteOfAny(cp) {
  if (cp <= 0xff) return cp;
  const b = CP1252_HIGH.get(cp);
  return b === undefined ? null : b;
}

const isIdeograph = (cp) =>
  (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff);

const isCjkPunct = (cp) =>
  (cp >= 0x3000 && cp <= 0x303f) ||
  (cp >= 0xff00 && cp <= 0xff65) ||
  cp === 0x00b7 ||
  (cp >= 0x2010 && cp <= 0x201f) ||
  cp === 0x2026;

const isCp1252Extra = (b) => b >= 0x80 && b <= 0x9f;

function newStats() {
  return { pairs: 0, chars: 0, samples: [] };
}

function record(stats, raw, fixed) {
  stats.chars += [...fixed].length;
  if (stats.samples.length < 24 && !stats.samples.some((s) => s[0] === raw)) {
    stats.samples.push([raw, fixed]);
  }
}

/** 整段回退：整份文本 → 单字节 → GBK */
function wholesale(text, stats) {
  const bytes = [];
  for (const ch of text) {
    const b = byteOfAny(ch.codePointAt(0));
    if (b === null) return null;
    bytes.push(b);
  }
  const high = bytes.reduce((n, b) => n + (b >= 0x80 ? 1 : 0), 0);
  if (high < 2) return null;
  const s = gbk.decodeStrict(Buffer.from(bytes));
  if (s === null || s === text) return null;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) return null;
  }
  if (![...s].some((ch) => isIdeograph(ch.codePointAt(0)))) return null;
  stats.pairs += Math.floor(high / 2);
  stats.chars = [...s].filter((ch) => ch.codePointAt(0) > 0x7f).length;
  return s;
}

/** 逐对贪心扫描：只碰 0x80..=0xFF 的字符，不碰已正确的中文 */
function perRun(text, stats) {
  const chars = [...text];
  const out = [];
  let i = 0;
  let runActive = false;
  let rawBuf = '';
  let fixBuf = '';

  const flush = () => {
    if (rawBuf) {
      stats.pairs += Math.floor([...rawBuf].length / 2);
      record(stats, rawBuf, fixBuf);
      rawBuf = '';
      fixBuf = '';
    }
  };

  while (i < chars.length) {
    let advanced = false;
    const b1 = byteOf(chars[i].codePointAt(0));
    if (b1 !== null && b1 >= 0x80 && i + 1 < chars.length) {
      const b2 = byteOf(chars[i + 1].codePointAt(0));
      if (b2 !== null) {
        const asciiTrail = b2 < 0x80;
        const trailOk = (b2 >= 0x40 && b2 <= 0xfe && b2 !== 0x7f) || b2 >= 0x80;
        const bothExtra = isCp1252Extra(b1) && isCp1252Extra(b2);
        if (trailOk && !bothExtra && (!asciiTrail || runActive)) {
          const c = gbk.pairChar(b1, b2);
          if (c !== null) {
            const cp = c.codePointAt(0);
            const bothHigh = b1 >= 0x80 && b2 >= 0x80;
            if (isIdeograph(cp) || (bothHigh && isCjkPunct(cp))) {
              out.push(c);
              rawBuf += chars[i] + chars[i + 1];
              fixBuf += c;
              i += 2;
              advanced = true;
            }
          }
        }
      }
    }
    if (!advanced) {
      flush();
      out.push(chars[i]);
      i += 1;
      runActive = false;
    } else {
      runActive = true;
    }
  }
  flush();
  return out.join('');
}

function fixMojibake(text, stats) {
  const whole = wholesale(text, stats);
  if (whole !== null) return whole;
  return perRun(text, stats);
}

/**
 * 整份文件的字节 → 文本。
 * @returns {{text:string, note:string, nonUtf8:boolean, rawGbk:boolean}}
 */
function decodeInput(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: decodeUtf16le(buf.subarray(2)), note: 'UTF-16LE', nonUtf8: true, rawGbk: false };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    return { text: decodeUtf16le(swapped), note: 'UTF-16BE', nonUtf8: true, rawGbk: false };
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: decodeUtf8Strict(buf.subarray(3)) ?? buf.subarray(3).toString('utf8'), note: 'UTF-8（含 BOM，已去除）', nonUtf8: false, rawGbk: false };
  }
  const utf8 = decodeUtf8Strict(buf);
  if (utf8 !== null) return { text: utf8, note: 'UTF-8', nonUtf8: false, rawGbk: false };

  const g = gbk.decodeStrict(buf);
  if (g !== null && g.trim() !== '') {
    return { text: g, note: 'GBK/GB2312 原始字节', nonUtf8: true, rawGbk: true };
  }
  return { text: buf.toString('utf8'), note: '未知编码（按 UTF-8 容错处理）', nonUtf8: true, rawGbk: false };
}

function decodeUtf8Strict(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

function decodeUtf16le(buf) {
  const copy = Buffer.from(buf);
  return copy.toString('utf16le');
}

/** 把 <?xml ... encoding="xxx"?> 中的编码改写为 UTF-8 */
function forceUtf8Decl(text) {
  const limit = Math.min(text.length, 512);
  const head = text.slice(0, limit);
  const start = head.indexOf('<?xml');
  if (start < 0) return { text, changed: false };
  const endRel = text.indexOf('?>', start);
  if (endRel < 0) return { text, changed: false };
  const decl = text.slice(start, endRel);
  const p = decl.toLowerCase().indexOf('encoding');
  if (p < 0) return { text, changed: false };
  const after = decl.slice(p + 8);
  const q = after.search(/["']/);
  if (q < 0) return { text, changed: false };
  const quote = after[q];
  const valStart = start + p + 8 + q + 1;
  const valEnd = text.indexOf(quote, valStart);
  if (valEnd < 0) return { text, changed: false };
  if (text.slice(valStart, valEnd).toUpperCase() === 'UTF-8') return { text, changed: false };
  return { text: text.slice(0, valStart) + 'UTF-8' + text.slice(valEnd), changed: true };
}

/** 单份 MusicXML 字节 → 修复后的字节 */
function fixXmlBuffer(buf) {
  const stats = newStats();
  const info = decodeInput(buf);
  const text = info.rawGbk ? info.text : fixMojibake(info.text, stats);
  const decl = forceUtf8Decl(text);
  return {
    out: Buffer.from(decl.text, 'utf8'),
    srcEncoding: info.note,
    declFixed: decl.changed,
    stats,
  };
}

module.exports = { fixMojibake, decodeInput, fixXmlBuffer, forceUtf8Decl, newStats };
