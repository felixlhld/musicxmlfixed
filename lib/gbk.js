'use strict';
/**
 * GBK 解码（表驱动，不依赖 ICU / 原生模块）
 *
 * data/gbk.bin 由 tools/gen-gbk.mjs 用 V8 的 WHATWG 'gbk' 解码器生成，
 * 语义与 Rust 版 encoding_rs 一致。表项为 Uint16LE，0 表示该双字节无效。
 */
const fs = require('fs');
const path = require('path');

const TRAIL_COUNT = 190; // 0x40-0x7E (63) + 0x80-0xFE (127)
let TABLE = null;

function table() {
  if (TABLE === null) {
    TABLE = fs.readFileSync(path.join(__dirname, '..', 'data', 'gbk.bin'));
  }
  return TABLE;
}

/** 双字节 → 字符；无效返回 null */
function pairChar(b1, b2) {
  if (b1 < 0x81 || b1 > 0xfe) return null;
  let t;
  if (b2 >= 0x40 && b2 <= 0x7e) t = b2 - 0x40;
  else if (b2 >= 0x80 && b2 <= 0xfe) t = 63 + (b2 - 0x80);
  else return null;
  const cp = table().readUInt16LE(((b1 - 0x81) * TRAIL_COUNT + t) * 2);
  return cp === 0 ? null : String.fromCharCode(cp);
}

/**
 * 严格解码整个缓冲区；遇到任何非法序列返回 null（用于判定“整份文件就是 GBK”）。
 */
function decodeStrict(buf) {
  let out = '';
  let i = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      i += 1;
      continue;
    }
    if (i + 1 >= buf.length) return null;
    const c = pairChar(b, buf[i + 1]);
    if (c === null) return null;
    out += c;
    i += 2;
  }
  return out;
}

module.exports = { pairChar, decodeStrict };
