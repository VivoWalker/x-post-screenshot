# 验证截图与录制

在仓库根目录用 Node.js 22.13 或更新版本运行以下命令。单元测试使用 Node 自带的测试工具，Firefox 构建测试会创建临时目录并核对产物。

```sh
node --test tests/*.test.js
node build-firefox.js
```

浏览器测试需要 Python 3、Python Playwright 和 Chromium。运行 `python tests/browser_smoke.py`。若 Chromium 不在 PATH，可设置 `CHROMIUM` 为浏览器可执行文件的路径。MP4 音视频流及同步检查需要 PATH 中的 ffprobe。缺少该工具时，浏览器仍运行录制和容器检查，音视频流用例标为跳过。

浏览器用例使用本地拦截的 X 页面、真实 Canvas、Async Clipboard、MediaRecorder 和音视频轨道。扩展消息通过测试适配器传递，录屏输入来自 Canvas 与 Web Audio。ffprobe 检查 MP4 中的两种流、输出尺寸与首尾包时间差。Node 用例模拟标签页切换、后台消息、下载与编码异常。

设置环境变量 `XSHOT_BROWSER=firefox` 并执行 `python -m playwright install firefox` 可在 Firefox 引擎中运行下面两组测试。默认使用 Chromium。后台 PNG 有两组独立的浏览器用例，分别验证帖子数据提取及补齐、分享卡片排版及输出尺寸。使用相同的 Python Playwright 和 Chromium 环境运行。

```sh
python tests/post-snapshot-smoke.py
python tests/post-render-smoke.py
```

[性能、历史回归与不变量审计](audit.md)包含选帖基准命令、属性测试覆盖和已复现的反例。

运行 `python tests/png_bench.py --base e99dc81 --samples 5` 可对比后台 PNG 性能。脚本使用本地样例模拟图片请求，分别测量 DOM 读取和读取到 PNG 编码完成的中位耗时，并核对新旧输出尺寸与 RGBA 像素哈希。计时不包含扩展消息和剪贴板写入。

### Chrome 发行目录集成测试

执行 `python -m playwright install chromium` 后运行 `python tests/extension_smoke.py`。可设置 `EXT_CHROMIUM` 指向支持加载扩展的 Chromium 可执行文件。测试在临时配置中装入实际构建的 Chrome 扩展，由 Service Worker 启动选帖，在本地模拟的 X 详情页连续验证 12 次不同宽度的截图、尺寸、回复区排除、原页状态、队列清空及离屏文档数量。仅在隔离的 CI 中设置 `XSHOT_TEST_CLIPBOARD=1` 逐次检查剪贴板，并在首尾两次同时验证下载，该选项会写入系统剪贴板。

## 0.9.7 自动化验收范围

| 环境 | 测试内容 |
| --- | --- |
| Chrome 与 Playwright Firefox | 本地 X 结构样例覆盖长正文、引用轮播、链接卡片、四图网格、回复框排除。浅色 1.25 和深色 1.5 使用浏览器 DPR 模拟，网格按 1、1.25、1.5、2 倍输出并检查 PNG 像素 |
| 打包后的 Chromium 扩展 | `python tests/extension_smoke.py` 在独立配置中加载打包目录，核对命令注册、选项与 popup 布局的设置互读、模拟拒绝权限及无权限时的静态回退、12 次截图与离屏重建。仅在隔离 CI 中设置 `XSHOT_TEST_CLIPBOARD=1` 读写剪贴板，本地默认只测下载 |
| Chrome 和 Chromium 扩展处理页 | 测试注入拒绝录制、清理后重试和真实 MP4 编码。扩展测试在标签页加载打包的 offscreen.html。ffprobe 核对尺寸、音视频轨道各自跨度超过 0.5 秒、首尾包时间戳差分别小于 250 ms |
| 标准 Firefox | 安装 Selenium 4.32.0 和 geckodriver 后执行 `npm run build:firefox`、`python tests/firefox_extension_smoke.py`。临时安装 dist/firefox，核对快捷键、设置持久化、隐藏 MP4。另设 `XSHOT_EXTENSION_ROOT=dist/firefox` 和 `XSHOT_BROWSER=firefox` 对构建产物运行两组 Playwright 测试 |

## 需人工实机确认（登录 X）

自动化不覆盖真实账号时间线、浏览器工具栏弹窗、物理快捷键冲突、原生授权对话框的同意与撤销、真实 tabCapture 音源、系统缩放与签名安装。Firefox 的真实剪贴板和下载也需手测。下表列出验收步骤和预期结果，不代表已通过。

| 场景 | 执行步骤 | 验收结果 |
| --- | --- | --- |
| 安装和选帖 | Chrome 加载根目录。Firefox 临时加载构建产物的 manifest。在选项页改键，通过快捷键和图标各选一次帖子 | 可以进入和退出选择，悬停高亮正常 |
| Chrome 后台 PNG | 开启后台生成，分别选长帖、多图和回复。点选后立即切帖、滚动或切换标签页。选一条带未展开内容的帖子。分别验证可用及不可用的扩展后台剪贴板接口 | 选帖提示显示“后台 PNG”，图片复制到剪贴板，原页面保持可操作。补载只在临时标签页执行，临时标签页在结束后关闭 |
| 剪贴板和拼接 | 选一条跨三屏、含文字和彩色图片的长帖，在 100%、125%、150% 缩放下截图并粘贴到图像编辑器 | 内容覆盖首尾，分段处文字连续，没有工具栏、提示或残留的高亮 |
| 原网页截图的切页与取消 | 关闭后台生成，在剪贴板放入可识别文本。截长帖时切到另一标签页后立即切回。分别重复按 Esc、切换窗口、刷新和关闭原标签页 | 剪贴板仍是原文本。原页面如仍存在，应恢复滚动位置和图库。下一次截图成功 |
| 中断恢复 | 截取多图长帖或录制过程中终止扩展的后台 worker，再等待数秒并重新尝试 | 页面恢复，校准点消失，录屏指示结束，下一次截取成功 |
| 懒加载与回复 | 打开带引用帖的回复详情，选回复。对图库使用慢速网络并阻止一张可见图片，再恢复加载后重试 | 图片未齐时报错。重试的 PNG 包含预期主帖、回复及全部配图，引用卡片保留原布局 |
| Chrome 视频 | 在选项页关闭 MP4 录制，单选视频帖并粘贴 PNG。开启录制并重新打开选项页确认设置已保存。各选一条短视频和一条超过 30 秒的视频，先调到中间位置，分别从静音播放及暂停状态录制。用有明显声画同步点的素材播放下载结果 | 关闭时得到含视频静态画面的 PNG。开启后保存到下载目录的 X-Post-Video 子目录。校准点不进入成片，音画对齐。长视频约 30 秒，页面恢复录制前的时间、音量和播放状态 |
| 音轨与下载异常 | 测试原本无声的素材，在可控制的环境中禁用标签页音轨，另一次在浏览器下载面板取消下载 | 无声素材保持无声，缺少标签页音轨时有错误提示。下载中断不会提示保存成功。后续任务可执行 |
| 录制中断 | 播放时移动视频、调整窗口、暂停或长时间阻塞视频加载 | 报错并停止录制，页面恢复。设备资源可供下一次录制使用 |
| Firefox 视频 | 临时加载 Firefox 包，选择原本正在播放的视频，再对暂停的视频重复一次 | 两次均可粘贴静态 PNG，音量和播放状态恢复 |
