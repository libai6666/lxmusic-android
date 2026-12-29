/**
 * 下载数据持久化工具
 */

import { getData, saveData } from '@/plugins/storage'
import { storageDataPrefix } from '@/config/constant'
import { log } from '@/utils/log'
import { downloadAction } from '@/store/download'
import { readDir, unlink, existsFile } from '@/utils/fs'
import { validateAudioFile } from './fileValidator'
import downloadState from '@/store/download/state'

const downloadListKey = `${storageDataPrefix.list}download`
const downloadConfigKey = '@download_config'

/**
 * 保存下载列表到存储
 */
export const saveDownloadList = async(list: LX.Download.ListItem[]): Promise<void> => {
  try {
    await saveData(downloadListKey, list)
  } catch (error) {
    log.error('保存下载列表失败:', error)
  }
}

/**
 * 从存储加载下载列表
 */
export const loadDownloadList = async(): Promise<LX.Download.ListItem[]> => {
  try {
    const list = await getData<LX.Download.ListItem[]>(downloadListKey)
    return list ?? []
  } catch (error) {
    log.error('加载下载列表失败:', error)
    return []
  }
}

/**
 * 保存下载配置到存储
 */
export const saveDownloadConfig = async(config: LX.Download.DownloadConfig): Promise<void> => {
  try {
    await saveData(downloadConfigKey, config)
  } catch (error) {
    log.error('保存下载配置失败:', error)
  }
}

/**
 * 从存储加载下载配置
 */
export const loadDownloadConfig = async(): Promise<LX.Download.DownloadConfig | null> => {
  try {
    const config = await getData<LX.Download.DownloadConfig>(downloadConfigKey)
    return config
  } catch (error) {
    log.error('加载下载配置失败:', error)
    return null
  }
}

/**
 * 清空下载列表存储
 */
export const clearDownloadList = async(): Promise<void> => {
  try {
    await saveData(downloadListKey, [])
  } catch (error) {
    log.error('清空下载列表失败:', error)
  }
}

/**
 * 自动保存下载列表（节流）
 * 在下载列表变化时自动调用
 */
let saveTimer: NodeJS.Timeout | null = null
export const autoSaveDownloadList = (list: LX.Download.ListItem[]): void => {
  if (saveTimer) {
    clearTimeout(saveTimer)
  }

  saveTimer = setTimeout(() => {
    void saveDownloadList(list)
    saveTimer = null
  }, 1000) // 1秒后保存
}

/**
 * 监听下载列表变化并自动保存
 */
export const watchDownloadListChanges = (): void => {
  global.state_event.on('downloadListChanged', (list) => {
    autoSaveDownloadList(list)
  })
}

/**
 * 初始化下载数据
 * 从存储加载数据并设置到store
 */
/**
 * 清理下载目录中的孤儿临时文件（启动时没有任何任务在运行，所有 .lxtmp 都是残片）
 */
const cleanupOrphanTempFiles = async(savePath: string): Promise<void> => {
  try {
    const entries = await readDir(savePath)
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry.name
      if (!name) continue
      if (name.endsWith('.lxtmp') || /\.lxtmp~r\d+$/.test(name)) {
        await unlink(`${savePath}/${name}`).catch(() => {})
        log.info(`[下载] 清理残留临时文件: ${name}`)
      }
    }
  } catch {
    // 目录不存在等情况忽略
  }
}

export const initDownloadData = async(): Promise<void> => {
  try {
    // 加载下载列表
    const list = await loadDownloadList()

    // 加载下载配置
    const config = await loadDownloadConfig()
    if (config) {
      downloadAction.setConfig(config)
    }

    // 启动时清理孤儿临时文件
    const savePath = config?.savePath ?? downloadState.config.savePath
    if (savePath) {
      void cleanupOrphanTempFiles(savePath)
    }

    // 过滤掉正在运行的任务，将它们设置为暂停状态；
    // 复检"已完成"任务的文件有效性，文件丢失/损坏则重置为错误状态（杜绝假完成）
    const processedList = await Promise.all(list.map(async task => {
      if (task.status === 'run') {
        return {
          ...task,
          status: 'pause' as LX.Download.DownloadTaskStatus,
          statusText: '已暂停',
        }
      }
      if (task.isComplate || task.status === 'completed') {
        const fileExists = await existsFile(task.metadata.filePath).catch(() => false)
        if (!fileExists) {
          log.warn(`[下载] 已完成任务文件丢失，重置为失败: ${task.metadata.fileName}`)
          return {
            ...task,
            isComplate: false,
            status: 'error' as LX.Download.DownloadTaskStatus,
            statusText: '文件已丢失，请重试',
            progress: 0,
          }
        }
        const invalidReason = await validateAudioFile(task.metadata.filePath).catch(() => null)
        if (invalidReason != null) {
          log.warn(`[下载] 已完成任务文件损坏，重置为失败: ${task.metadata.fileName} (${invalidReason})`)
          return {
            ...task,
            isComplate: false,
            status: 'error' as LX.Download.DownloadTaskStatus,
            statusText: '文件损坏，请重试',
            progress: 0,
          }
        }
      }
      return task
    }))

    downloadAction.setList(processedList)

    // 开始监听变化
    watchDownloadListChanges()

    log.info('下载数据初始化完成')
  } catch (error) {
    log.error('初始化下载数据失败:', error)
  }
}

