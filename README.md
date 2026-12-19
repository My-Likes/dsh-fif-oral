# dsh-fif-oral

DeepSeek Harness 插件：自动完成 **FiF 口语训练系统**（fifedu.com）的 **AI 任务**——听力按接口答案回填提交，朗读用 TTS 注入麦克风逐句录音提交。

## 功能

| 关卡类型 | 做法 |
| --- | --- |
| 听力（热身训练 / 视听学习） | `getLevelInfo` 接口自带 `right_answer`，按题填涂后一次提交。支持**单选、判断（TRUE/FALSE）、多选、填空、匹配**五类题型；答案缓存到 `answers.json` 可复用 |
| 朗读（边听边读 / 小试牛刀 / 你问我答 / 热词解析 / 报告语录等） | TTS 逐段合成 → 注入 `getUserMedia` 冒充麦克风 → 每轮录音自动播放 → 点「结束录音」→ 平台 AI 评分 |

`fif_run` **默认只做听力**（`mode=listening`），朗读关卡直接跳过；`mode=all` 或 `mode=reading` 才会用 TTS。

## 它怎么绕开"要真实麦克风"

不装虚拟声卡、不用 VB-CABLE、不需要 pulseaudio：

1. 浏览器启动时 `addInitScript` 注入脚本（`lib/mic-inject.js`）；
2. 脚本覆盖 `navigator.mediaDevices.getUserMedia`，返回一个 `MediaStreamAudioDestinationNode` 造出来的合法 `MediaStream`；
3. 插件把 TTS 合成好的音频用 `AudioContext.decodeAudioData` 解码后推进队列，网页每调用一次 `getUserMedia`（即每轮录音）就播一条；
4. 轨道里混了 -64 dBFS 白噪，避免前端把"完全静音"判成没有输入。

逐句朗读（边听边读）是每轮 `getUserMedia` 消费一条；单轮问答（你问我答 / 小试牛刀）把多段文本打包成一次播放。

## 实测结果（2026-12，真实账号，10 个任务）

| 关卡 | 结果 |
| --- | --- |
| 听力（20 关） | 全部 100 |
| 整段朗读（边听边读 / 关键表述 / 重要概念 / 报告语录） | 92–100 |
| 问答（小试牛刀 / 你问我答） | 66–100，取决于稿件长度与作答时限 |

10 个任务、20 个单元完成度全部 **100%**。

## 安装

需要 Node 20+ 和 Chrome / Edge（二选一）。

```powershell
git clone https://github.com/My-Likes/dsh-fif-oral
cd dsh-fif-oral
npm install --omit=dev

# 默认使用 <DSH_HOME>\profiles\desktop。使用 web 时先执行 $env:DSH_PROFILE = 'web'
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1

# 卸载
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Uninstall
```

装完重启 DSH，对话里出现 `fif_*` 工具即生效。

**为什么不用 pnpm install**：DSH 运行时占着 `profile/node_modules`，`pnpm install` 会卡在
`ERR_PNPM_PACKAGE_MANAGER_REMOVE_MODULES_DIR`（拒绝访问）。插件自己的依赖（`playwright-core`）
在本仓库 `node_modules` 里，junction 之后 Node 从插件目录向上解析即可，不需要动 profile 的依赖树。

`install.ps1` 做的事：

1. 在 `<DSH_HOME>\profiles\<name>\node_modules\dsh-fif-oral` 建 junction 指向本仓库；
2. 在 profile 的 `cordis.patch.yml` 写入标记块。重装保留自定义配置和启停状态，自动合并 1.1.0 遗留的重复开关；
3. 首次修改前备份成 `cordis.patch.yml.bak-fif-oral`。

### 启停

插件是手工挂载的（junction + patch），**不会出现在 DSH 的插件管理列表里**，这是正常的。日常启停用开关脚本。profile 启用 `patchReload=live` 时可热生效，否则请重启 DSH：

```powershell
node scripts/toggle.mjs off   # 停用：fif_* 工具消失，浏览器随之关闭
node scripts/toggle.mjs on    # 启用：fif_* 工具回来，配置原样保留
node scripts/toggle.mjs       # 查看状态
```

