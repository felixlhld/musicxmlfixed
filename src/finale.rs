//! Finale 原生文档支持。
//!
//! - `.musx`（Finale 2014+）：ZIP 容器，`score.dat` 是「BSD rand() 密钥流异或」再 gzip 的 EnigmaXML。
//!   密钥流每 0x20000 字节复位、初始状态 0x28006D45（与 denigma 的 ScoreFileCrypter 一致）。
//! - `.mus`（Finale 2012 及更早）：Enigma 二进制，文字是明文 GBK 定长槽位，只做诊断、不写回。

use encoding_rs::GBK;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use std::io::{Read, Write};

use crate::mxl;
use crate::textfix::{fix_mojibake, force_utf8_decl, FixStats};

pub const ENIGMA_MAGIC: &[u8] = b"ENIGMA BINARY FILE";
const SCORE_DAT: &str = "score.dat";

/// Finale 文档加解密（异或密钥流，每 0x20000 字节复位）
pub fn enigma_crypt(buf: &mut [u8]) {
    let mut state: u32 = 0x2800_6D45;
    for (i, b) in buf.iter_mut().enumerate() {
        if i % 0x20000 == 0 {
            state = 0x2800_6D45;
        }
        state = state.wrapping_mul(0x41C6_4E6D).wrapping_add(0x3039);
        let upper = state >> 16;
        let c = (upper + upper / 255) as u8;
        *b ^= c;
    }
}

fn gunzip(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    GzDecoder::new(data)
        .read_to_end(&mut out)
        .map_err(|e| format!("解压 score.dat 失败：{e}"))?;
    Ok(out)
}

fn gzip(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::best());
    enc.write_all(data).map_err(|e| format!("压缩失败：{e}"))?;
    enc.finish().map_err(|e| format!("压缩收尾失败：{e}"))
}

pub fn is_enigma_binary(data: &[u8]) -> bool {
    data.len() > ENIGMA_MAGIC.len() && &data[..ENIGMA_MAGIC.len()] == ENIGMA_MAGIC
}

pub struct MusxResult {
    pub out: Vec<u8>,
    pub changed: bool,
    pub entries_changed: usize,
    pub xml_len: usize,
}

/// .musx：解密 → 解压 → 修文字 → 压缩 → 重新加密 → 重打包
pub fn process_musx(bytes: &[u8]) -> Result<(MusxResult, FixStats), String> {
    let mut entries = mxl::read_entries(bytes).map_err(|_| "不是有效的 .musx（应为 ZIP 容器）".to_string())?;
    let idx = entries
        .iter()
        .position(|e| !e.is_dir && e.name.eq_ignore_ascii_case(SCORE_DAT))
        .ok_or("压缩包内没有 score.dat，可能不是 Finale .musx")?;

    let mut plain = entries[idx].data.clone();
    enigma_crypt(&mut plain);
    if plain.len() < 2 || plain[0] != 0x1f || plain[1] != 0x8b {
        return Err("score.dat 解密失败（Finale 版本未知或文件损坏）".into());
    }
    let xml = gunzip(&plain)?;
    let xml_len = xml.len();
    let text = String::from_utf8(xml).map_err(|_| "score.dat 解出的内容不是 UTF-8 XML".to_string())?;

    let mut stats = FixStats::default();
    let fixed = fix_mojibake(&text, &mut stats);
    let mut changed = 0usize;

    if fixed != text {
        let gz = gzip(fixed.as_bytes())?;
        let mut enc = gz;
        enigma_crypt(&mut enc);
        entries[idx].data = enc;
        changed += 1;
    }

    // NotationMetadata.xml 等纯文本 XML 顺带修；presets 是二进制，跳过
    for (i, e) in entries.iter_mut().enumerate() {
        if i == idx || e.is_dir {
            continue;
        }
        let lower = e.name.to_ascii_lowercase();
        if !(lower.ends_with(".xml") || lower.ends_with(".preset")) || e.data.len() > 8 * 1024 * 1024 {
            continue;
        }
        let head = String::from_utf8_lossy(&e.data[..e.data.len().min(8)]).to_string();
        if !head.trim_start().starts_with('<') {
            continue;
        }
        let before = e.data.clone();
        let mut t = String::from_utf8_lossy(&before).to_string();
        let mut s2 = FixStats::default();
        t = fix_mojibake(&t, &mut s2);
        force_utf8_decl(&mut t);
        let out = t.into_bytes();
        if out != before {
            e.data = out;
            changed += 1;
        }
    }

    let out = if changed > 0 { mxl::write_entries(&entries)? } else { bytes.to_vec() };

    // 自检：新容器必须还能解开、解压，且内容与预期一致
    if changed > 0 {
        let check = mxl::read_entries(&out)?;
        let c = check
            .iter()
            .find(|e| e.name.eq_ignore_ascii_case(SCORE_DAT))
            .ok_or("重打包后丢失 score.dat")?;
        let mut p = c.data.clone();
        enigma_crypt(&mut p);
        let back = gunzip(&p)?;
        if back != fixed.as_bytes() {
            return Err("重打包自检失败：score.dat 回读不一致".into());
        }
    }

    Ok((
        MusxResult {
            out,
            changed: changed > 0,
            entries_changed: changed,
            xml_len,
        },
        stats,
    ))
}

