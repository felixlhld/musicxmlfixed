# Finale/MusicXML 中文乱码修复

把 Finale / Sibelius / MuseScore 等软件导出时**被误按 ISO-8859-1（Latin-1）或 Windows-1252 解码的 GBK 简体中文**还原成正确中文——标题、词曲作者、表情术语、歌词字体名这些通常就是重灾区。

这是一个网页版：**上传 → 转换 → 下载**，无需安装任何东西，也不上传到第三方服务器（本机/自己的服务器处理，文件只在内存中，不落盘）。

支持四种文件：

| 格式 | 说明 |
| --- | --- |
| `.musicxml` / `.xml` | 普通 MusicXML，修文本节点与 XML 声明 |
| `.mxl` | 压缩 MusicXML，自动解包、修复后按原结构重打包 |
| `.musx` | **Finale 2014+ 原生文档**，解密 `score.dat`（加密 gzip 的 EnigmaXML）、修文字、重新加密打包 |
| `.mus` | Finale 2012 及更早的二进制文档，生成诊断报告（见下文说明） |

---

## 为什么不能"整文件转码"

这类文件几乎都是**混合**的：一部分中文（歌词单字等）本来就是正确的 UTF-8，只有部分文本是"GBK 字节被当成 Latin-1 解出来"的乱码，比如 `²à¶úÇãÌý`。对整个文件做 GBK → UTF-8 转码，会把本来正确的中文全部弄坏。

本项目的做法：

1. 按 BOM / UTF-16 / UTF-8 / 原始 GBK 字节判定整份文件编码；
2. 若整份文本都能回退到单字节（说明里面没有"本来就是正确 UTF-8"的中文），整段按 GBK 重解一次；
3. 否则逐处处理：只挑落在 `0x80–0xFF`（被误解码的痕迹）的字符成对按 GBK 还原，
   ASCII 与 `U+4E00` 以上的正确中文直接跳过；
4. 还原结果必须是汉字或中文标点，否则原样保留——**宁可不改，也不乱改**；
5. 最后把 XML 声明里的 `encoding` 统一改成 `UTF-8`。

不动机谱：音符、时值、版式、图片一律原样保留，只做编码层面的修复。重复处理是幂等的。

## Finale 原生文档（.musx 与 .mus）

Finale 自己存的文档会把旧谱子里的中文一并“弄坏”，这里分两种情况处理。

**`.musx`（Finale 2014 / 25 / 26 / 27 原生格式）** —— 可以直接修好。

`.musx` 是个 ZIP，里面 `score.dat` 是「用 BSD `rand()` 生成的密钥流做 XOR」再 gzip 的 EnigmaXML。
密钥流每 0x20000 字节复位一次、初始状态 `0x28006D45`（与开源工具 denigma 的 `ScoreFileCrypter` 一致）。
所以流程是：解密 → gunzip → 修文本 → gzip → 重新加密 → 重打包，改完直接能在 Finale 里打开，
标题、词曲、表情记号全部恢复中文。实测 6.3 MB 的 EnigmaXML 约 0.5 秒。

**`.mus`（Finale 2012 及更早）** —— 只能诊断，不能靠改字节修好。

这种文件里的中文本来是**完整的 GBK 明文**（定长槽位、NUL 补位），本身没坏。
乱码是 Finale 2014+ 打开旧文档时把这些字节当成 Latin-1 / CP1252 解释造成的——
它要的是 Unicode，而 `.mus` 格式根本没有 Unicode，所以改字节无济于事。
本工具会把文件里的中文文本逐条列出来，并告诉你正确的处理路径：另存为 `.musx` 后用本工具修。

> 现实中的修复链路：`.mus` →（Finale 打开、另存为 `.musx`）→ 本工具修复 `.musx` → 打开即正常。

## 特性

- **零运行时依赖**：只用 Node 内置模块（`http` / `zlib` / `crypto`），不需要 `npm install`，
  没有原生模块，Node 16+ 直接跑。
