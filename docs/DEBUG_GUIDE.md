# lx-music-mobile 调试指南（MuMu 模拟器 / 真机）

> 本机环境已配置完成，详见 [AGENTS.md](../AGENTS.md)。本文档是日常调试操作手册。
> 环境打包构建相关问题见 [BUILD_GUIDE.md](./BUILD_GUIDE.md)。

## 📋 目录

- [MuMu 模拟器调试](#mumu-模拟器调试)
- [真机调试](#真机调试)
- [日常开发循环](#日常开发循环)
- [调试工具](#调试工具)
- [异常排查速查](#异常排查速查)

---

## 📱 MuMu 模拟器调试

本机安装的是 **MuMu 12**（`D:\Program Files\Netease\MuMu`），实例 0 为 x86_64 / Android 12，adb 端口 `16384`。

### 每次启动模拟器后执行

```powershell
# 1. 启动模拟器（如果已关闭）
& "D:\Program Files\Netease\MuMu\nx_main\MuMuManager.exe" control -v 0 launch

# 2. 等待开机完成（约 30 秒，看到模拟器桌面后）连接 adb
adb connect 127.0.0.1:16384

# 3. 验证连接
adb devices
# 应显示: 127.0.0.1:16384   device

# 4. 端口转发（模拟器内的 localhost:8081 → 电脑的 Metro 服务）
adb -s 127.0.0.1:16384 reverse tcp:8081 tcp:8081
```

### 注意事项

- **模拟器每次重启后 `adb reverse` 会丢失，必须重新执行第 4 步**
- MuMu 多开时端口递增：实例 0 = `16384`，实例 1 = `16416`，以此类推
- 查看模拟器状态：`MuMuManager.exe info -v 0`

---

## 📲 真机调试

### USB 连接（推荐）

```powershell
# 1. 手机端准备：
#    设置 → 关于手机 → 连续点击"版本号" 7 次开启开发者选项
#    开发者选项 → 打开 "USB 调试"（部分手机还需开 "USB 安装"）

# 2. USB 连接电脑，手机弹窗点"允许 USB 调试"

# 3. 验证连接
adb devices
# 应显示: XXXXXX   device（若显示 unauthorized 请在手机上授权）

# 4. 端口转发（USB 直连即可，不要求同一 WiFi）
adb reverse tcp:8081 tcp:8081

# 5. 多台设备同时连接时，指定目标设备
npx react-native run-android --active-arch-only --deviceId=你的设备序列号
```

### 无线调试（Android 11+，无需数据线）

```powershell
# 手机：开发者选项 → 无线调试 → 使用配对码配对
adb pair 手机IP:配对端口        # 输入手机上显示的 6 位配对码
adb connect 手机IP:连接端口     # 连接端口在无线调试首页显示
# 之后操作与 USB 相同
```

真机 CPU 通常是 arm64-v8a，`--active-arch-only` 会自动识别架构，无需改配置。

---

## 🔄 日常开发循环

模拟器和真机通用流程：

```powershell
cd D:\code\GithubProject\lxmusic-android

# 终端 1：启动 Metro（保持窗口运行）
npm start

# 终端 2：构建安装（首次或修改了 android/ 原生代码后执行）
npx react-native run-android --active-arch-only
```

也可以直接运行 `.\dev-start.ps1` 按菜单操作（脚本已配置好环境变量）。

### 开发体验

- **只改 JS/TS 代码**：保存后自动热更新（Fast Refresh），无需重新构建
- **手动刷新**：设备上连按 `R` 键，或执行 `npm run menu` 打开开发者菜单选 Reload
- **改了原生代码**（android/ 目录）：重新执行 `npx react-native run-android --active-arch-only`
- **改了 JS 依赖**：`npm install` 后重启 Metro 并重装应用

---

## 🛠️ 调试工具

| 命令 | 作用 |
|------|------|
| `npm run menu` | 打开应用开发者菜单（等价于 `adb shell input keyevent 82`） |
| `adb logcat \| findstr ReactNativeJS` | 查看 JS 层日志和报错 |
| `npm run rd` | 启动 react-devtools，查看组件树/props/state |
| 开发者菜单 → **Debug** | Chrome DevTools 断点调试 JS |
| 开发者菜单 → **Show Perf Monitor** | 显示 FPS 性能监控 |
| `npm run sc` | 清缓存重启 Metro |

### 原生层调试（Android Studio）

用 Android Studio 打开项目的 **`android/` 目录**（不是根目录），等 Gradle 同步完成后：

- `Shift + F10` 运行，`Shift + F9` 调试（可在 Kotlin/Java 打断点）
- Logcat / Profiler 工具窗口查看日志和性能

> 注意：Android Studio 的 Gradle 会读取 `gradle.properties`，
> `GRADLE_USER_HOME` 等环境变量已在系统级配置（见 [AGENTS.md](../AGENTS.md)），同步不受影响。

---

## 🚨 异常排查速查

| 现象 | 原因与处理 |
|------|-----------|
| 红屏 "could not connect to development server" | ① Metro 没启动 → `npm start`；② `adb reverse` 丢失 → 重跑转发命令；③ 检查 `netstat -ano \| findstr :8081` 端口是否被占 |
| `adb devices` 列表为空 | 模拟器：`adb connect 127.0.0.1:16384`；真机：重插 USB、确认授权弹窗、换数据线、装驱动 |
| `adb devices` 显示 unauthorized | 手机上撤销 USB 调试授权后重插，重新点允许 |
| 改了代码应用不更新 | `npm run sc` 清缓存重启 Metro；还不行就重装应用 |
| 构建报 `Could not move temporary workspace` | **工作区文件监听坑**：Gradle 缓存必须在 `D:\code\GithubProject` 之外。检查 `GRADLE_USER_HOME` 是否被改回项目目录，正确值应为 `D:\code\.gradle_user_home_lxmusic`（详见 [AGENTS.md](../AGENTS.md)） |
| 构建报 `keystore.properties` 找不到 | 已修复（文件不存在时跳过加载）。release 打包时才需要创建该文件，见 BUILD_GUIDE.md |
| `npm install` 极慢/卡死 | 确认 registry 是 `https://registry.npmmirror.com`：`npm config get registry` |
| CMake/NDK 报错 | 确认 NDK 版本 `26.1.10909125` 已安装：`dir %ANDROID_HOME%\ndk` |
| Metro 卡在启动 | 杀端口占用：`netstat -ano \| findstr :8081` → `taskkill /PID xxx /F` |

---

## 📌 环境配置摘要

| 项目 | 路径/值 |
|------|---------|
| JDK 17 | `D:\YouyingTools\jdk-17.0.20.1+1` |
| Android SDK | `D:\YouyingTools\android-sdk`（platforms: 35/36, NDK: 26.1.10909125） |
| GRADLE_USER_HOME | `D:\code\.gradle_user_home_lxmusic`（⚠️ 必须在项目目录外） |
| 项目缓存目录 | `D:\code\.projcache_lxmusic-android` |
| npm registry | `https://registry.npmmirror.com` |
| 模拟器 adb | `127.0.0.1:16384`（MuMu 12 实例 0） |
| 应用包名 | `cn.toside.music.mobile` |

---

**最后更新**: 2026-11-06
