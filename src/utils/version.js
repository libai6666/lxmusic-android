import { httpGet } from '@/utils/request'
import { downloadFile, stopDownload, temporaryDirectoryPath, unlink, existsFile, hash } from '@/utils/fs'
import { getSupportedAbis, installApk } from '@/utils/nativeModules/utils'
import { APP_PROVIDER_NAME } from '@/config/constant'

/**
 * 公开分发仓：GitHub Actions 发版时把 APK 发布到该仓库的 Release，
 * 并把更新清单 latest-android.json 写到仓库根目录（main 分支）。
 */
export const UPDATE_REPO = 'libai6666/lxmusic-android-updates'
export const UPDATE_RELEASES_PAGE = `https://github.com/${UPDATE_REPO}/releases`
const MANIFEST_RAW_URL = `https://raw.githubusercontent.com/${UPDATE_REPO}/main/latest-android.json`

/**
 * 公共 GitHub 加速代理：国内网络直连 raw/release 很慢甚至不通，
 * 检查与下载时优先走代理，最后直连兜底。代理服务兴衰无常，随版本维护。
 */
const GITHUB_MIRRORS = [
  'https://ghfast.top/',
  'https://gh-proxy.net/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
]

const abis = [
  'arm64-v8a',
  'armeabi-v7a',
  'x86_64',
  'x86',
  'universal',
]

const isGithubUrl = (url) => {
  const host = (/^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? '').toLowerCase()
  return host == 'github.com' || host == 'raw.githubusercontent.com' || host.endsWith('.githubusercontent.com')
}

/** GitHub 地址：各加速代理 + 直连兜底；其他地址保持原样 */
const urlCandidates = (url) => isGithubUrl(url) ? [...GITHUB_MIRRORS.map(m => m + url), url] : [url]

const manifestCandidates = () => {
  const bust = `?t=${Date.now()}`
  return [
    ...urlCandidates(MANIFEST_RAW_URL).map(u => u + bust),
    // jsDelivr 国内可达，但对分支有缓存，作为最后兜底
    `https://fastly.jsdelivr.net/gh/${UPDATE_REPO}@main/latest-android.json${bust}`,
    `https://cdn.jsdelivr.net/gh/${UPDATE_REPO}@main/latest-android.json${bust}`,
  ]
}

const requestJson = (url, timeout = 10000) => {
  return new Promise((resolve, reject) => {
    httpGet(url, { timeout }, (err, resp, body) => {
      if (err || resp.statusCode != 200) reject(err || new Error(resp.statusMessage || String(resp.statusCode)))
      else if (typeof body != 'object' || body == null) reject(new Error('invalid manifest'))
      else resolve(body)
    })
  })
}

/** 并发请求所有候选地址，第一个返回有效清单的胜出 */
const raceManifest = (urls) => {
  return new Promise((resolve, reject) => {
    let pending = urls.length
    let lastError = null
    let done = false
    for (const url of urls) {
      requestJson(url).then(info => {
        if (info.version == null) throw new Error('manifest missing version')
        if (!done) {
          done = true
          resolve(info)
        }
      }).catch(err => {
        lastError = err
      }).finally(() => {
        if (--pending == 0 && !done) reject(lastError ?? new Error('all mirrors failed'))
      })
    }
  })
}

let latestManifest = null

/**
 * 清单格式（由 .github/workflows/release.yml 生成）：
 * { version, versionCode, desc, history: [{ version, desc }], page, assets: { [abi]: url }, published }
 */
export const getVersionInfo = async() => {
  const info = await raceManifest(manifestCandidates())
  latestManifest = info
  return {
    version: String(info.version),
    desc: info.desc ?? '',
    history: Array.isArray(info.history) ? info.history : [],
  }
}

const getTargetAbi = async() => {
  const supportedAbis = await getSupportedAbis()
  for (const abi of abis) {
    if (supportedAbis.includes(abi)) return abi
  }
  return abis[abis.length - 1]
}

