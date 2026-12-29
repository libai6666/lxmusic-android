import defaultMusicSources, { DEFAULT_SOURCES_VERSION, GITHUB_MIRROR_PREFIXES } from '@/config/defaultMusicSources'
import { importUserApi, removeUserApi } from '@/core/userApi'
import { setApiSource } from '@/core/apiSource'
import { getUserApiList, getDefaultSourcesVersion, saveDefaultSourcesVersion, getDefaultSourceIds, saveDefaultSourceIds } from '@/utils/data'
import { log } from '@/utils/log'
import settingState from '@/store/setting/state'

const FETCH_TIMEOUT = 12_000

/**
 * 从 URL 获取脚本内容（带超时）
 */
const fetchScriptOnce = async(url: string): Promise<string> => {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => { controller.abort() }, FETCH_TIMEOUT)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Cache-Control': 'no-cache',
      },
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    const text = await response.text()
    // 代理故障时常返回 200 + HTML 错误页，脚本文本必须包含 lx 自定义源特征
    if (!text.includes('lx') || text.trimStart().startsWith('<')) {
      throw new Error('invalid script content')
    }
    return text
  } finally {
    clearTimeout(timeoutId)
  }
}

/**
 * 按镜像优先级拉取脚本，失败自动回退下一个镜像，最后直连
 */
const fetchScript = async(url: string): Promise<string> => {
  let lastError: Error | null = null
  for (const prefix of GITHUB_MIRROR_PREFIXES) {
    const candidate = prefix ? prefix + url : url
    try {
      log.info(`[DefaultSources] Trying: ${candidate}`)
      return await fetchScriptOnce(candidate)
    } catch (error: any) {
      log.warn(`[DefaultSources] Mirror failed: ${candidate}: ${error.message}`)
      lastError = error
    }
  }
  throw lastError ?? new Error('all mirrors failed')
}

/**
 * 旧版本（v2 及之前）默认导入的源名称，用于升级时识别并清理
 * （当时未记录默认源 id，只能按名称匹配）
 */
const LEGACY_DEFAULT_SOURCE_NAMES = [
  '聚合API接口 (CF)', // juhe
  '野草🌾', // grass
  '野花🌷', // flower
]

/**
 * 导入所有默认音乐源并选中第一个
 */
const importAllDefaultSources = async(): Promise<void> => {
  let firstApiId: string | null = null
  const importedIds: string[] = []

  for (let i = 0; i < defaultMusicSources.length; i++) {
    const source = defaultMusicSources[i]
    try {
      const script = await fetchScript(source.url)

      const apiInfo = await importUserApi(script)
      log.info(`[DefaultSources] Successfully imported: ${source.name}`)

      if (apiInfo?.id) {
        importedIds.push(apiInfo.id)
        // 记录第一个成功导入的音乐源 ID
        if (firstApiId === null) firstApiId = apiInfo.id
      }
    } catch (error: any) {
      log.error(`[DefaultSources] Failed to import ${source.name}: ${error.message}`)
    }
  }

  if (!firstApiId) {
    // 一个都没导入成功（通常是网络问题）：不记录版本号，下次启动重试
    log.error('[DefaultSources] No source imported successfully, will retry on next launch')
    return
  }

  // 记录本次默认导入的源 id，供下次升级时精确清理
  await saveDefaultSourceIds(importedIds)

  // 选中第一个成功导入的音乐源
  log.info(`[DefaultSources] Setting default source: ${firstApiId}`)
  setApiSource(firstApiId)

  // 保存当前默认源版本号
  await saveDefaultSourcesVersion(DEFAULT_SOURCES_VERSION)
}

/**
 * 初始化默认音乐源
 * - 全新安装：直接导入所有默认源并选中第一个
 * - 版本升级（默认源配置有变化）：只清除此前由默认机制导入的源，保留用户手动导入的源
 */
export const initDefaultMusicSources = async(): Promise<void> => {
  try {
    const storedVersion = await getDefaultSourcesVersion()
    const existingApis = await getUserApiList()

    if (storedVersion >= DEFAULT_SOURCES_VERSION && existingApis.length > 0) {
      log.info('[DefaultSources] Default sources are up to date, skipping')
      return
    }

    const prevSelectedApi = settingState.setting['common.apiSource']

    if (existingApis.length > 0 && storedVersion < DEFAULT_SOURCES_VERSION) {
      // 版本升级：只清除旧的默认源，保留用户手动导入的源
      log.info(`[DefaultSources] Upgrading default sources: v${storedVersion} -> v${DEFAULT_SOURCES_VERSION}`)
      try {
        const recordedIds = await getDefaultSourceIds()
        let idsToRemove: string[]
        if (recordedIds.length > 0) {
          idsToRemove = recordedIds
        } else {
          // 旧版本未记录默认源 id，按名称识别旧默认源
          idsToRemove = existingApis
            .filter(api => LEGACY_DEFAULT_SOURCE_NAMES.some(name => api.name === name || (name.length > 4 && api.name.startsWith(name))))
            .map(api => api.id)
          log.info(`[DefaultSources] No recorded default ids, matched ${idsToRemove.length} legacy sources by name`)
        }
        // 只移除仍然存在的
        const existingIds = new Set(existingApis.map(api => api.id))
        idsToRemove = idsToRemove.filter(id => existingIds.has(id))

        if (idsToRemove.length > 0) {
          await removeUserApi(idsToRemove)
          log.info(`[DefaultSources] Removed ${idsToRemove.length} old default sources`)
        }
      } catch (e: any) {
        log.error(`[DefaultSources] Failed to remove old sources: ${e.message}`)
      }
    } else {
      log.info('[DefaultSources] No music sources found, importing default sources...')
    }

    await importAllDefaultSources()

    // 升级后恢复原选中源：默认源重导会切到第一个默认源，
    // 若用户原选中的源（如手动导入的自定义源）仍存在则切回
    const apisAfterImport = await getUserApiList()
    if (prevSelectedApi && prevSelectedApi != settingState.setting['common.apiSource'] && apisAfterImport.some(api => api.id == prevSelectedApi)) {
      log.info(`[DefaultSources] Restoring previous source selection: ${prevSelectedApi}`)
      setApiSource(prevSelectedApi)
    }
  } catch (error: any) {
    log.error(`[DefaultSources] Initialization failed: ${error.message}`)
  }
}
