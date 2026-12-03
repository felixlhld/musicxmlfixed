//! musicxml-fix —— 修复被误按 ISO-8859-1 / Windows-1252 解码的 GBK 简体中文 MusicXML。
//!
//! 用法：
//!   musicxml-fix <文件或目录>...            直接修复，输出 xxx_fixed.musicxml / _fixed.mxl / _fixed.musx
//!                                           .mus 只生成诊断报告 xxx_诊断.txt
//!   musicxml-fix                            交互模式（可把文件拖进窗口）
//! 选项：
//!   -o, --out <路径>     指定输出（单文件时可为文件名，多文件时须为目录）
//!   -f, --force          允许覆盖同名输出
//!   -n, --dry-run        只检测不写文件
//!   -e, --extract        .mxl 输入时，额外导出解压后的 .musicxml
//!   -r, --recursive      目录输入时递归子目录
//!   -v, --verbose        打印每处「乱码 → 正确」的对照
//!   -q, --quiet          只输出错误
//!   -s, --suffix <后缀>  输出文件名后缀（默认 _fixed）
//!   -h, --help           帮助

mod finale;
mod mxl;
mod textfix;

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use textfix::{decode_input, fix_mojibake, force_utf8_decl, FixStats};

#[derive(Clone)]
struct Opts {
    out: Option<PathBuf>,
    force: bool,
    dry_run: bool,
    extract: bool,
    recursive: bool,
    verbose: bool,
    quiet: bool,
    suffix: String,
    pause: bool,
}

impl Default for Opts {
    fn default() -> Self {
        Opts {
            out: None,
            force: false,
            dry_run: false,
            extract: false,
            recursive: false,
            verbose: false,
            quiet: false,
            suffix: "_fixed".to_string(),
            pause: true,
        }
    }
}

struct Report {
    src_encoding: String,
    decl_fixed: bool,
    stats: FixStats,
    dest: PathBuf,
    extra: Option<PathBuf>,
    note: String,
    written: bool,
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut opts = Opts::default();
    let mut inputs: Vec<PathBuf> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        match a {
            "-h" | "--help" | "/?" => {
                print_help();
                return;
            }
            "-f" | "--force" => opts.force = true,
            "-n" | "--dry-run" => opts.dry_run = true,
            "-e" | "--extract" => opts.extract = true,
            "-r" | "--recursive" => opts.recursive = true,
            "-v" | "--verbose" => opts.verbose = true,
            "-q" | "--quiet" => opts.quiet = true,
            "--no-pause" => opts.pause = false,
            "-o" | "--out" => {
                i += 1;
                if i >= args.len() {
                    fail("--out 需要参数");
                }
                opts.out = Some(PathBuf::from(&args[i]));
            }
            "-s" | "--suffix" => {
                i += 1;
                if i >= args.len() {
                    fail("--suffix 需要参数");
                }
                opts.suffix = args[i].clone();
            }
            _ if a.starts_with('-') && a.len() > 1 => fail(&format!("未知选项：{a}")),
            _ => inputs.push(PathBuf::from(a)),
        }
        i += 1;
    }

    if inputs.is_empty() {
        interactive(&opts);
        return;
    }

    let result = run_batch(&inputs, &opts);

    // 由资源管理器「拖到图标上」时会新开一个控制台，不暂停的话窗口会一闪而过看不到结果
    use std::io::IsTerminal;
    if opts.pause && io::stdout().is_terminal() {
        println!();
        print!("按回车键退出…");
        let _ = io::stdout().flush();
        let mut line = String::new();
        let _ = io::stdin().read_line(&mut line);
    }

    if let Err(e) = result {
        fail(&e);
    }
}

fn fail(msg: &str) -> ! {
    eprintln!("错误：{msg}");
    std::process::exit(1);
}

