# 难度估计可视化查看器

> 更新日期：2026-12-30  
> 参照项目：[osumania_map_analyser](https://github.com/LeoBlackMT/osumania_map_analyser)

一个纯静态的本地网页工具：选择 `.osu` / `.sm` / `.ssc` / `.mc` 谱面文件，直接复用 `osumania_map_analyser` 的估算算法，在浏览器里显示：

- 估计难度（段位标签）
- Sunny 星数、数值难度
- 实际命中的算法
- 键数、LN 占比、OD、音符数、时长
- 难度曲线
- 多个算法并排对比

**不需要 Node，不需要后端，不需要联网。** 算法模块、WASM 和 ONNX 模型都作为静态文件放在项目里，浏览器只访问当前站点的文件。

## 参照与更新

- **更新日期**：2026-12-30
- **主要参照**：[osumania_map_analyser](https://github.com/LeoBlackMT/osumania_map_analyser)（Leo_Black，MIT License）。本项目的估算器、解析器、转换器、区间表、MinaCalc WASM 和 Companella ONNX 模型均从该项目复制，许可文件见 `vendor/mma/LICENSE`。
- **算法文档参照**：原项目的 `docs/features/difficulty-estimation.md`、`docs/features/mixed-routing.md`、`docs/azusa_algorithm.md`、`docs/roxy_algorithm.md`、`docs/polaris_algorithm.md`。
- **相关上游**：Sunny Rework、Etterna MinaCalc、Daniel、Companella、XDC1、Proj7k、Interlude，以及基准测试仓库 [VSRG-DanEstimation-Benchmark](https://github.com/LeoBlackMT/VSRG-DanEstimation-Benchmark)。
- **本项目新增**：目录页、文件选择、离线结果展示、难度曲线绘制、算法对比界面和 README 入口。

## 部署与访问

把整个目录放到任意 **HTTP 静态服务器** 或静态托管平台即可，例如 Nginx、IIS、GitHub Pages 或其他静态站点服务。

目录页是根目录的 `index.html`，入口链接为：

```html
<a href="./viewer.html">难度估计查看器</a><br />
```

如果这个目录页要嵌入到别的页面里，链接的 `href` 需要根据目录页所在位置调整。

页面使用 ES 模块，**必须通过 HTTP/HTTPS 访问**，不能直接双击 `index.html` 或 `viewer.html` 用 `file://` 打开；否则浏览器会阻止模块加载。页面上会显示对应提示。

不需要安装 Node.js，也不需要启动任何本地服务程序。

### 服务器 MIME 要求

静态服务器需要按常规方式返回以下类型，尤其是 `.wasm`：

- `.js` / `.mjs` → `text/javascript`
- `.wasm` → `application/wasm`
- `.onnx` → `application/octet-stream`（模型文件）

如果平台把 `.wasm` 返回成错误类型，Companella 可能无法加载；其他不依赖 WASM 的估算器仍可使用。

## 使用

1. 打开目录页，点击“难度估计查看器”。
2. 在 `viewer.html` 中点击选择框或把谱面文件拖进页面。
3. 选择估算算法和参数；文件加载后会自动分析。
4. 查看右侧的难度标签、星数、数值难度和难度曲线。
5. 需要时点击“对比全部算法”，查看各算法在同一张谱面上的差异。

结果中的 OD 显示规则：

- OD 处理为“谱面原样”时，显示谱面 OD，例如 `8.0`
- 使用 HR、EZ 或自定义 OD 时，显示生效 OD 和谱面 OD，例如 `9.5（谱面 8.0）`

### 支持的文件类型

| 文件类型 | 处理方式 |
| --- | --- |
| `.osu` | 直接读取；必须是 osu!mania（`Mode = 3`） |
| `.sm` / `.ssc` | 转换为 `.osu` 后分析；多难度文件可在“Etterna 难度块”中填写难度名，留空使用第一个块 |
| `.mc` | 转换为 `.osu` 后分析；仅支持 Malody Key 模式（mode 0/6），默认按 OD 9 转换 |

不支持 `.osz`、`.mcz`、`.zip` 等压缩包，也不支持非 mania 的 `.osu` 或非 Key 模式的 `.mc`。

### 默认参数

与插件默认值保持一致：

- 算法：`Mixed`
- 倍速：`1`
- OD：谱面原样
- 长条转换：无
- 改进 Sunny LN 估算（SunnyWindow）：开
- 扩展估计范围：关
- 始终显示 LN 难度：关
- 绘制难度曲线：开
- 4K 时运行 Companella：开（页面打开后会在后台预加载 ONNX 与 WASM，首次分析仍需等待预热完成）
- Etterna 版本：`0.72.3`
- Companella Etterna 版本：`0.74.0`

### Companella 说明

勾选“4K 时运行 Companella”后：

- 选择 `Mixed`：补齐原插件 `Mixed` 在 4K 低难段的 Companella 融合；
- 选择 `Companella`：直接使用 ONNX 模型结果；
- 其他键数或算法不会触发。

首次运行需要加载 `vendor/mma/js/estimator/companella/` 下的 ONNX 模型和 wasm。为了减少第一次分析时的等待，页面打开后如果算法是 `Mixed` 或 `Companella` 且勾选了此选项，会在后台预加载模型和 ONNX Runtime；预加载完成后，选项旁会显示“模型已预加载”。

预加载只预热模型，不会提前计算某张谱面的 Etterna MSD 和 Interlude 数据，这两项仍然在真正分析时计算。Companella 失败时会保留 Sunny 基线，并在结果里给出提示。

### 与插件运行方式的差异

本工具只做离线文件分析，不读取游戏进程，不提供实时游戏内叠加：

- 不显示 Pattern、Etterna MSD 技能条、LivePP 等插件其他模块的功能；
- 不提供结果缓存、遥测和难度反馈；
- 对比表默认不启用 SunnyWindow 和 Companella，展示的是各算法原始输出；
- `.mc` 文件转换使用默认 OD 9，界面里的“OD 处理”只影响估算阶段，不会改写转换时的 OD；
- 算法内部参数（技能权重、校准表、路由阈值等）没有做成界面可调项。

## 目录结构

```text
难度估计可视化/
├─ index.html            目录页，入口链接
├─ viewer.html           查看器页面
├─ styles.css            样式
├─ app.js                文件读取、转换、估算与渲染
├─ 更新指南.md           后续维护、测试和 GitHub Pages 同步说明
├─ vendor/mma/           从 osumania_map_analyser 复制的算法模块
│  ├─ js/                估算器、解析器、区间表、WASM/ONNX 资源
│  ├─ config.js          原项目配置（部分模块依赖）
│  └─ LICENSE            原项目 MIT 许可
└─ README.md
```

## 验证状态

制作过程中做过一次 Node 侧的算法模块冒烟运行，确认：

- `Sunny` / `Azusa` / `Mixed` 三个估算入口可以导入并返回有效星数与段位标签；
- 合成 4K 谱面上 Sunny 星数约 `1.85`，Azusa 返回 `Reform 1 high`；
- `.mc` 和 `.sm` 转换器可以把最小样例转成 4 键 osu 谱面。

当前交付目录只包含静态文件，不再包含 Node 启动脚本或本地服务器。页面布局、曲线绘制和浏览器内的 Companella 加载还没有在真实浏览器中做端到端点击验证。

## 更新记录

### 2026-12-30

- 初始静态版：目录页、查看器、文件选择、算法模块、难度曲线、算法对比
- 添加 README 查看入口，补充参照来源和更新日期
- 增加 Companella 模型后台预加载：页面打开后自动预热 ONNX Runtime/WASM
- 增加维护硬性规则：每次更新必须同步更新 README 更新日期、README 更新记录和更新指南更新记录，规则写入工作区 `AGENTS.md`
- 移除更新记录中的 GitHub Pages 同步状态说明
- 结果中的 OD 改为显示生效 OD，并在 HR/EZ/自定义时同时显示谱面 OD

## 算法来源

算法、解析器、转换器、区间表、MinaCalc WASM 与 Companella ONNX 模型均来自：

<https://github.com/LeoBlackMT/osumania_map_analyser>

原项目采用 MIT License，许可文件位于 `vendor/mma/LICENSE`。

## 维护

更新步骤、测试清单和 GitHub Pages 同步方法见 [更新指南.md](./更新指南.md)。
