'use strict';
/**
 * 极简 ZIP 读写（只依赖 Node 内置 zlib，无第三方包）。
 * 支持 Stored / Deflate 两种方式；遇到 ZIP64 会明确报错。
 */
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

function findEocd(buf) {
  const start = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

/**
 * @returns {{entries: Array<{name:string, method:number, time:number, date:number, crc:number, data:Buffer, isDir:boolean}>}}
 */
function readZip(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 ZIP/MXL 文件');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 ZIP64 压缩包');

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== SIG_CEN) throw new Error('ZIP 中央目录损坏');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const time = buf.readUInt16LE(p + 12);
    const date = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const nameBuf = buf.subarray(p + 46, p + 46 + nameLen);
    const name = nameBuf.toString((flags & 0x0800) === 0x0800 ? 'utf8' : 'utf8');
    p += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localOff) !== SIG_LOC) throw new Error(`条目 ${name} 的本地头损坏`);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (name.endsWith('/')) data = Buffer.alloc(0);
    else if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`条目 ${name} 使用了不支持的压缩方式（${method}）`);

    if (data.length !== rawSize) throw new Error(`条目 ${name} 解压后长度不符`);
    if (crc32(data) !== crc) throw new Error(`条目 ${name} CRC 校验失败`);

    entries.push({ name, method, time, date, crc, data, isDir: name.endsWith('/') });
  }
  return { entries };
}

/** 重新打包。条目顺序、压缩方式、时间戳尽量保持原样。 */
function writeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const flags = /[^\x00-\x7f]/.test(e.name) ? 0x0800 : 0;
    const isDir = e.isDir || e.name.endsWith('/');
    const data = isDir ? Buffer.alloc(0) : e.data;
    let method = e.method;
    let payload;
    if (isDir || method === 0) {
      method = 0;
      payload = data;
    } else {
      method = 8;
      payload = zlib.deflateRawSync(data, { level: 9 });
    }
    const crc = crc32(data);
    const time = e.time === undefined ? 0 : e.time;
    const date = e.date === undefined ? 0x21 : e.date;

    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(SIG_LOC, 0);
    loc.writeUInt16LE(20, 4);
    loc.writeUInt16LE(flags, 6);
    loc.writeUInt16LE(method, 8);
    loc.writeUInt16LE(time, 10);
    loc.writeUInt16LE(date, 12);
    loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(payload.length, 18);
    loc.writeUInt32LE(data.length, 22);
    loc.writeUInt16LE(nameBuf.length, 26);
    loc.writeUInt16LE(0, 28);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(SIG_CEN, 0);
    cen.writeUInt16LE(0x031e, 4); // made by: unix
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(flags, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(payload.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(0, 38);
    cen.writeUInt32LE(offset, 42);

    locals.push(loc, nameBuf, payload);
    centrals.push(cen, nameBuf);
    offset += loc.length + nameBuf.length + payload.length;
  }

  const cd = Buffer.concat(centrals);
  if (offset > 0xffffffff || cd.length > 0xffffffff || entries.length > 0xfffe) {
    throw new Error('打包结果超出 ZIP 常规限制');
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, cd, eocd]);
}

module.exports = { readZip, writeZip, crc32 };
