'use strict';
/**
 * Finale 原生文档支持：.musx（2014+，ZIP + 加密 gzip XML）与 .mus（2012 及更早，Enigma 二进制）。
 *
 * 背景：
 *  - .musx 的 score.dat 是「BSD rand() 生成的 XOR 密钥流」加密的 gzip，解压后是 EnigmaXML（UTF-8）。
 *    密钥流每 0x20000 字节复位一次，初始状态 0x28006D45 —— 与 chrisroode/denigma 的 ScoreFileCrypter 一致。
 *  - .mus 是专有二进制，但文字部分是**明文 GBK**、定长槽位；里面的文字通常是对的，
 *    乱码发生在新版 Finale 导入时按 Latin-1/CP1252 解释，所以只能诊断、不能靠改字节解决。
 */
const zlib = require('node:zlib');
const { readZip, writeZip } = require('./zip');
const { fixMojibake, newStats } = require('./textfix');
const gbk = require('./gbk');

const ENIGMA_MAGIC = 'ENIGMA BINARY FILE';
const MUSX_SCORE = 'score.dat';
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);

/** Finale 文档加密/解密：异或密钥流，每 0x20000 字节复位 */
function enigmaCrypt(buf) {
  const out = Buffer.from(buf);
  let state = 0x28006d45 >>> 0;
  for (let i = 0; i < out.length; i++) {
    if (i % 0x20000 === 0) state = 0x28006d45 >>> 0;
    state = (Math.imul(state, 0x41c64e6d) + 0x3039) >>> 0;
    const upper = state >>> 16;
    out[i] ^= (upper + Math.floor(upper / 255)) & 0xff;
  }
  return out;
}

const isEnigmaBinary = (buf) =>
  buf.length > ENIGMA_MAGIC.length && buf.subarray(0, ENIGMA_MAGIC.length).toString('latin1') === ENIGMA_MAGIC;

const isZip = (buf) => buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);

/** gzip 解压，限制最大输出，避免压缩炸弹 */
function gunzipSafe(buf) {
  return zlib.gunzipSync(buf, { maxOutputLength: 512 * 1024 * 1024 });
}

/**
 * 处理 .musx：解密 → 解压 → 修文字 → 压缩 → 重加密 → 重打包
 * @returns {{out:Buffer, changed:boolean, entriesChanged:number, stats:object, srcEncoding:string, detail:string}}
 */
function processMusx(buf) {
  if (!isZip(buf)) throw new Error('不是有效的 .musx（应为 ZIP 容器）');
  const { entries } = readZip(buf);

  const score = entries.find((e) => !e.isDir && e.name.toLowerCase() === MUSX_SCORE);
  if (!score) throw new Error('压缩包内没有 score.dat，可能不是 Finale .musx');

  const decrypted = enigmaCrypt(score.data);
  if (!decrypted.subarray(0, 2).equals(GZIP_MAGIC)) {
    throw new Error('score.dat 解密失败（Finale 版本未知或文件损坏）');
  }

  const xmlBuf = gunzipSafe(decrypted);
  const text = xmlBuf.toString('utf8');
  const stats = newStats();
  const fixedText = fixMojibake(text, stats);
  const textChanged = fixedText !== text;

  let entriesChanged = 0;
  if (textChanged) {
    const regz = zlib.gzipSync(Buffer.from(fixedText, 'utf8'), { level: 9 });
    score.data = enigmaCrypt(regz);
    entriesChanged += 1;
  }

  // NotationMetadata.xml / presets 里的纯文本 XML 也顺手修（presets 是二进制，跳过）
  const { fixXmlBuffer } = require('./textfix');
  for (const e of entries) {
    if (e.isDir || e === score) continue;
    const lower = e.name.toLowerCase();
    if (!/\.(xml|preset)$/.test(lower)) continue;
    if (e.data.length > 8 * 1024 * 1024) continue;
    const head = e.data.subarray(0, 5).toString('latin1');
    if (!/^\s*</.test(head)) continue;
    const r = fixXmlBuffer(e.data);
    if (!r.out.equals(e.data)) {
      e.data = r.out;
      entriesChanged += 1;
    }
  }

  const changed = entriesChanged > 0;
  const out = changed ? writeZip(entries) : buf;

  if (changed) {
    // 自检：新文件必须还能解开、还能解压、XML 头完好
    const check = readZip(out).entries.find((e) => e.name.toLowerCase() === MUSX_SCORE);
    const again = gunzipSafe(enigmaCrypt(check.data)).toString('utf8');
    if (again !== fixedText) throw new Error('重打包自检失败：score.dat 回读不一致');
    if (!again.startsWith('<?xml')) throw new Error('重打包自检失败：score.dat 解出内容不是 XML');
  }

  return {
    out,
    changed,
    entriesChanged,
    stats,
    srcEncoding: 'UTF-8（EnigmaXML，加密容器内）',
    detail: `Finale .musx：解密并解开 score.dat（${(xmlBuf.length / 1024 / 1024).toFixed(1)} MB XML）${changed ? `，改动 ${entriesChanged} 个条目` : ''}`,
    xmlSize: xmlBuf.length,
  };
}