fn print_help() {
    println!("musicxml-fix 1.1.0 —— MusicXML 中文乱码修复（GBK ← Latin-1/CP1252）");
    println!();
    println!("用法: musicxml-fix [选项] <文件或目录>...");
    println!();
    println!("支持 .musicxml / .xml / .mxl（压缩谱，自动解压、修复后重新打包）");
    println!("     .musx（Finale 2014+ 原生文档，解密 score.dat 后直接改文字再加密）");
    println!("     .mus （Finale 2012 及更早，只生成诊断报告，不写回）");
    println!();
    println!("选项:");
    println!("  -o, --out <路径>     指定输出文件或输出目录");
    println!("  -f, --force          允许覆盖同名输出（默认自动改名 _fixed2、_fixed3…）");
    println!("  -n, --dry-run        只检测与统计，不写出文件");
    println!("  -e, --extract        .mxl 额外导出解压后的 .musicxml");
    println!("  -r, --recursive      目录输入时递归子目录");
    println!("  -v, --verbose        打印「乱码 → 正确」对照（去重，最多 40 条）");
    println!("  -q, --quiet          静默模式");
    println!("      --no-pause       处理完后不等待回车（脚本调用时用）");
    println!("  -s, --suffix <后缀>  输出后缀，默认 _fixed");
    println!("  -h, --help           显示本帮助");
    println!();
    println!("例: musicxml-fix 侧耳倾听.mxl");
    println!("    musicxml-fix -e -v D:\\谱子\\");
}

fn interactive(opts: &Opts) {
    println!("musicxml-fix 1.1.0 —— MusicXML 中文乱码修复");
    println!("把 .musicxml / .xml / .mxl / .musx / .mus 文件拖到本窗口后回车（或粘贴路径），直接回车退出。");
    loop {
        print!("\n> ");
        let _ = io::stdout().flush();
        let mut line = String::new();
        if io::stdin().read_line(&mut line).is_err() {
            break;
        }
        let path = line.trim().trim_matches('"').trim().to_string();
        if path.is_empty() {
            break;
        }
        if path.eq_ignore_ascii_case("q") || path.eq_ignore_ascii_case("exit") {
            break;
        }
        if let Err(e) = run_batch(&[PathBuf::from(path)], opts) {
            eprintln!("错误：{e}");
        }
    }
}

fn collect_inputs(inputs: &[PathBuf], opts: &Opts) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    let mut stack: Vec<PathBuf> = inputs.to_vec();
    while let Some(p) = stack.pop() {
        if p.is_dir() {
            let mut sub = Vec::new();
            let rd = fs::read_dir(&p).map_err(|e| format!("无法读取目录 {}：{e}", p.display()))?;
            for ent in rd.flatten() {
                let path = ent.path();
                if path.is_dir() {
                    if opts.recursive {
                        sub.push(path);
                    }
                } else if is_score(&path) {
                    files.push(path);
                }
            }
            sub.sort();
            sub.reverse();
            stack.extend(sub);
        } else if p.exists() {
            files.push(p);
        } else {
            return Err(format!("文件不存在：{}", p.display()));
        }
    }
    files.sort();
    files.dedup();
    Ok(files)
}

fn is_score(p: &Path) -> bool {
    match p.extension().and_then(|e| e.to_str()) {
        Some(e) => {
            let e = e.to_ascii_lowercase();
            e == "mxl" || e == "musicxml" || e == "xml" || e == "musx" || e == "mus"
        }
        None => false,
    }
}

fn run_batch(inputs: &[PathBuf], opts: &Opts) -> Result<(), String> {
    let files = collect_inputs(inputs, opts)?;
    if files.is_empty() {
        return Err("没有找到 .musicxml / .xml / .mxl / .musx / .mus 文件".to_string());
    }
    let out_dir = match &opts.out {
        Some(o) if o.is_dir() => Some(o.clone()),
        Some(o) if files.len() == 1 => None,
        Some(_) => return Err("多个输入文件时 --out 必须是已存在的目录".to_string()),
        None => None,
    };

    let mut ok = 0usize;
    let mut total_pairs = 0usize;
    let mut total_chars = 0usize;

    for (idx, f) in files.iter().enumerate() {
        if !opts.quiet {
            println!();
            println!("[{}/{}] {}", idx + 1, files.len(), f.display());
        }
        let dest = if out_dir.is_some() {
            let name = output_name(f, &opts.suffix, false);
            out_dir.clone().unwrap().join(name)
        } else if files.len() == 1 && opts.out.is_some() {
            opts.out.clone().unwrap()
        } else {
            f.with_file_name(output_name(f, &opts.suffix, false))
        };

        match process_file(f, &dest, opts) {
            Ok(rep) => {
                ok += 1;
                total_pairs += rep.stats.pairs;
                total_chars += rep.stats.chars;
                if !opts.quiet {
                    print_report(&rep, f, opts);
                }
            }
            Err(e) => eprintln!("  失败：{e}"),
        }
    }

    if !opts.quiet {
        println!();
        if opts.dry_run {
            println!("完成（试运行，未写文件）：成功 {} 个，还原汉字/中文标点约 {} 个", ok, total_chars);
        } else {
            println!(
                "完成：成功 {} 个文件，共还原 {} 处双字节（{} 个汉字/中文标点）",
                ok, total_pairs, total_chars
            );
        }
    }
    if ok == 0 {
        return Err("全部文件处理失败".to_string());
    }
    Ok(())
}

