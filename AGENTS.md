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

## 验证命令

- `npx tsc --noEmit`：类型检查（2026-12 基线约 14 个历史遗留错误，集中在 store/player/local 模块，与下载无关）
- `npx eslint <file>`：单文件 lint；全量 lint 历史遗留约 121 errors，改动文件应保持 0 error
- `npm run build-test`：Metro bundle 构建验证（无需模拟器，可验证模块解析/循环引用/语法错误）
- `npx react-native run-android --active-arch-only`：真机/模拟器完整验证

## APK 自更新 SHA-256 校验接入说明

下载链路已强制校验更新包完整性（`src/core/init/version.js`）：当版本清单中存在
`sha256` 字段时，下载完成的 APK 会先做 SHA-256 比对，不匹配直接拒绝安装并删除文件。

**发版 CI 需要在版本清单接口（`latest-android.json`）中为每个 APK 写入 sha256**，格式：

```json
{
  "version": "x.y.z",
  "url": "https://.../lx-music-mobile-vx.y.z-arm64.apk",
  "sha256": "<该 APK 文件的 sha256 十六进制小写>",
  ...
}
```

生成方式（CI 中）：

```bash
sha256sum lx-music-mobile-*.apk   # linux
certutil -hashfile app.apk SHA256 # windows
```

若清单未提供 sha256，则仅兜底校验文件大小（安全性弱，仅防截断，不防篡改），
建议所有正式发版都写入该字段。

## 网络明文（cleartext）配置说明

`android/app/src/main/res/xml/network_security_config.xml` 保持全局放行 HTTP 是
**必要妥协**（音乐 CDN 边缘节点与自定义源存在大量不可枚举的 HTTP 域），详细原因与
缓解措施见该文件头部注释。下载链路已通过文件魔数校验 + 最小体积校验 + APK 哈希
校验兜底内容完整性。

## 打包与发版

**不要凭记忆执行发版**——完整流程（调试包构建、tag 控制发版、CI 管线、应用内更新链路、
常见坑）已沉淀为项目技能：`.devin/skills/lxmusic-release/SKILL.md`。
涉及构建/发版/bump 版本/更新弹窗排查时先读它。要点速记：

- 版本号唯一来源是 `package.json`（version + versionCode），versionCode 必须递增
- 正式发版 = bump → push main → `git tag vX.Y.Z && git push origin vX.Y.Z`
- 只有推 `v*` tag 才触发 CI 打包；平时 push main 不构建