/**
 * 解析目标 ABI 的 APK 地址与可选 SHA256
 * 清单支持两种 hash 形式（由 release CI 生成时写入）：
 * 1. assets: { "arm64-v8a": { url, sha256 } }（对象形式）
 * 2. sha256: { "arm64-v8a": "<hex>" }（顶层映射，兼容字符串形式的 assets）
 */
const getApkInfo = async(version) => {
  const abi = await getTargetAbi()
  let url = null
  let fileHash = null

  const assets = latestManifest?.version == version ? latestManifest.assets : null
  if (assets) {
    const asset = assets[abi] ?? assets.universal
    if (typeof asset === 'string') {
      url = asset
    } else if (asset && typeof asset === 'object') {
      url = asset.url ?? null
      fileHash = asset.sha256 ?? null
    }
  }
  if (!url) {
    url = `https://github.com/${UPDATE_REPO}/releases/download/v${version}/lx-music-mobile-v${version}-${abi}.apk`
  }
  if (!fileHash && latestManifest?.sha256 && typeof latestManifest.sha256 === 'object') {
    fileHash = latestManifest.sha256[abi] ?? latestManifest.sha256.universal ?? null
  }
  return { url, sha256: fileHash ? String(fileHash).toLowerCase() : null }
}

let downloadJobId = null
let canceled = false
const noop = (total, download) => {}
let apkSavePath

// 代理失败时常返回 200 + 很小的 HTML 错误页，按体积挡掉
const MIN_APK_SIZE = 1024 * 1024

const tryDownload = (url, savePath, onDownload) => {
  const { jobId, promise } = downloadFile(url, savePath, {
    progressInterval: 500,
    connectionTimeout: 15000,
    readTimeout: 20000,
    begin({ statusCode, contentLength }) {
      onDownload(contentLength, 0)
    },
    progress({ contentLength, bytesWritten }) {
      onDownload(contentLength, bytesWritten)
    },
  })
  downloadJobId = jobId
  return promise.then(({ statusCode, bytesWritten }) => {
    if (statusCode != 200) throw new Error(`HTTP ${statusCode}`)
    if (bytesWritten < MIN_APK_SIZE) throw new Error(`suspicious body (${bytesWritten})`)
  })
}

/**
 * 下载新版本 APK：依次尝试加速代理与直连，失败自动切换下一个地址
 */
export const downloadNewVersion = async(version, onDownload = noop) => {
  const { url, sha256 } = await getApkInfo(version)
  const savePath = temporaryDirectoryPath + '/lx-music-mobile.apk'

  if (downloadJobId) stopDownload(downloadJobId)
  canceled = false

  if (!sha256) {
    console.warn('[updater] manifest has no sha256 for this asset, integrity cannot be verified')
  }

  let lastError = null
  for (const candidate of urlCandidates(url)) {
    if (canceled) break
    try {
      console.log('[updater] downloading', candidate)
      await tryDownload(candidate, savePath, onDownload)

      // 完整性校验：清单提供 sha256 时必须匹配，否则视为被篡改并拒绝安装
      if (sha256) {
        const actualHash = (await hash(savePath, 'sha256')).toLowerCase()
        if (actualHash !== sha256) {
          throw new Error(`sha256 mismatch (expected ${sha256.slice(0, 16)}..., got ${actualHash.slice(0, 16)}...)`)
        }
        console.log('[updater] sha256 verified')
      }

      downloadJobId = null
      apkSavePath = savePath
      return updateApp()
    } catch (err) {
      console.log('[updater] download failed', candidate, err?.message)
      lastError = err
      if (await existsFile(savePath).catch(() => false)) await unlink(savePath).catch(() => {})
    }
  }
  downloadJobId = null
  throw lastError ?? new Error('download failed')
}

export const cancelDownload = () => {
  canceled = true
  if (downloadJobId) stopDownload(downloadJobId)
  downloadJobId = null
}

export const updateApp = async() => {
  if (!apkSavePath) throw new Error('apk Save Path is null')
  await installApk(apkSavePath, APP_PROVIDER_NAME)
}
