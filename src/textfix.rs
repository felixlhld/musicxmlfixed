//! 文本层修复：编码识别、ISO-8859-1/Latin-1/CP1252 乱码还原为 GBK 简体中文、XML 声明纠正。
//!
//! 核心思路与判定条件见 `fix_mojibake`：把「0x80..=0xFF 范围内可映射回单字节的字符」
//! 重新组装成字节流，再按 GBK 双字节规则逐对解码。因为 ASCII 在 GBK 中是自映射的，
//! 所以夹在乱码中间、恰好落在 GBK 尾字节区间（0x40..=0x7E）的 ASCII 也能被正确吞掉，
//! 这是逐对贪心扫描（而不是整段 decode）的原因。

use encoding_rs::{GBK, UTF_16BE, UTF_16LE};

/// CP1252 在 0x80..=0x9F 区间的可打印字符 → 原始字节。
/// 当文件曾被 Windows-1252 解码时，这些字符会出现在乱码里。
const CP1252_HIGH: &[(char, u8)] = &[
    ('\u{20AC}', 0x80),
    ('\u{201A}', 0x82),
    ('\u{0192}', 0x83),
    ('\u{201E}', 0x84),
    ('\u{2026}', 0x85),
    ('\u{2020}', 0x86),
    ('\u{2021}', 0x87),
    ('\u{02C6}', 0x88),
    ('\u{2030}', 0x89),
    ('\u{0160}', 0x8A),
    ('\u{2039}', 0x8B),
    ('\u{0152}', 0x8C),
    ('\u{017D}', 0x8E),
    ('\u{2018}', 0x91),
    ('\u{2019}', 0x92),
    ('\u{201C}', 0x93),
    ('\u{201D}', 0x94),
    ('\u{2022}', 0x95),
    ('\u{2013}', 0x96),
    ('\u{2014}', 0x97),
    ('\u{02DC}', 0x98),
    ('\u{2122}', 0x99),
    ('\u{0161}', 0x9A),
    ('\u{203A}', 0x9B),
    ('\u{0153}', 0x9C),
    ('\u{017E}', 0x9E),
    ('\u{0178}', 0x9F),
];

/// 把单个字符映射回「它被误解码前」的那一个字节（仅限 0x80..=0xFF 与 CP1252 特殊字符）。
fn byte_of(c: char) -> Option<u8> {
    let u = c as u32;
    if (0x80..=0xFF).contains(&u) {
        return Some(u as u8);
    }
    CP1252_HIGH.iter().find(|(ch, _)| *ch == c).map(|(_, b)| *b)
}

/// 整段回退用：任意 0x00..=0xFF 的字符都能映射回单字节。
fn byte_of_any(c: char) -> Option<u8> {
    let u = c as u32;
    if u <= 0xFF {
        return Some(u as u8);
    }
    CP1252_HIGH.iter().find(|(ch, _)| *ch == c).map(|(_, b)| *b)
}


/// 0x80..=0x9F：只可能来自 CP1252 的字符（GBK 里不会单独出现）
fn is_cp1252_extra(b: u8) -> bool {
    (0x80..=0x9F).contains(&b)
}

fn is_ideograph(c: char) -> bool {
    let u = c as u32;
    (0x3400..=0x4DBF).contains(&u) || (0x4E00..=0x9FFF).contains(&u) || (0xF900..=0xFAFF).contains(&u)
}

fn is_cjk_punct(c: char) -> bool {
    let u = c as u32;
    (0x3000..=0x303F).contains(&u)      // 、。「」等
        || (0xFF00..=0xFF65).contains(&u) // 全角标点/字母/数字
        || u == 0x00B7                     // ·
        || (0x2010..=0x201F).contains(&u) // –—‘’“”
        || u == 0x2026                     // …
}

/// 用 GBK 解一个双字节，要求恰好得到 1 个字符。
fn gbk_pair(b1: u8, b2: u8) -> Option<char> {
    let bytes = [b1, b2];
    let (cow, _, had_errors) = GBK.decode(&bytes);
    if had_errors {
        return None;
    }
    let mut it = cow.chars();
    let c = it.next()?;
    if it.next().is_some() {
        return None;
    }
    Some(c)
}

#[derive(Default, Clone)]
pub struct FixStats {
    /// 成功还原的双字节个数（≈ 还原出的汉字数）
    pub pairs: usize,
    /// 还原出来的汉字/中文标点总数
    pub chars: usize,
    /// 去重后的「乱码 → 正确」样例，便于 -v 展示
    pub samples: Vec<(String, String)>,
}

impl FixStats {
    fn record(&mut self, raw: &str, fixed: &str) {
        self.chars += fixed.chars().count();
        if self.samples.len() < 40 && !self.samples.iter().any(|(r, _)| r == raw) {
            self.samples.push((raw.to_string(), fixed.to_string()));
        }
    }
}

/// 主修复函数。
///
/// 先用「整段回退」策略：如果整份文本都能映射回单字节（说明没有任何已是正确 UTF-8 的中文），
/// 就直接把整段字节交给 GBK 解码，一次到位，连尾字节落在 0x40..=0x7E 的生僻字也能还原；
/// 否则退化为逐对贪心扫描，只处理真正的乱码片段，不碰已正确的中文。
pub fn fix_mojibake(input: &str, stats: &mut FixStats) -> String {
    if let Some(s) = wholesale(input, stats) {
        return s;
    }
    per_run(input, stats)
}

