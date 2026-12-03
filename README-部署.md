# MusicXML 中文乱码修复 · 网页版

上传 → 转换 → 下载。把被误按 ISO-8859-1 / Windows-1252 解码的 GBK 简体中文
（标题、词曲作者、表情术语、歌词字体名等）还原成正确的中文。

支持 `.musicxml`、`.xml`、`.mxl` 压缩谱（自动解包重打包）、`.musx`（Finale 2014+ 原生文档，
解密 score.dat 后直接改文字再加密回写）、`.mus`（Finale 2012 及更早，生成诊断报告）。

- **零运行时依赖**：只用 Node 内置模块（`http` / `zlib` / `crypto`），不需要 `npm install`，
  没有原生模块，任何 Node 16+ 环境都能直接跑。
- **不破坏正确中文**：文件里往往一部分中文本来就是对的，整文件转码会把它毁掉；这里只挑
  `0x80–0xFF` 区间的乱码痕迹逐对还原，已正确的中文与 ASCII 原样穿过。
- **不动机谱**：音符、时值、版式、图片一律原样保留，只做编码层面的修复。

---

## 一、宝塔面板（BT Panel）部署

### 1. 上传解压
把发布包 `musicxml-fix-web-1.0.2.zip` 上传到服务器，解压到：

```
/www/wwwroot/musicxml-fix
```

解压后该目录下应当直接能看到 `package.json`、`server.js`、`lib/`、`public/`、`data/`。

```bash
mkdir -p /www/wwwroot/musicxml-fix
cd /www/wwwroot/musicxml-fix
unzip -o musicxml-fix-web-1.0.2.zip
ls      # package.json  server.js  lib  public  data  ...
```

### 2. 安装 Node 环境
宝塔「软件商店」→ 搜索 **Node.js 版本管理器**（老版本叫 PM2 管理器）→ 安装 →
在管理器里安装一个 Node 版本（建议 18 / 20 / 22，本包不挑版本）。

### 3. 添加 Node 项目
宝塔「网站」→「Node 项目」→「添加 Node 项目」：

| 项目 | 填写值 |
| --- | --- |
| 项目名称 | `musicxml-fix` |
| 项目目录 | `/www/wwwroot/musicxml-fix` |
| 启动选项 | **启动文件** |
| 启动文件 | `server.js` |
| Node 版本 | 18 / 20 / 22 任选 |
| 项目端口 | `5171` |
| 运行用户 | `www` |
| 绑定域名 | 你的域名（如 `mxml.example.com`） |
| 是否安装依赖 | **不需要**（本项目零依赖） |

保存。宝塔会自动生成 Nginx 反向代理并启动进程，访问域名即可。

> **端口一致性**：程序默认监听 `5171`，和上表一致，**不需要额外配置环境变量**。
> 如果你把「项目端口」改成了别的数字，请在项目设置的「环境变量」里补一条
> `PORT=你填的端口`，否则 Nginx 反代会 502（面板只把请求转发到它记录的那个端口）。

### 4. 放行端口
- 宝塔「安全」→ 放行 `5171`（仅当你想用 `IP:5171` 直接访问时；只走域名反代可跳过）
- 云服务器（阿里云/腾讯云）的安全组同样要放行对应端口

### 5. 验证
```bash
curl http://127.0.0.1:5171/api/health
# {"ok":true,"version":"1.0.2","node":"v20.x.x","uptime":3}
```

### 6. 上传大文件失败？
Nginx 反代默认可能只允许 50 MB 的请求体。宝塔「网站 → 你的站点 → 配置文件」里，
在 `server { }` 内加一行：

```nginx
client_max_body_size 100m;
```

保存并重载 Nginx。（程序自身的上限由环境变量 `MAX_MB` 控制，默认 80 MB。）

---

## 二、不用面板，手工启动

```bash
cd /www/wwwroot/musicxml-fix
node server.js                 # 前台启动，默认 5171 端口
PORT=8080 node server.js       # 临时改用别的端口
```

用 PM2 常驻：

```bash
npm i -g pm2
pm2 start ecosystem.config.js
pm2 save && pm2 startup
```

或直接用附带的脚本：

```bash
chmod +x start.sh
./start.sh
```

### 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `5171` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，仅本机反代可设 `127.0.0.1` |
| `MAX_MB` | `80` | 单文件上限（MB） |

---

## 三、目录结构

```
package.json          项目描述与启动脚本（宝塔识别 Node 项目用）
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

---

## 四、接口

转换（请求体就是文件原始字节，不用 multipart）：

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

下载：`GET /api/download?id=<id>`（结果在内存保留 30 分钟，重启即失效）
健康检查：`GET /api/health`

---

## 五、说明与限制

- 只针对 **GBK / GB2312 简体中文**；Big5（繁体）乱码不在处理范围。
- 文件只在内存中处理，不落盘；结果 30 分钟后自动清除。
- 已修复的文件再转一次不会有任何改动（幂等），界面会显示「无需修改」。
- 输出文件名在原名后加 `_fixed`，原文件不受影响。
- 自带 `data/gbk.bin` 映射表，**不依赖系统的 ICU**，所以精简版 Node 也能正常解码。

## 六、算法（为什么不会把正确中文弄坏）

1. 先按 BOM / UTF-16 / UTF-8 / 原始 GBK 字节判定整份文件编码。
2. 若整份文本都能回退到单字节（说明里面没有“本来就是正确 UTF-8”的中文），整段按 GBK 重解一次。
3. 否则逐处处理：只挑 `0x80–0xFF`（被误解码的痕迹）的字符成对按 GBK 还原，
   ASCII 与 `U+4E00` 以上的正确中文直接跳过。
4. 还原结果必须是汉字或中文标点，否则原样保留——宁可不改，也不乱改。
5. 最后把 XML 声明里的 `encoding` 统一改成 `UTF-8`。