/* ---------------- .mus（Enigma 二进制） ---------------- */

const isMojibakeChar = (cp) => cp >= 0x80 && cp <= 0xff;

// 文本槽位里允许出现的 ASCII：字母、数字、空格与常见标点（其余视为二进制噪声）
const OK_ASCII = /[A-Za-z0-9 :/\-.,()&'+!#%]/;

/**
 * 严格按 GB2312 区间解码：ASCII 可打印 + 一级/二级汉字 + 中文标点，其余一律判为二进制。
 * 乱码字符（Latin-1 补充区）也是用 GB2312 符号区的双字节保存的，所以能被这里识别。
 */
function decodeGb2312(buf) {
  let out = '';
  let i = 0;
  let cjk = 0;
  let badAscii = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b >= 0x20 && b <= 0x7e) {
      const ch = String.fromCharCode(b);
      if (!OK_ASCII.test(ch)) badAscii += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (i + 1 >= buf.length) return null;
    const t = buf[i + 1];
    const isHanzi = b >= 0xb0 && b <= 0xf7 && t >= 0xa1 && t <= 0xfe;
    const isPunct = b >= 0xa1 && b <= 0xa9 && t >= 0xa1 && t <= 0xfe;
    if (!isHanzi && !isPunct) return null;
    const c = gbk.pairChar(b, t);
    if (c === null) return null;
    if (isHanzi) cjk += 1;
    out += c;
    i += 2;
  }
  return { text: out, cjk, badAscii };
}

/** 扫描 NUL 分隔的文本槽位，只保留像人写的那些 */
function scanTextSlots(buf, limit = 64) {
  const found = [];
  let i = 0;
  const n = buf.length;
  while (i < n && found.length < limit) {
    if (buf[i] === 0) {
      i += 1;
      continue;
    }
    const end = buf.indexOf(0, i);
    if (end < 0) break;
    const len = end - i;
    const afterPrev = i === 0 || buf[i - 1] === 0;
    const paddedAfter = end + 1 >= n || buf[end + 1] === 0;
    if (len >= 2 && len <= 200 && afterPrev && paddedAfter) {
      const r = decodeGb2312(buf.subarray(i, end));
      if (r && r.cjk >= 2 && r.badAscii === 0) {
        const chars = [...r.text];
        const ratio = r.cjk / chars.length;
        let moj = 0;
        for (const ch of r.text) if (isMojibakeChar(ch.codePointAt(0))) moj += 1;
        if (ratio >= 0.5) {
          found.push({ offset: i, length: len, text: r.text, cjk: r.cjk, moj });
        }
      }
    }
    i = end + 1;
  }
  return found;
}

function finalVersionLine(buf) {
  const seg = buf.subarray(0x20, 0x60).toString('latin1');
  const s = seg.split('\u0000')[0].trim();
  return s || '（未标注）';
}

/**
 * 处理 .mus：只做诊断，产出文本报告。
 * 理由：.mus 里的中文本身是 GBK 明文，乱码发生在 Finale 新版导入时，改字节无济于事。
 */