/// 整段回退：整份文本 → Latin-1 字节 → GBK。
fn wholesale(input: &str, stats: &mut FixStats) -> Option<String> {
    let mut bytes = Vec::with_capacity(input.len());
    for c in input.chars() {
        bytes.push(byte_of_any(c)?);
    }
    let high = bytes.iter().filter(|b| **b >= 0x80).count();
    if high < 2 {
        return None;
    }
    let (cow, _, had_errors) = GBK.decode(&bytes);
    if had_errors {
        return None;
    }
    let s = cow.into_owned();
    if s == input {
        return None;
    }
    // 合理性检查：不允许出现控制字符（换行/制表除外）
    if s.chars().any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t') {
        return None;
    }
    if !s.chars().any(is_ideograph) {
        return None;
    }
    stats.pairs = high / 2;
    stats.chars = s.chars().filter(|c| (*c as u32) > 0x7F).count();
    Some(s)
}

fn per_run(input: &str, stats: &mut FixStats) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len() + 64);
    let mut i = 0usize;
    let mut run_active = false;
    // 当前连续还原段的原文缓存（用于 -v 统计）
    let mut raw_buf = String::new();
    let mut fix_buf = String::new();

    let flush = |raw_buf: &mut String, fix_buf: &mut String, stats: &mut FixStats| {
        if !raw_buf.is_empty() {
            stats.pairs += raw_buf.chars().count() / 2;
            stats.record(raw_buf, fix_buf);
            raw_buf.clear();
            fix_buf.clear();
        }
    };

    while i < chars.len() {
        let mut advanced = false;
        // run_active：紧邻的上一对刚还原成功（此时允许把 ASCII 当 GBK 尾字节用，处理极少数生僻字）
        if let Some(b1) = byte_of(chars[i]) {
            if b1 >= 0x80 && i + 1 < chars.len() {
                if let Some(b2) = byte_of(chars[i + 1]) {
                    // GBK 尾字节合法区间：0x40..=0xFE 且 ≠ 0x7F（含 ASCII 0x40..=0x7E）
                    let ascii_trail = b2 < 0x80;
                    let trail_ok = ((0x40..=0xFE).contains(&b2) && b2 != 0x7F) || b2 >= 0x80;
                    let both_extra = is_cp1252_extra(b1) && is_cp1252_extra(b2);
                    if trail_ok && !both_extra && (!ascii_trail || run_active) {
                        if let Some(c) = gbk_pair(b1, b2) {
                            let both_high = b1 >= 0x80 && b2 >= 0x80;
                            let ok = is_ideograph(c) || (both_high && is_cjk_punct(c));
                            if ok {
                                out.push(c);
                                raw_buf.push(chars[i]);
                                raw_buf.push(chars[i + 1]);
                                fix_buf.push(c);
                                i += 2;
                                advanced = true;
                            }
                        }
                    }
                }
            }
        }
        if !advanced {
            flush(&mut raw_buf, &mut fix_buf, stats);
            out.push(chars[i]);
            i += 1;
            run_active = false;
        } else {
            run_active = true;
        }
    }
    flush(&mut raw_buf, &mut fix_buf, stats);
    out
}

/// 整份文件的字节 → 文本。返回 (文本, 说明, 是否原本就不是 UTF-8)。
pub fn decode_input(bytes: &[u8]) -> (String, String, bool) {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return match std::str::from_utf8(&bytes[3..]) {
            Ok(s) => (s.to_string(), "UTF-8（含 BOM，已去除）".into(), false),
            Err(_) => (String::from_utf8_lossy(&bytes[3..]).into_owned(), "UTF-8 BOM 但内容异常".into(), true),
        };
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, had) = UTF_16LE.decode(&bytes[2..]);
        return (cow.into_owned(), if had { "UTF-16LE（有非法字节）" } else { "UTF-16LE" }.into(), true);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, had) = UTF_16BE.decode(&bytes[2..]);
        return (cow.into_owned(), if had { "UTF-16BE（有非法字节）" } else { "UTF-16BE" }.into(), true);
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), "UTF-8".into(), false);
    }
    // 整个文件本来就是原始 GBK 字节（声明却写着 ISO-8859-1 的情况）
    let (cow, _, had) = GBK.decode(bytes);
    if !had && !cow.trim().is_empty() {
        return (cow.into_owned(), "GBK/GB2312 原始字节".into(), true);
    }
    (
        String::from_utf8_lossy(bytes).into_owned(),
        "未知编码（按 UTF-8 容错处理）".into(),
        true,
    )
}

/// 把 <?xml ... encoding="xxx"?> 中的编码改写为 UTF-8。返回是否改动。
pub fn force_utf8_decl(text: &mut String) -> bool {
    let mut limit = text.len().min(512);
    while limit > 0 && !text.is_char_boundary(limit) {
        limit -= 1;
    }
    let head_start = match text[..limit].find("<?xml") {
        Some(s) => s,
        None => return false,
    };
    let end = match text[head_start..].find("?>") {
        Some(e) => head_start + e,
        None => return false,
    };
    let decl = &text[head_start..end];
    let lower = decl.to_ascii_lowercase();
    let p = match lower.find("encoding") {
        Some(p) => p,
        None => return false,
    };
    let after = &decl[p + "encoding".len()..];
    let quote = match after.chars().find(|c| *c == '"' || *c == '\'') {
        Some(q) => q,
        None => return false,
    };
    let q_pos = match after.find(quote) {
        Some(p) => p,
        None => return false,
    };
    let val_start = head_start + p + "encoding".len() + q_pos + 1;
    let val_end = match text[val_start..].find(quote) {
        Some(e) => val_start + e,
        None => return false,
    };
    if text[val_start..val_end].eq_ignore_ascii_case("UTF-8") {
        return false;
    }
    text.replace_range(val_start..val_end, "UTF-8");
    true
}