**升级提示**  安装、卸载和开关现在都默认使用 `desktop`。原先用 `web` 的用户请在运行命令前设置 `$env:DSH_PROFILE = 'web'`。自定义 DSH 主目录用 `DSH_HOME`。如安装时用 `-ProfileRoot` 指定了完整路径，卸载时也传入同一路径，开关可用 `node scripts/toggle.mjs off "D:\path\to\profile"`。完整路径优先于环境变量。

## 使用

```
fif_open            # 弹出浏览器，手动登录一次（cookie 存进 dataDir/profile）
fif_enter           # 登录后点一次「FiF口语训练系统」入口，把 token 写进 localStorage
fif_status          # 确认 auth.ok=true，表示用户接口验证成功
fif_tasks           # 列出进行中的 AI 任务
fif_task {taskId}   # 看单元/关卡/题型/当前分数
fif_run             # 后台跑听力（朗读关卡跳过）
fif_status {"progressOnly":true,"waitSeconds":15}  # 只查本地进度，最多等 15 秒
fif_close           # 关浏览器，释放 profile 锁
```

`fif_run` 的 `mode`：`listening`（默认）只做听力；`reading` 只做朗读；`all` 两类都做。`taskId` 省略则跑所有进行中任务。

`fif_status` 中的 `auth.hasToken` 仅表示本地存有令牌。若 `auth.ok` 为 false，请查看 `auth.error`，检查网络或重新登录。后台进度中的 `done`、`failed` 和 `skipped` 分别统计完成、失败和跳过的关卡，`results` 只保留最近 40 条。达到目标分或题型不匹配的关卡不占用 `maxLevels`。有失败关卡时最终阶段为 `failed`，主动停止时为 `stopped`。

### 减少发给模型的 token

默认精简工具显示给模型的 JSON。直接调用工具 `execute()` 仍返回原有的结构化数据。需要详情时，单次传入 `{"full":true}`，或者在插件配置中设置 `compactOutput: false`。单次参数优先。

| 场景 | 调用方式与返回内容 |
| --- | --- |
| 只查进度 | `fif_status {"progressOnly":true,"waitSeconds":15}` 不访问浏览器和登录接口。任务结束会提前返回。省略 `waitSeconds` 则立即返回，上限 30 秒，超时不会停止任务 |
| 检查登录和排障 | `fif_status` 仍验证登录，默认显示最近 3 条日志和 3 条关卡摘要，并保留最近 40 条结果中最后一次失败的摘要。传 `full: true` 查看最多 20 条日志和 40 条结果。更多日志可用 `fif_log` |
| 任务列表与详情 | `fif_tasks` 默认省略重复的 `raw`，`fif_task` 默认省略 `preview`。两者均可传 `full: true` 查看 |
| 启停与探针 | `fif_run` 和 `fif_stop` 的状态使用相同的关卡摘要。`fif_probe` 的两份快照相同时只显示 `before` 和 `afterSameAsBefore: true`。三者均支持 `full: true` |

模型端文本仍有 60,000 字符上限。超出时会返回含 `truncated: true`、`totalChars` 和文本预览的有效 JSON。实际 token 消耗取决于模型、任务内容和调用次数。

### 自定义朗读稿（停顿标记）

朗读稿里可以插 `<#秒数#>` 控制停顿，交给 TTS 引擎解释：

- 句内短停 `<#0.25#>`，转折或换气 `<#0.45#>`，较长意群之间 `<#0.60#>`；短句直接读完
- 指定时长的逗号用停顿标记**替换**，避免停顿叠加
- 年份、人名、常见词组尽量连读；长句在完整意群结束后再停

格式见 `scripts/pause-scripts.example.json`。写好后用调试服务器批量执行：

```powershell
$env:FIF_PROFILE_DIR = "$env:USERPROFILE\.dsh\fif-oral\profile"   # 复用已登录的 profile
$env:FIF_TTS_ENGINE = 'minimax'; $env:FIF_TTS_VOICE = '<voice_id>'; $env:MINIMAX_API_KEY = 'sk-...'
node test/serve.mjs                       # http://127.0.0.1:8901
node scripts/run-task.mjs my-scripts.json # 另开窗口
```

`test/serve.mjs` 与插件共用同一套 lib，可在不重启 DSH 的情况下交互式驱动（`/status` `/enter` `/tasks` `/task` `/level` `/solve` `/probe` `/close` 等）。

