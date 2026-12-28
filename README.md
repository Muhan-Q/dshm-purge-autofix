# dshm-purge-autofix

为 HarmonyOS 端侧 DSHM（DeepSeek Harness Mobile / ondevice）准备的伴生 bundle。

它做两件事：

1. **固定宿主定位**：在 DSH 进程启动时，把当前 DSHM 核心的 `@deepseek-ai` 目录写进
   `DSH_BASE`，让 [dsh-purge-community](https://github.com/kingcharleslzy-ai/dsh-purge)
   在自身更新替换 `lib/instance.js` 之后仍能定位到宿主。
2. **自动补 #78 锚点**：DSH 升级后 dsh-purge 的
   `#78 OVERLAY_RESTORE_FROM_BAK` 可能因为 `loadOverlayPatches` 签名变化而报「锚点漂移」。
   本插件直接在当前核心的 `dsh-app-boot/lib/index.js` 里补上
   `.dshpurge.bak` 回退，并写入 dsh-purge 的 marker
   `[dsh-purge] restore missing overlay from bak`，让 dsh-purge 的 `skipIfMarked` 判定
   #78 已应用。它不依赖 dsh-purge 的补丁表文本，因此 dsh-purge 更新后仍能生效。

## 背景

`dsh-purge` 的 `currentHost()`（`lib/instance.js`）只认三条路：

1. `env.DSH_BASE`
2. `env.PURGE_DSH_CLI`
3. `packageAbove(process.argv[1])`

DSHM 宿主是应用进程内嵌 node，`/proc/<pid>/cmdline` 只有应用名，没有 `argv[1]`，
第 3 条永远失败；而宿主不会主动给 `DSH_BASE`。`dsh-purge` 每次大版本更新又会整包替换
`lib/instance.js`，之前对它的本地补丁会失效。

这个 bundle 不改 `dsh-purge` 的任何文件，只负责在每次进程启动时提供正确的 `DSH_BASE`。

## 工作方式

- 模块导入期读 `process.env.DSHM_CORE_DIR`，得到
  `<core>/node_modules/@deepseek-ai`，校验含 `dsh-agent-instructions/lib` 后写入
  `process.env.DSH_BASE`;
- 读不到 `DSHM_CORE_DIR` 时，回退扫描 `<DSH_HOME>/../cores/*` 中版本号最高的有效核心；
- 随后检查当前核心的 `dsh-app-boot/lib/index.js`：若 `loadOverlayPatches` 没有
  `.dshpurge.bak` 回退，就在 `catch` 里补上，并写入 marker；
- 之后每 30 秒复查一次（覆盖 DSH 运行时覆盖文件或环境被改的情况）；
- 日志写到 `$DSH_HOME/dshm-purge-autofix.log`。

## 安装

在装有 DSHM 插件的 DSH 里：

```
plugin_manager install_bundle target="dshm-purge-autofix"
```

或者使用 DSHM 的「设置 → 插件」/ 插件市场按包名安装。
（DSHM 的端侧安装器不接受本地目录，所以需要发布到 npm 或 GitHub 后按包名/仓库地址安装。）

安装后重启 DSHM（或让 DSH 重新加载该 bundle）。

## 验证

1. 重启后打开 `dsh-purge` 状态页；
2. 应显示核心版本而不是「未定位宿主」，且 #78 不再显示锚点漂移；
3. `$DSH_HOME/dshm-purge-autofix.log` 中出现：

```
[dshm-purge-autofix pid=...] 已设置 DSH_BASE = .../cores/.../node_modules/@deepseek-ai
[dshm-purge-autofix pid=...] 已补 #78 overlay .bak 回退并落下 marker = .../dsh-app-boot/lib/index.js
```

## 说明

- 不依赖 dsh-purge 版本；dsh-purge 更新后不需要重新打 `instance.js` 补丁；
- 只使用 node 内置模块，无额外依赖；
- 若 DSHM 大版本升级重置了 profile 的 `package.json`，可用 npm 包名重新安装本 bundle；
- 与 `dsh-purge` 自带的 `DSH_BASE` 选择器兼容，不会覆盖已存在且有效的 `DSH_BASE`；
- 直接修改的是当前核心的 `dsh-app-boot/lib/index.js`（与 dsh-purge 打补丁的同一范围），
  DSH 核心更新后该文件会被新版本替换，插件会在下次启动时重新补上。

## License

MIT