fn output_name(src: &Path, suffix: &str, _force_ext: bool) -> std::ffi::OsString {
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| "musicxml".to_string());
    format!("{stem}{suffix}.{ext}").into()
}

fn unique_path(p: &Path, force: bool) -> PathBuf {
    if force || !p.exists() {
        return p.to_path_buf();
    }
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
    let mut n = 2;
    loop {
        let name = format!("{stem}{n}.{ext}");
        let cand = p.with_file_name(name);
        if !cand.exists() {
            return cand;
        }
        n += 1;
    }
}

fn process_file(src: &Path, dest: &Path, opts: &Opts) -> Result<Report, String> {
    let bytes = fs::read(src).map_err(|e| format!("读取失败：{e}"))?;
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "mxl" => process_mxl(&bytes, dest, opts),
        "musx" => process_musx(&bytes, dest, opts),
        "mus" => process_mus(&bytes, src, dest, opts),
        _ => process_plain(&bytes, dest, opts),
    }
}

fn fix_bytes(bytes: &[u8], stats: &mut FixStats) -> (Vec<u8>, String, bool, bool) {
    let (text, enc_note, non_utf8) = decode_input(bytes);
    // 整份文件本来就是 GBK 字节时不需要再猜乱码，直接转 UTF-8 即可
    let raw_gbk = enc_note.starts_with("GBK/GB2312");
    let mut text = if raw_gbk { text } else { fix_mojibake(&text, stats) };
    let decl_fixed = force_utf8_decl(&mut text);
    (text.into_bytes(), enc_note, decl_fixed, raw_gbk || non_utf8)
}

fn ensure_parent(p: &Path) -> Result<(), String> {
    if let Some(dir) = p.parent() {
        if !dir.as_os_str().is_empty() && !dir.exists() {
            fs::create_dir_all(dir).map_err(|e| format!("创建目录 {} 失败：{e}", dir.display()))?;
        }
    }
    Ok(())
}

fn process_plain(bytes: &[u8], dest: &Path, opts: &Opts) -> Result<Report, String> {
    let mut stats = FixStats::default();
    let (out, enc_note, decl_fixed, _) = fix_bytes(bytes, &mut stats);
    let changed = out != bytes;
    let final_dest = unique_path(dest, opts.force);
    let mut written = false;
    if !opts.dry_run && changed {
        ensure_parent(&final_dest)?;
        fs::write(&final_dest, &out).map_err(|e| format!("写入 {} 失败：{e}", final_dest.display()))?;
        written = true;
    }
    Ok(Report {
        src_encoding: enc_note,
        decl_fixed,
        stats,
        dest: final_dest,
        extra: None,
        note: if changed { String::new() } else { "内容已正确，未生成新文件".into() },
        written,
    })
}

fn process_mxl(bytes: &[u8], dest: &Path, opts: &Opts) -> Result<Report, String> {
    let mut entries = mxl::read_entries(bytes)?;
    let root = mxl::find_rootfile(&entries).ok_or("压缩包内未找到 MusicXML 主文件（META-INF/container.xml）")?;

    let mut stats = FixStats::default();
    let mut enc_note = String::new();
    let mut decl_fixed = false;
    let mut changed_files = 0usize;
    let mut root_fixed: Option<Vec<u8>> = None;

    for e in entries.iter_mut() {
        if e.is_dir {
            continue;
        }
        let lower = e.name.to_ascii_lowercase();
        let is_xml = lower.ends_with(".xml") || lower.ends_with(".musicxml");
        if !is_xml {
            continue;
        }
        let before = e.data.clone();
        let (out, note, df, _) = fix_bytes(&before, &mut stats);
        if out != before {
            changed_files += 1;
            e.data = out;
        }
        if e.name == root {
            enc_note = note;
            decl_fixed = df;
            root_fixed = Some(e.data.clone());
        }
    }

    let final_dest = unique_path(dest, opts.force);
    let mut written = false;
    if changed_files > 0 && !opts.dry_run {
        let repacked = mxl::write_entries(&entries)?;
        ensure_parent(&final_dest)?;
        fs::write(&final_dest, &repacked)
            .map_err(|e| format!("写入 {} 失败：{e}", final_dest.display()))?;
        written = true;
    }

    // 额外导出解压后的 .musicxml
    let mut extra = None;
    if opts.extract && !opts.dry_run {
        if let Some(data) = root_fixed {
            let mut p = final_dest.clone();
            p.set_extension("musicxml");
            let p = unique_path(&p, opts.force);
            ensure_parent(&p)?;
            fs::write(&p, &data).map_err(|e| format!("导出 {} 失败：{e}", p.display()))?;
            extra = Some(p);
        }
    }

    Ok(Report {
        src_encoding: if enc_note.is_empty() { "-".into() } else { enc_note },
        decl_fixed,
        stats,
        dest: final_dest,
        extra,
        note: if changed_files > 0 {
            format!("主文件 {root}，改动 {changed_files} 个 XML 条目")
        } else {
            format!("主文件 {root}，内容已正确")
        },
        written,
    })
}

