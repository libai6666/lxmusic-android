# lx-music-mobile 开发环境说明（本机已配好）

## 环境变量（已用 setx 持久化，新终端生效）

| 变量 | 值 |
|------|-----|
| `JAVA_HOME` | `D:\YouyingTools\jdk-17.0.20.1+1` |
| `ANDROID_HOME` | `D:\YouyingTools\android-sdk` |
| `ANDROID_SDK_ROOT` | `D:\YouyingTools\android-sdk` |
| `GRADLE_USER_HOME` | `D:\code\.gradle_user_home_lxmusic` |

SDK 内含：platforms android-35/36、build-tools 35.0.0/36.0.0/34.0.0、NDK 26.1.10909125/28.2.13676358。

## ⚠️ 关键坑：Gradle 缓存必须放在工作区外

`D:\code\GithubProject` 被实时文件监听（IDE/agent 文件桥），Gradle 的
"move temporary workspace to immutable location" 原子移动会 100% 失败。
已做以下规避，**不要改回去**：

- `android/gradle.properties`：`systemProp.org.gradle.projectcachedir=D:/code/.projcache_lxmusic-android`
- `GRADLE_USER_HOME` → `D:\code\.gradle_user_home_lxmusic`（勿放项目内）
- `metro.config.js` `blockList`：排除 `android/.gradle`、`android/**/build` 等，防止 Metro 爬文件锁构建目录

## npm 源

已配置 `registry=https://registry.npmmirror.com`（直连 npmjs 在这台机器上极慢，
git 依赖的 prepare 子安装会卡死）。github: 依赖走 SSH，可用但慢。

## MuMu 模拟器调试

MuMu 12 在 `D:\Program Files\Netease\MuMu`（实例 0，x86_64，Android 12）：

```powershell
# 启动模拟器
& "D:\Program Files\Netease\MuMu\nx_main\MuMuManager.exe" control -v 0 launch
# 等 is_android_started=true 后连接
adb connect 127.0.0.1:16384
adb -s 127.0.0.1:16384 reverse tcp:8081 tcp:8081
```

## 日常开发命令

```powershell
cd D:\code\GithubProject\lxmusic-android
npm start                                          # Metro (8081)
npx react-native run-android --active-arch-only    # 构建并安装 x86_64 debug
```

或运行 `.\dev-start.ps1`（已更新为正确路径）。

## 已改动文件

- `android/gradle.properties`：去掉写死的 `org.gradle.user.home`，改 `projectcachedir`
- `android/local.properties`：`sdk.dir=D:/YouyingTools/android-sdk`（gitignored）
- `android/app/build.gradle`：`keystore.properties` 不存在时跳过 release 签名配置加载
- `metro.config.js`：加 `blockList`
- `dev-start.ps1`：环境变量改成本机实际路径
