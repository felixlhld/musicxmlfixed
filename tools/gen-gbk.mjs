// 生成 GBK 双字节 → Unicode 映射表 data/gbk.bin
// 使用 V8 内置的 WHATWG 'gbk' 解码器生成，语义与 Rust 版 encoding_rs 完全一致，
// 生成后运行期不再依赖 ICU。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dec = new TextDecoder('gbk', { fatal: true });

const TRAIL_COUNT = 190;
const buf = Buffer.alloc(126 * TRAIL_COUNT * 2);
let mapped = 0;

for (let lead = 0x81; lead <= 0xfe; lead++) {
  for (let t = 0; t < TRAIL_COUNT; t++) {
    const trail = t < 63 ? 0x40 + t : 0x80 + (t - 63);
    const idx = (lead - 0x81) * TRAIL_COUNT + t;
    let cp = 0;
    try {
      const s = dec.decode(Buffer.from([lead, trail]));
      if (s.length === 1) {
        cp = s.codePointAt(0);
        if (cp > 0xffff) cp = 0; // 双字节不会产生增补平面字符
      }
    } catch { cp = 0; }
    if (cp) mapped++;
    buf.writeUInt16LE(cp, idx * 2);
  }
}

const out = join(here, '..', 'data', 'gbk.bin');
writeFileSync(out, buf);
console.log(`写出 ${out}，${buf.length} 字节，有效映射 ${mapped} / ${126 * TRAIL_COUNT}`);

// 自检
const at = (lead, trail) => buf.readUInt16LE(((lead - 0x81) * TRAIL_COUNT + (trail <= 0x7e ? trail - 0x40 : 63 + trail - 0x80)) * 2);
const chk = [
  [0xb2, 0xe0, '侧'], [0xb6, 0xfa, '耳'], [0xc7, 0xe3, '倾'], [0xcc, 0xfd, '听'],
  [0xa3, 0xba, '：'], [0xa3, 0xa8, '（'], [0xa3, 0xa9, '）'], [0xb0, 0xa1, '啊'],
];
for (const [l, t, want] of chk) {
  const got = String.fromCharCode(at(l, t));
  console.log(`${l.toString(16)} ${t.toString(16)} → ${got} ${got === want ? 'ok' : 'MISMATCH want ' + want}`);
}