- **不依赖系统 ICU**：自带 `data/gbk.bin`（126×190 双字节映射表），精简版 Node 也能解码。
- **自带 ZIP 实现**：读中央目录、`inflateRawSync` 解压、按原条目顺序与压缩方式重打包，
  `mimetype` 保持 Stored 且位于首位（符合压缩谱规范），遇 ZIP64 明确报错而不是悄悄损坏文件。
- **上传不走 multipart**：前端直接把 `File` 当请求体 POST，后端流式收字节，省掉整个解析器。
- **批量处理**：一次拖多个文件，逐个显示"乱码 → 正确"对照。

## 快速开始

```bash
node server.js            # 默认监听 5171
PORT=8080 node server.js  # 换端口
```

打开 <http://localhost:5171>，把谱子拖进去即可。

健康检查：`curl http://127.0.0.1:5171/api/health`

## 部署到服务器（宝塔面板）

详见 [`README-部署.md`](README-部署.md)。要点：

1. 上传解压到 `/www/wwwroot/musicxml-fix`（根目录能看到 `package.json` 与 `server.js`）；
2. 宝塔「网站 → Node 项目 → 添加」：启动文件 `server.js`，项目端口 `5171`，**不需要安装依赖**；
3. 上传大谱子记得给 Nginx 加 `client_max_body_size 100m;`。

也可以用 PM2：`pm2 start ecosystem.config.js`，或 `./start.sh`。

## 接口

转换（请求体就是文件原始字节）：

```bash
curl -X POST --data-binary @乐谱.mxl \
  "http://127.0.0.1:5171/api/convert?name=乐谱.mxl"
```

返回：

```json
{
  "ok": true,
  "id": "62a2d960…",
  "outName": "乐谱_fixed.mxl",
  "kind": "mxl",
  "changed": true,
  "srcEncoding": "UTF-8",
  "declFixed": false,
  "pairs": 114,
  "chars": 114,
  "sizeIn": 74177,
  "sizeOut": 66903,
  "ms": 116,
  "detail": "主文件 score.xml，改动 1 个 XML 条目",
  "samples": [["²à¶úÇãÌý", "侧耳倾听"]],
  "downloadUrl": "api/download?id=62a2d960…"
}
```

- 下载：`GET /api/download?id=<id>`（结果在内存保留 30 分钟，重启即失效）
- 健康检查：`GET /api/health`
- 已正确的文件再传一次会返回 `changed: false`，界面显示「无需修改」，不生成重复文件

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `5171` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，仅本机反代可设 `127.0.0.1` |
| `MAX_MB` | `80` | 单文件上限（MB） |

## 目录结构

```
package.json          项目描述与启动脚本
server.js             HTTP 服务、路由、静态资源、上传/下载接口
lib/textfix.js        编码判定 + 乱码还原 + XML 声明纠正
lib/gbk.js            GBK 解码（表驱动，不依赖 ICU）
lib/zip.js            极简 ZIP 读写（只用内置 zlib）
lib/mxl.js            .mxl 定位主谱 / 修复 / 重打包
lib/finale.js         .musx 解密-解压-修复-重打包；.mus 文本诊断
data/gbk.bin          GBK 双字节 → Unicode 映射表（47880 字节）
public/               前端页面（index.html / app.js / style.css / favicon.svg）
tools/gen-gbk.mjs     重新生成 data/gbk.bin（一般用不到）
start.sh              手动启动脚本
ecosystem.config.js   PM2 配置（可选）
```

## 限制

- 只针对 **GBK / GB2312 简体中文**；Big5（繁体）乱码不在处理范围。
- `.mus` 只做诊断与文本提取，不写回（专有二进制格式，且 Finale 已于 2024 年停止开发，写错无法验证）。
- 文件只在内存中处理，不落盘；结果 30 分钟后自动清除。
- 输出文件名在原名后加 `_fixed`，原文件不受影响。

## 同系列工具

同一套算法另有 Rust 写的 Windows 桌面版：单个 `musicxml-fix.exe`，免安装、只依赖系统 DLL，
支持命令行、拖拽到图标、双击进入交互模式三种用法。

- 源码：[`desktop` 分支](https://github.com/felixlhld/musicxmlfixed/tree/desktop)
- 下载：[Desktop 版本 Release](https://github.com/felixlhld/musicxmlfixed/releases)

## 许可证

MIT
