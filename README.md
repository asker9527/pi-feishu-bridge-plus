# Pi Feishu Bridge Plus

非官方增强版：从飞书私聊控制 Pi 的 Plan / Build 模式，在手机上审核计划，在同一台电脑的 Pi 终端继续工作。基于 [suveng/pi-feishu-bridge](https://github.com/suveng/pi-feishu-bridge) 0.8.77 和 [janvitos/pi-plan-build](https://github.com/janvitos/pi-plan-build) 0.1.120，非上述项目官方发布。仅提供源码，不发布 npm 包。

## 能做什么

- 直接派发 `/plan`、`/build`，不把切换命令发送给模型。回复卡底部显示模式。
- 原生 `plan_exit` 审批卡支持继续规划、在当前会话执行、分步执行。长计划分页；仅接受对应私聊账号的按钮选择。切换模式不等于批准实施。
- 可选本地扩展每秒检查一次绑定的会话文件，空闲时补入已保存的飞书问答和已发布的计划状态，不触发额外模型回复。本地改动由桥接在下一次飞书请求时加载。

## 安装

需要 Git、Node.js 22.19+（22.x）或 24+、已配置的 Pi CLI。测试使用 Pi 1.10.0。以下命令适用于 Bash / Git Bash，使用默认全局 Pi 目录。先用 `pi list` 确认现有插件；如已安装原版桥接，先在 Pi 中停止 `/feishu stop`，再禁用原版，避免两份同时连接。工作区配置无需提交或复制到源码目录。

```bash
git clone https://github.com/asker9527/pi-feishu-bridge-plus.git
cd pi-feishu-bridge-plus
npm ci --ignore-scripts
pi install "$PWD"
pi install npm:@janvitos/pi-plan-build@0.1.120
```

### 启用 Plan & Build

增强命令需要给 **Pi 实际加载的全局插件** 打补丁，不是本仓库 `node_modules` 内用于测试的副本。确认 `pi list` 指向上述 npm 版本；若已改过源文件，先备份。仅当检查通过时应用：

```bash
plan_dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/npm/node_modules/@janvitos/pi-plan-build"
patch_file="$PWD/patches/pi-plan-build-0.1.120.patch"
git -C "$plan_dir" apply --check "$patch_file" && git -C "$plan_dir" apply "$patch_file"
```

更新或重装插件可能覆盖补丁。若命令提示版本不兼容，核对安装来源和版本，不要强行应用。补丁为全局插件增加模式状态上报和受信任工作区的计划同步事件。回退时先停桥接，运行 `git -C "$plan_dir" apply -R --check "$patch_file" && git -C "$plan_dir" apply -R "$patch_file"`，再移除同步扩展并禁用本包。

### 启用本地同步

把 `extras/feishu-sync.ts` 复制到**实际工作区**的 `.pi/extensions/feishu-sync.ts`（如已存在请先比对）。打开该可信工作区，运行 `/reload`。首次使用按 [桥接配置指南](docs/bridge.md) 运行 `/feishu setup` 和 `/feishu start`；已有机器人执行 `/feishu restart`。在飞书用 `/resume` 选择与本地相同的会话。

1. 在机器人私聊中单独发送 `/plan`，不要引用其他消息或附带任务内容。两端应显示 Plan。
2. 另发需求，请 Pi 制定计划。若需要分步执行，要求在 `## Implementation Steps` 下列出编号步骤。完整阅读审批卡再选择；分步模式需另发“开始第 1 步”，不会自动开始下一步。
3. 用 `/plan show` 查看正文和进度，`/plan list` 查看状态，`/plan history` 查看历史。`/plan new` 手动新建计划；`/build` 只切换模式。飞书不支持转移到新会话审批。

## 权限与限制

这是远程控制本机编码代理的桥接，不是沙箱。只授权可信用户，优先使用私聊；使用 webhook 时配置并验证回调身份，不要暴露未验证的回调地址。Plan 不是 shell 权限边界。同步会把问答写入本地 Pi 会话，**不会**从飞书服务器下载完整聊天记录。仅支持单个私聊绑定同一会话文件，依赖工作区 `.pi/feishu/state.pi.json`，没有跨进程写锁；避免两端同时编辑或审批。不要提交 `.pi/feishu/`、令牌或会话文件。

## 开发与验证

```bash
npm run check
npm test
npm run test:plan
```

上游套件依赖 POSIX 路径和进程语义，建议使用 Linux / WSL。增强集成测试使用临时工作区、真实 Pi SDK、临时打补丁的 Plan & Build 副本和模拟飞书传输，不需要飞书或模型凭据。

## 来源与授权

- 桥接源码、测试、资源及指南节选来自 [suveng/pi-feishu-bridge@3d8ad9a](https://github.com/suveng/pi-feishu-bridge/tree/3d8ad9ab5ab9d1cf296d32b1bde0541fc969e324)，保留其 `package.json` 的 MIT 声明。上游注明源自 AX1202 的 `ax-feishu-bridge`。该版本未附独立 LICENSE 文件。
- 配套补丁基于 [@janvitos/pi-plan-build 0.1.120](https://www.npmjs.com/package/@janvitos/pi-plan-build/v/0.1.120)，原许可见 [patches/LICENSE.pi-plan-build](patches/LICENSE.pi-plan-build)。
- 本仓库的新增改动按 [MIT](LICENSE) 提供。仅包含公开源码及增强文件，不包含本机配置和运行数据。