调试服务只监听本机，请勿转发到公网。仅 `/status` 和 `/pages` 支持 GET。其余接口需 POST 并设置 `Content-Type: application/json`，无参数时发送 `{}`，请求体上限 1 MiB。`/eval` 默认关闭，仅在可信的本机调试环境中可通过 `FIF_DEV_ALLOW_EVAL=1` 临时启用。

## 工具清单

| 工具 | 作用 |
| --- | --- |
| `fif_status` | 浏览器 / 登录态 / 后台进度 / 最近日志 |
| `fif_open` | 启动持久化浏览器（首次手动登录） |
| `fif_enter` | 平台首页点「FiF口语训练系统」入口，刷新 token |
| `fif_login` | 账号密码自动登录并抓 token |
| `fif_tasks` | 进行中的 AI 任务列表 |
| `fif_task` | 任务结构：单元 → 关卡（题型、分数、朗读段数） |
| `fif_probe` | 打开关卡页 dump 真实 DOM / 接口内容（改版排查用） |
| `fif_run` | 后台执行：`mode=listening\|reading\|all`，默认 listening |
| `fif_stop` | 停止后台任务 |
| `fif_log` | 查看运行日志 |
| `fif_voices` | 当前音色；edge 引擎时列出英文音色 |
| `fif_doctor` | 体检：浏览器内核、TTS 引擎、音色、登录态 |
| `fif_close` | 关闭浏览器、释放麦克风与 profile 锁 |

## 配置

`cordis.patch.yml`（或 profile 的 `cordis.patch.yml` 里同 id 覆盖）：

```yaml
- id: fif-oral
  name: dsh-fif-oral
  config:
    browser:
      channel: auto          # auto | chrome | msedge | chromium
      headless: false        # 建议 false：首次登录要看窗口
      profileDir: ""         # 默认 <dataDir>/profile
    tts:
      engine: edge           # edge | minimax | sapi（离线兜底）
      voice: en-US-AriaNeural
      rate: "+0%"            # minimax 引擎按百分比换算成 speed
      pythonPath: python     # edge 引擎用；也可以是 ["python","python3","py"] 依次探测
      # minimax 引擎专用
      minimaxApiKey: ""      # 或环境变量 MINIMAX_API_KEY
      minimaxModel: speech-02-hd
      minimaxBaseUrl: https://api.minimaxi.com
      minimaxGroupId: ""     # 部分账号需要
    dataDir: ""              # 默认 ~/.dsh/fif-oral
    targetScore: 60          # 关卡分数 ≥ 它则跳过
    maxLevels: 0             # 0 = 不限制
    compactOutput: true      # 默认给模型显示摘要，false 显示详情
```

### 用自己的克隆音色

1. 录一段 10 秒 ~ 5 分钟的英文（mp3 / m4a / wav，≤20MB，安静环境、正常语速）；
2. 克隆：

   ```powershell
   $env:MINIMAX_API_KEY = 'sk-...'
   node scripts/minimax-clone.mjs 我的录音.mp3            # 第二个参数可自定义 voice_id
   ```

3. 把返回的 `voice_id` 填进 `tts.voice`，`engine` 改 `minimax`，重启 DSH。

`fif_doctor` 会实际合成一句做探测。想确认某段音频到底是不是这个音色：

```powershell
node scripts/verify-voice.mjs 某段.mp3 <voice_id> English_expressive_narrator "这段音频朗读的原文"
```

MiniMax 合成是非确定性的，逐字节比对不适用；脚本用梅尔频谱指纹比对，待测音频应与目标音色的相似度明显高于对照音色。

## 接口（逆向所得）

| 用途 | 端点 |
| --- | --- |
| 用户信息 | `GET https://www.fifedu.com/iplatform-zjzx/common/connect` |
| 任务列表 | `POST https://moral.fifedu.com/kyxl-app/stu/task/teaTaskList` |
| 任务详情 | `POST https://moral.fifedu.com/kyxl-app/task/stu/teaTaskDetail` |
| 单元关卡 | `GET https://moral.fifedu.com/kyxl-app/stu/column/stuUnitInfo?unitId=&taskId=` |
| 关卡内容（含答案） | `POST https://moral.fifedu.com/kyxl-app/column/getLevelInfo` |
| 挑战提交 | `POST https://moral.fifedu.com/kyxl-app-challenge/evaluation/submitChallengeResults` |

