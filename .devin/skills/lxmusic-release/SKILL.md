---
name: lxmusic-release
description: lx-music-mobile 本项目的打包与正式发版流程。当用户要求构建调试包/正式包、发布新版本、bump 版本号、打 tag、触发 GitHub Actions 发版，或询问应用内更新弹窗/更新清单/SHA-256 校验时使用。
---

# lx-music-mobile 打包与发版指南

本项目（lxmusic-android，fork 自 lx-music-mobile）的构建与发版知识汇总。
**版本号唯一来源是 `package.json`**（`version` + `versionCode`），Gradle 通过
`android/app/build.gradle` 里的 JsonSlurper 直接读取，不要改别处。

## 一、本地调试包（开发自测）

```powershell
cd D:\code\GithubProject\lxmusic-android
npm start                                          # Metro (8081)，只需起一个
npx react-native run-android --active-arch-only    # 编译 x86_64 debug
```

- 环境变量已用 setx 持久化（JAVA_HOME / ANDROID_HOME / GRADLE_USER_HOME），细节见根目录 AGENTS.md
- MuMu 模拟器：`adb connect 127.0.0.1:16384` → `adb -s 127.0.0.1:16384 reverse tcp:8081 tcp:8081`
- CLI 偶尔因 APK 文件名不匹配安装失败时手动安装：
  `adb -s 127.0.0.1:16384 install -r android/app/build/outputs/apk/debug/lx-music-mobile-v<版本>-x86_64.apk`
- npm 已配 npmmirror 源；`patches/` 里有 react-native-fs 的关键修复，postinstall 自动打补丁，勿删

## 二、正式版发版（CI 全自动，tag 控制）

**触发方式：只有推送 `v*` tag 才打包**。平时 `git push origin main` 只推代码、不构建。
完整步骤：

```powershell
cd D:\code\GithubProject\lxmusic-android

# 1. bump 版本：package.json 的 version（如 1.9.4）+ versionCode（必须递增）
#    同时更新 publish/changeLog.md（CI 直接用它做 Release 正文）

# 2. 提交并推代码（此步不触发构建）
git add -A; git commit -m "bump 1.9.4"; git push origin main

# 3. 打 tag 推送——这才触发正式版打包
git tag v1.9.4
git push origin v1.9.4
```

### CI 自动完成的事（.github/workflows/release.yml）

1. **守卫**：tag 版本与 package.json 不一致直接失败（防同名不同内容）
2. 用 secrets 的 keystore 签名构建 5 个 ABI（arm64-v8a/armeabi-v7a/x86_64/x86/universal）
3. 本仓库创建 Release；updates 分发仓 `libai6666/lxmusic-android-updates` 创建同名 Release
4. `publish/genUpdateManifest.js` 计算每个 APK 的 SHA-256 写入 `latest-android.json`
5. **最后**才把清单推到分发仓 main 分支（保证客户端看到新版本时 APK 已可下载）

### 前置条件（发版失败先查这里）

| 检查项 | 位置 |
|---|---|
| `UPDATES_REPO_TOKEN` secret 未过期 | 本仓库 Settings → Secrets（需对分发仓有 contents:write 权限的 PAT） |
| 签名 secrets（KEYSTORE_*） | 同上 |
| versionCode 已递增 | package.json（Android 要求单调递增） |
| tag 版本 == package.json 版本 | 否则 CI 守卫拒绝构建 |

## 三、应用内更新链路（排查更新问题时读）

- **能收到弹窗的客户端**：v1.9.2 及以上（该版本起更新检查自托管）；
  ≤1.9.1 指向原上游 lyswhut，永远收不到本项目的更新，只能手动重装
- 客户端启动时竞速拉取分发仓 `latest-android.json`（ghfast.top 等国内代理 + jsDelivr 兜底），
  清单版本高于本机则弹窗；`src/utils/version.js` 与 `src/core/version.ts`
- 用户确认后**按顺序尝试国内代理下载 APK**（ghfast.top → gh-proxy.net → gh-proxy.com → ghproxy.net → 直连），
  下载完成强制 SHA-256 校验（清单有 hash 时），不匹配拒绝安装——代理是中间人位置，hash 不可省略
- ABI 选择逻辑：按设备支持的 abi 取清单 assets 里对应项，无则 universal

## 四、常见坑

1. **不要**在没 bump 版本号的情况下重复推同名 tag——Release 会被覆盖成同名不同内容的 APK
2. 调试构建时若 Metro 报 EADDRINUSE，是重复起了 Metro，不是应用 bug
3. 模拟器上 wy/mg 音源下载可能因 NAT 链路质量停滞，这不是应用 bug，真机验证为准
4. 热重载红屏（module failed to load）多为开发期 Metro 增量状态问题，冷启动正常即非代码 bug
