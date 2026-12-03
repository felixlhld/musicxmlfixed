# Finale/MusicXML 中文乱码修复 · 桌面版（Windows）

命令行 / 拖拽工具，单个 `musicxml-fix.exe`，免安装、不开源依赖，拷走就能用。

把 Finale / Sibelius / MuseScore 导出时**被误按 ISO-8859-1（Latin-1）或 Windows-1252 解码的 GBK 简体中文**还原成正确中文——标题、词曲作者、表情术语、歌词字体名这些通常是重灾区。

支持 `.musicxml`、`.xml`、`.mxl` 压缩谱，以及 **Finale 原生文档** `.musx` / `.mus`。

> 网页版在 [`main` 分支](https://github.com/felixlhld/musicxmlfixed)，零依赖 Node 服务，能上传下载、批量转换。

## 下载

到 [Releases](https://github.com/felixlhld/musicxmlfixed/releases) 取 `musicxml-fix.exe`（约 696 KB），或下载 `musicxml-fix-desktop-1.1.0.zip`（exe + 使用说明）。

只依赖系统自带 DLL（KERNEL32 / msvcrt / ntdll），Windows 10/11 双击即可，不用装运行库。

## 怎么用

**最省事**：把谱子文件直接拖到 `musicxml-fix.exe` 的图标上，处理完窗口停住，按回车关闭。

**双击 exe**（不带参数）= 交互模式，把文件拖进窗口或粘贴路径回车，可连续处理多个。

**命令行**：

```bat
musicxml-fix.exe  乐谱.musicxml          输出 乐谱_fixed.musicxml
musicxml-fix.exe  乐谱.mxl               输出 乐谱_fixed.mxl（修复后重新打包）
musicxml-fix.exe  乐谱.musx              输出 乐谱_fixed.musx（Finale 2014+ 原生文档）
musicxml-fix.exe  乐谱.mus               输出 乐谱_诊断.txt（旧版二进制，只诊断）
musicxml-fix.exe -e 乐谱.mxl             同时导出解压后的 .musicxml
musicxml-fix.exe -v 乐谱.musicxml        显示每处「乱码 → 正确」的对照
musicxml-fix.exe  D:\谱子\               批量处理整个目录
musicxml-fix.exe -r D:\谱子\             含子目录
musicxml-fix.exe -n 乐谱.musicxml        只体检、不写文件
```

### 选项

| 选项 | 说明 |
| --- | --- |
| `-o, --out <路径>` | 指定输出文件（单文件）或输出目录（多文件） |
| `-f, --force` | 允许覆盖同名文件（默认自动改名 `_fixed2`、`_fixed3`…） |
| `-n, --dry-run` | 只检测与统计，不写出文件 |
| `-e, --extract` | `.mxl` 额外导出解压后的 `.musicxml` |
| `-r, --recursive` | 目录输入时递归子目录 |
| `-v, --verbose` | 打印「乱码 → 正确」对照（去重，最多 40 条） |
| `-q, --quiet` | 静默模式（只输出错误） |
| `-s, --suffix <后缀>` | 输出后缀，默认 `_fixed` |
| `--no-pause` | 处理完不等待回车（脚本里调用时用） |

原文件永远不会被改写。输出后缀刻意用纯 ASCII（`_fixed`），因为 Finale 等软件读中文路径时容易出错。

## 为什么不能整文件转码

这类文件几乎都是**混合**的：一部分中文（歌词单字等）本来就是正确的 UTF-8，只有部分文本是“GBK 字节被当成 Latin-1 解出来”的乱码。整文件 GBK→UTF-8 会把本来正确的中文全部弄坏。

判定顺序：

1. 先按 BOM / UTF-16 / UTF-8 / 原始 GBK 字节判定整份文件编码；
2. 若整份文本都能回退到单字节（说明没有任何已是正确 UTF-8 的中文），整段按 GBK 重解一次；
3. 否则逐处处理：只挑 `0x80..0xFF` 区间（被误解码的痕迹）的字符，成对按 GBK 还原，
   ASCII 与 `U+4E00` 以上的已正确中文直接跳过；
4. 还原结果必须是汉字或中文标点，否则保持原样——宁可不改，也不乱改；
5. 已经修好的文件再跑一次不会有任何改动（幂等）。

## Finale 原生文档

**`.musx`（Finale 2014 / 25 / 26 / 27）** —— 能直接修好。

`.musx` 是 ZIP 容器，`score.dat` 为「BSD `rand()` 生成的密钥流异或 + gzip」的 EnigmaXML，
密钥流每 `0x20000` 字节复位、初始状态 `0x28006D45`（与开源工具 denigma 一致）。
工具解密 → 解压 → 修文字 → 重新压缩加密 → 重打包，输出 `_fixed.musx`，直接用 Finale 打开即中文。

**`.mus`（Finale 2012 及更早）** —— 只诊断，不写回。

文字以 GBK 双字节明文存在于定长槽位里，内容本身是对的；乱码发生在 Finale 新版打开时按
Latin-1 / CP1252 解释，而该格式没有 Unicode，改字节救不回来。工具会严格按 GB2312 区间
筛出真正的文本槽位，输出 `xxx_诊断.txt`：列出每条中文及偏移，并给出正确做法——
用 Finale 另存为 `.musx`，再用本工具修 `.musx`。**绝不改写原文件。**

## .mxl 支持

`.mxl` 是 ZIP 压缩包（Compressed MusicXML）：

1. 读 `META-INF/container.xml` 里的 rootfile 定位主谱文件；找不到时按「内容含 `<score-partwise` / `<score-timewise`」兜底识别；
2. 只对包内的 `.xml` / `.musicxml` 条目做修复，图片、音频等二进制原样保留；
3. 按原始条目顺序与压缩方式重新打包（`mimetype` 仍为首个且 Stored，符合规范）；
4. 包内中文本来就正确时，不生成新文件。

## 重新编译

Rust 2021，依赖 `encoding_rs` + `zip` + `flate2`：

```bat
set PATH=%USERPROFILE%\.cargo\bin;%PATH%
cd musicxml-fix
cargo build --release
```

**Windows 上的坑**：mingw 的 `ld` 处理含中文的路径会失败（`cannot open output file`）。如果项目放在中文路径下，务必把 target 目录指到纯 ASCII 路径：

```bat
set CARGO_TARGET_DIR=D:\rust-target\musicxml-fix
cargo build --release
copy D:\rust-target\musicxml-fix\release\musicxml-fix.exe ..\musicxml-fix.exe
```

## 源码结构

```
src/main.rs     命令行解析、批量/交互模式、报告输出
src/textfix.rs  编码判定、乱码还原、XML 声明纠正
src/mxl.rs      .mxl 解包 / 定位主谱 / 重打包
src/finale.rs   .musx 解密-解压-修复-重加密；.mus 文本诊断
```

## 局限

- 只针对 GBK/GB2312 简体中文；Big5（繁体）乱码不在处理范围。
- `.mus` 只生成诊断报告，不修改原文件。
- 不校验 MusicXML 语义，只做编码与文本层面的修复；不改变任何音符、时值、版式数据。

## 许可证

MIT