/// .musx：解密 → 解压 → 修文字 → 重加密 → 重打包
fn process_musx(bytes: &[u8], dest: &Path, opts: &Opts) -> Result<Report, String> {
    let (res, stats) = finale::process_musx(bytes)?;
    let final_dest = unique_path(dest, opts.force);
    let mut written = false;
    if res.changed && !opts.dry_run {
        ensure_parent(&final_dest)?;
        fs::write(&final_dest, &res.out)
            .map_err(|e| format!("写入 {} 失败：{e}", final_dest.display()))?;
        written = true;
    }
    let tail = if res.changed {
        format!("，改动 {} 个条目", res.entries_changed)
    } else {
        "，内容已正确".to_string()
    };
    Ok(Report {
        src_encoding: "UTF-8（EnigmaXML，加密容器内）".into(),
        decl_fixed: false,
        stats,
        dest: final_dest,
        extra: None,
        note: format!(
            "Finale .musx：解密并解开 score.dat（{:.1} MB XML）{}",
            res.xml_len as f64 / 1048576.0,
            tail
        ),
        written,
    })
}

/// .mus：只做诊断，输出 xxx_诊断.txt
fn process_mus(bytes: &[u8], src: &Path, dest: &Path, opts: &Opts) -> Result<Report, String> {
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let dir = dest.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let report_dest = dir.join(format!("{stem}_诊断.txt"));
    let final_dest = unique_path(&report_dest, opts.force);

    let (report, slots, suspicious) = finale::process_mus(bytes, &src.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default())?;
    let mut written = false;
    if !opts.dry_run {
        ensure_parent(&final_dest)?;
        fs::write(&final_dest, report.as_bytes())
            .map_err(|e| format!("写入 {} 失败：{e}", final_dest.display()))?;
        written = true;
    }
    Ok(Report {
        src_encoding: "GBK（明文文本槽位）".into(),
        decl_fixed: false,
        stats: FixStats::default(),
        dest: final_dest,
        extra: None,
        note: format!(
            "Finale 旧版 .mus：检出 {slots} 处中文文本{}",
            if suspicious > 0 { format!("，其中 {suspicious} 处为乱码") } else { "，字符编码本身正确".into() }
        ),
        written,
    })
}

fn print_report(rep: &Report, _src: &Path, opts: &Opts) {
    println!("  源编码 : {}", rep.src_encoding);
    if rep.stats.chars > 0 {
        println!("  修复   : {} 处乱码 → {} 个汉字/中文标点", rep.stats.pairs, rep.stats.chars);
    } else {
        println!("  修复   : 未发现 Latin-1 乱码");
    }
    if rep.decl_fixed {
        println!("  XML声明: encoding 已改写为 UTF-8");
    }
    if !rep.note.is_empty() {
        println!("  说明   : {}", rep.note);
    }
    if opts.verbose && !rep.stats.samples.is_empty() {
        println!("  对照   :");
        for (raw, fixed) in &rep.stats.samples {
            println!("           {raw}  →  {fixed}");
        }
    }
    if opts.dry_run {
        println!("  输出   : （试运行，未写出）{}", rep.dest.display());
    } else if rep.written {
        println!("  输出   : {}", rep.dest.display());
    }
    if let Some(e) = &rep.extra {
        println!("  导出   : {}", e.display());
    }
}