/* ---------------- .mus 诊断 ---------------- */

fn is_hanzi_lead(b: u8) -> bool {
    b >= 0xb0
}
fn is_punct_lead(b: u8) -> bool {
    b >= 0xa1 && b <= 0xa9
}

fn gbk_pair(b1: u8, b2: u8) -> Option<char> {
    let bytes = [b1, b2];
    let (cow, _, had_err) = GBK.decode(&bytes);
    if had_err {
        return None;
    }
    let mut it = cow.chars();
    let c = it.next()?;
    if it.next().is_some() {
        return None;
    }
    Some(c)
}

const OK_ASCII: &str = " :/-.,()&'+!#%";

struct Slot {
    offset: usize,
    len: usize,
    text: String,
}

/// 严格按 GB2312 区间判定一个 NUL 结尾片段是否像人写的文本
fn decode_slot(raw: &[u8]) -> Option<(String, usize)> {
    let mut out = String::new();
    let mut i = 0usize;
    let mut cjk = 0usize;
    while i < raw.len() {
        let b = raw[i];
        if (0x20..=0x7e).contains(&b) {
            let ch = b as char;
            if !ch.is_ascii_alphanumeric() && !OK_ASCII.contains(ch) {
                return None;
            }
            out.push(ch);
            i += 1;
            continue;
        }
        if i + 1 >= raw.len() {
            return None;
        }
        let t = raw[i + 1];
        let hanzi = is_hanzi_lead(b) && (0xa1..=0xfe).contains(&t);
        let punct = is_punct_lead(b) && (0xa1..=0xfe).contains(&t);
        if !hanzi && !punct {
            return None;
        }
        match gbk_pair(b, t) {
            Some(c) => {
                if hanzi {
                    cjk += 1;
                }
                out.push(c);
            }
            None => return None,
        }
        i += 2;
    }
    if cjk * 2 < out.chars().count() {
        return None;
    }
    Some((out, cjk))
}

fn scan_slots(data: &[u8], limit: usize) -> Vec<Slot> {
    let mut found = Vec::new();
    let mut i = 0usize;
    while i < data.len() && found.len() < limit {
        if data[i] == 0 {
            i += 1;
            continue;
        }
        let end = match data[i..].iter().position(|&b| b == 0) {
            Some(p) => i + p,
            None => break,
        };
        let len = end - i;
        let after_prev = i == 0 || data[i - 1] == 0;
        let padded = end + 1 >= data.len() || data[end + 1] == 0;
        if (2..=200).contains(&len) && after_prev && padded {
            if let Some((text, cjk)) = decode_slot(&data[i..end]) {
                if cjk >= 2 {
                    found.push(Slot { offset: i, len, text });
                }
            }
        }
        i = end + 1;
    }
    found
}

fn version_line(data: &[u8]) -> String {
    let hi = data.len().min(0x60);
    let seg = String::from_utf8_lossy(&data[0x20.min(hi)..hi]).to_string();
    let s = seg.split('\u{0}').next().unwrap_or("").trim().to_string();
    if s.is_empty() { "（未标注）".to_string() } else { s }
}