function processMus(buf, fileName) {
  if (!isEnigmaBinary(buf)) throw new Error('不是 Finale 旧版 .mus（缺少 ENIGMA BINARY FILE 头）');

  const slots = scanTextSlots(buf);
  const version = finalVersionLine(buf);
  const suspicious = slots.filter((s) => s.moj >= 2);
  const now = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

  const lines = [];
  lines.push('MusicXML 中文乱码修复 —— .mus 诊断报告');
  lines.push('='.repeat(52));
  lines.push('');
  lines.push(`生成时间：${stamp}`);
  lines.push(`文件名称：${fileName || '(未提供)'}`);
  lines.push(`文件大小：${buf.length.toLocaleString('en-US')} 字节`);
  lines.push(`文档标记：${version}`);
  lines.push('文件格式：Enigma Binary（Finale 2012 及更早的原生文档）');
  lines.push('');
  lines.push(`一、检测到的中文文本（GBK 明文，共 ${slots.length} 处）`);
  lines.push('-'.repeat(52));
  if (slots.length === 0) {
    lines.push('  未找到可识别的中文文本片段。');
  } else {
    slots.slice(0, 30).forEach((s, idx) => {
      const off = '0x' + s.offset.toString(16).toUpperCase().padStart(6, '0');
      lines.push(`  ${String(idx + 1).padStart(2)}. 偏移 ${off}（${s.length} 字节）  ${s.text}`);
      if (s.moj >= 2) {
        const fixed = fixMojibake(s.text, newStats());
        lines.push(`       ⚠ 这段文字本身是乱码字符，按 GBK 反向还原应为：${fixed}`);
      }
    });
  }
  if (slots.length > 30) lines.push(`  …… 其余 ${slots.length - 30} 处从略`);
  lines.push('');
  lines.push('二、结论');
  lines.push('-'.repeat(52));
  if (suspicious.length === 0) {
    lines.push('  文件里的中文是完整的 GBK 双字节明文，没有 Latin-1 乱码痕迹。');
    lines.push('  也就是说，谱子本身没问题，乱码发生在“打开”这一步：');
    lines.push('  Finale 2014 及以后版本读取这种旧文档时，会把这些字节当成');
    lines.push('  Latin-1 / CP1252 来解释，于是显示成乱码。改文件里的字节无法让');
    lines.push('  新版 Finale 显示中文——它需要的是 Unicode，而 .mus 格式没有。');
  } else {
    lines.push(`  发现 ${suspicious.length} 处文本本身存的就是乱码字符，可按上面的对照还原。`);
    lines.push('  这种情况需要原地改写字节，属于实验性操作，本工具暂不自动执行。');
  }
  lines.push('');
  lines.push('三、推荐做法');
  lines.push('-'.repeat(52));
  lines.push('  1. 用 Finale 打开这个 .mus，另存为 .musx（或导出 MusicXML）；');
  lines.push('  2. 把得到的 .musx / .musicxml 交给本工具：');
  lines.push('       · .musx 会直接修正文档内的文字，存盘后重新在 Finale 里打开即正常；');
  lines.push('       · .musicxml 会修正文本节点的编码；');
  lines.push('  3. 如果只需要文字本身，可直接从上面第一节的清单里复制。');
  lines.push('');
  lines.push('说明：.mus 是 MakeMusic 未公开的二进制格式，且 Finale 已于 2024 年停止开发；');
  lines.push('      本工具不对其做任何写操作，以免损坏乐谱。');
  lines.push('');

  return {
    out: Buffer.from(lines.join('\r\n'), 'utf8'),
    changed: false,
    entriesChanged: 0,
    stats: { pairs: 0, chars: 0, samples: [] },
    srcEncoding: 'GBK（明文文本槽位）',
    detail: slots.length
      ? `Finale 旧版 .mus：检出 ${slots.length} 处中文文本${suspicious.length ? `，其中 ${suspicious.length} 处为乱码` : '，字符编码本身正确'}`
      : 'Finale 旧版 .mus：未检出中文文本',
    slots,
    report: true,
  };
}

module.exports = { enigmaCrypt, isEnigmaBinary, isZip, processMusx, processMus, scanTextSlots };