鉴权头：`Authorization: Bearer <localStorage.Authorization>` + `source: <localStorage.source>`。

听力答案位置：`data.content.moshi[name=挑战].question.qcontent.item[].questions[].right_answer`
（选项在同级 `answer[0].choise_list[].choise_name / title`；填空题多个备选答案用 `;` 分隔，取第一个）。
朗读文本：`title` 是英文原文；中译英 / 问答类题目的英文参考在 `text` / `title_cn` 字段。

## 页面结构要点（2026-12 快照）

- 关卡容器：`student-h5/#/pages/webView/testWebView/testWebView?...&gId=<levelId>`
- 听力题：`listen/index.html` frame，每题 `.ti_container`；单选 `.van-radio`（`<em>A</em>` 是题号，判断题无 em、文本为 TRUE/FALSE），多选 `.van-checkbox`，填空 `span.contentInput` + 底部 `#fillInput`，匹配 `div[id^=contentInput_]` + `#footBox`；提交按钮 `#topWrap .top_control a`，提交后跳 `listen/report.html`
- 朗读题：`assessment/#/dekaronData/dekaronMain` frame，`.el-tabs__item`「挑战」→ `button`「开始挑战」→ `button.taste-button`「结束录音」，完成后跳 `dubbingScene` 成绩单。练习 / 挑战两个 tab 有同名隐藏按钮，点击时要选可见的那个。

## 依赖

| 依赖 | 是否必需 | 说明 |
| --- | --- | --- |
| Node 20+ | 必需 | DSH 自带运行时即可 |
| `playwright-core` | 必需 | npm 依赖，安装时自动拉取 |
| Chrome / Edge | 必需（二选一） | 默认 `channel: auto`，按 chrome → msedge → 内置 chromium 顺序探测 |
| MiniMax API Key | 用克隆音色时必需 | `engine: minimax`；走 HTTP，不需要 Python |
| Python 3 + `edge-tts` | 可选 | `engine: edge` 时用；`python -m pip install --user edge-tts`，缺失时自动回退 Windows SAPI |
| ffmpeg | **不需要** | 音频解码在浏览器里用 `decodeAudioData` 完成 |

## 本地验证

在源码目录执行 `npm ci` 后运行 `npm test`。测试使用临时 profile、模拟接口和本机回环地址，不访问 FiF，不调用付费 TTS。单独检查插件加载可运行 `npm run check`。

可选的 `npm run test:browser` 使用无头 Chromium 和本地拦截的测试页面，检查登录页与浏览器生命周期。使用本机浏览器时设置 `CHROMIUM_PATH` 为其可执行文件路径，否则需要安装 Playwright 的 Chromium 内核。

## 打包与发行

插件是标准的 DSH bundle 包（`package.json` → `dsh.bundle.patch` → `cordis.patch.yml`）：

```powershell
# A. 从本地目录（开发）
dsh plugin --profile desktop add link:D:\path\to\dsh-fif-oral

# B. 从 tarball（离线分发）
npm pack                                     # → dsh-fif-oral-1.1.0.tgz
dsh plugin --profile desktop add file:D:\path\to\dsh-fif-oral-1.1.0.tgz

# C. 从 npm / git（公开发行）
dsh plugin --profile desktop add dsh-fif-oral
dsh plugin --profile desktop add github:My-Likes/dsh-fif-oral
```

### 发布到 npm

```powershell
npm login
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\publish.ps1 -DryRun   # 预检
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\publish.ps1           # 发布
```

`publish.ps1` 会先校验：npm 是否登录、版本号是否已被占用、`npm pack` 内容里有没有混进
`data/`（**含登录 cookie，绝不能发布**）、`node_modules/`、`test/`。任何一项不过直接退出。

### 进插件市场

把 `scripts/market-index.example.json` 里的 `repository` / `commit` / `publishTimestamp` 改成真实值，放到任意静态托管（GitHub Pages 即可）作为 `index.json`，然后在 DSH 设置里把这个 URL 加进索引列表。

## 已知限制

- 问答类关卡有约 30–40 秒作答时限，长稿读不完会拉低语义分；朗读按正常语速提交，不做提速。
- 平台改版会破坏选择器；`fif_probe` 用来重新抓结构。
- 插件只处理听力与朗读；角色扮演等题型未覆盖。