/// .mus：生成诊断报告（不写回原文件）
pub fn process_mus(bytes: &[u8], name: &str) -> Result<(String, usize, usize), String> {
    if !is_enigma_binary(bytes) {
        return Err("不是 Finale 旧版 .mus（缺少 ENIGMA BINARY FILE 头）".into());
    }
    let slots = scan_slots(bytes, 64);
    let mut suspicious = 0usize;
    let mut moj_lines: Vec<String> = Vec::new();
    for s in &slots {
        let moj = s.text.chars().filter(|c| (0x80..=0xff).contains(&(c.clone() as u32))).count();
        if moj >= 2 {
            suspicious += 1;
            let mut st = FixStats::default();
            let fixed = fix_mojibake(&s.text, &mut st);
            moj_lines.push(format!("       ⚠ 这段本身是乱码字符，按 GBK 反向还原应为：{fixed}"));
        } else {
            moj_lines.push(String::new());
        }
    }

    let mut r = String::new();
    let line = |ch: char, n: usize| ch.to_string().repeat(n);
    r.push_str("MusicXML 中文乱码修复 —— .mus 诊断报告\r\n");
    r.push_str(&line('=', 52));
    r.push_str("\r\n\r\n");
    r.push_str(&format!("文件名称：{name}\r\n"));
    r.push_str(&format!("文件大小：{} 字节\r\n", bytes.len()));
    r.push_str(&format!("文档标记：{}\r\n", version_line(bytes)));
    r.push_str("文件格式：Enigma Binary（Finale 2012 及更早的原生文档）\r\n\r\n");
    r.push_str(&format!("一、检测到的中文文本（GBK 明文，共 {} 处）\r\n", slots.len()));
    r.push_str(&line('-', 52));
    r.push_str("\r\n");
    if slots.is_empty() {
        r.push_str("  未找到可识别的中文文本片段。\r\n");
    } else {
        for (i, s) in slots.iter().take(30).enumerate() {
            r.push_str(&format!("  {:>2}. 偏移 0x{:06X}（{} 字节）  {}\r\n", i + 1, s.offset, s.len, s.text));
            if let Some(m) = moj_lines.get(i) {
                if !m.is_empty() {
                    r.push_str(m);
                    r.push_str("\r\n");
                }
            }
        }
        if slots.len() > 30 {
            r.push_str(&format!("  …… 其余 {} 处从略\r\n", slots.len() - 30));
        }
    }
    r.push_str("\r\n二、结论\r\n");
    r.push_str(&line('-', 52));
    r.push_str("\r\n");
    if suspicious == 0 {
        r.push_str("  文件里的中文是完整的 GBK 双字节明文，没有 Latin-1 乱码痕迹。\r\n");
        r.push_str("  也就是说，谱子本身没问题，乱码发生在“打开”这一步：\r\n");
        r.push_str("  Finale 2014 及以后版本读取这种旧文档时，会把这些字节当成\r\n");
        r.push_str("  Latin-1 / CP1252 来解释，于是显示成乱码。改文件里的字节无法让\r\n");
        r.push_str("  新版 Finale 显示中文——它需要的是 Unicode，而 .mus 格式没有。\r\n");
    } else {
        r.push_str(&format!("  发现 {suspicious} 处文本本身存的就是乱码字符，可按上面的对照还原。\r\n"));
        r.push_str("  这种情况需要原地改写字节，属于实验性操作，本工具暂不自动执行。\r\n");
    }
    r.push_str("\r\n三、推荐做法\r\n");
    r.push_str(&line('-', 52));
    r.push_str("\r\n");
    r.push_str("  1. 用 Finale 打开这个 .mus，另存为 .musx（或导出 MusicXML）；\r\n");
    r.push_str("  2. 把得到的 .musx / .musicxml 交给本工具：\r\n");
    r.push_str("       · .musx 会直接修正文档内的文字，存盘后重新在 Finale 里打开即正常；\r\n");
    r.push_str("       · .musicxml 会修正文本节点的编码；\r\n");
    r.push_str("  3. 如果只需要文字本身，可直接从上面第一节的清单里复制。\r\n\r\n");
    r.push_str("说明：.mus 是 MakeMusic 未公开的二进制格式，且 Finale 已于 2024 年停止开发；\r\n");
    r.push_str("      本工具不对其做任何写操作，以免损坏乐谱。\r\n");

    Ok((r, slots.len(), suspicious))
}
