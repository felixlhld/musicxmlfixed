//! .mxl（压缩 MusicXML，本质是 ZIP）读取与重打包。

use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub struct Entry {
    pub name: String,
    pub data: Vec<u8>,
    pub method: CompressionMethod,
    pub is_dir: bool,
}

/// 读出 zip 内全部条目（保持原始顺序）。
pub fn read_entries(data: &[u8]) -> Result<Vec<Entry>, String> {
    let cur = Cursor::new(data);
    let mut ar = ZipArchive::new(cur).map_err(|e| format!("不是有效的 ZIP/MXL：{e}"))?;
    let mut out = Vec::with_capacity(ar.len());
    for i in 0..ar.len() {
        let mut f = ar.by_index(i).map_err(|e| format!("读取第 {i} 个条目失败：{e}"))?;
        let mut buf = Vec::new();
        if !f.is_dir() {
            f.read_to_end(&mut buf).map_err(|e| format!("解压 {} 失败：{e}", f.name()))?;
        }
        out.push(Entry {
            name: f.name().to_string(),
            data: buf,
            method: f.compression(),
            is_dir: f.is_dir(),
        });
    }
    Ok(out)
}

/// 依据 META-INF/container.xml 定位主谱文件（rootfile）。
pub fn find_rootfile(entries: &[Entry]) -> Option<String> {
    if let Some(c) = entries
        .iter()
        .find(|e| e.name.eq_ignore_ascii_case("META-INF/container.xml"))
    {
        let text = String::from_utf8_lossy(&c.data);
        if let Some(p) = find_attr(&text, "full-path") {
            if entries.iter().any(|e| e.name == p) {
                return Some(p);
            }
        }
    }
    // 兜底：内容里含 <score-partwise / <score-timewise 的第一个 xml
    for e in entries {
        if e.is_dir {
            continue;
        }
        let lower = e.name.to_ascii_lowercase();
        if !(lower.ends_with(".xml") || lower.ends_with(".musicxml")) {
            continue;
        }
        if lower.ends_with("meta-inf/container.xml") {
            continue;
        }
        let head = String::from_utf8_lossy(&e.data[..e.data.len().min(4096)]).to_ascii_lowercase();
        if head.contains("<score-partwise") || head.contains("<score-timewise") {
            return Some(e.name.clone());
        }
    }
    None
}

fn find_attr(text: &str, attr: &str) -> Option<String> {
    let p = text.find(attr)?;
    let rest = &text[p + attr.len()..];
    let q = rest.find(|c| c == '"' || c == '\'')?;
    let quote = rest.as_bytes()[q] as char;
    let val = &rest[q + 1..];
    let e = val.find(quote)?;
    Some(val[..e].to_string())
}

/// 打包成新的 .mxl（保持条目顺序与压缩方式）。
pub fn write_entries(entries: &[Entry]) -> Result<Vec<u8>, String> {
    let mut zw = ZipWriter::new(Cursor::new(Vec::new()));
    for e in entries {
        let opts = SimpleFileOptions::default().compression_method(e.method);
        if e.is_dir {
            zw.add_directory(e.name.clone(), opts)
                .map_err(|err| format!("写入目录 {} 失败：{err}", e.name))?;
        } else {
            zw.start_file(e.name.clone(), opts)
                .map_err(|err| format!("写入 {} 失败：{err}", e.name))?;
            zw.write_all(&e.data)
                .map_err(|err| format!("写入 {} 失败：{err}", e.name))?;
        }
    }
    let cur = zw.finish().map_err(|e| format!("收尾打包失败：{e}"))?;
    Ok(cur.into_inner())
}
