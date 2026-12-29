/**
 * 下载任务管理器
 * 负责单个下载任务的生命周期管理
 */

import { downloadFile, stopDownload, existsFile, stat, writeFile, unlink } from '@/utils/fs'
import RNFS from 'react-native-fs'
import { validateAudioFile, readFileHeadBytes, detectAudioExt } from './fileValidator'
import { embedId3Tags } from './id3Writer'
import { getMusicUrl, getPicUrl, getLyricInfo } from '@/core/music/online'
import { downloadAction } from '@/store/download'
import { log } from '@/utils/log'
import settingState from '@/store/setting/state'
import { processDownloadQueue } from './queueController'
export { validateAudioFile } from './fileValidator'

// 下载任务实例映射（任务启动即登记，包含取链接阶段，用于并发计数与防重入）
const downloadTasks = new Map<string, {
  jobId: number | null
  cancelled: boolean
}>()

// 进度更新节流管理
const progressThrottleMap = new Map<string, number>()
const PROGRESS_THROTTLE_MS = 500 // 500ms 节流间隔

// 下载参数
const CONNECTION_TIMEOUT = 15_000
const READ_TIMEOUT = 30_000
const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 2_000
const STALL_TIMEOUT_MS = 45_000
const TEMP_FILE_SUFFIX = '.lxtmp'

const delay = async(ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 格式化文件大小
 */
const formatSize = (bytes: number): string => {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const k = 1024
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${units[i]}`
}

/**
 * 格式化下载速度
 */
const formatSpeed = (bytesPerSecond: number): string => {
  if (bytesPerSecond === 0) return '0 B/s'
  return `${formatSize(bytesPerSecond)}/s`
}

/**
 * 根据文件名模板生成文件名
 */
export const generateFileName = (musicInfo: LX.Music.MusicInfoOnline, ext: string): string => {
  const fileName = settingState.setting['download.fileName']
  const name = (musicInfo.name || 'Unknown').replace(/[<>:"/\\|?*]+/g, '')
  const singer = (musicInfo.singer || 'Unknown').replace(/[<>:"/\\|?*]+/g, '')

  let result = ''
  switch (fileName) {
    case '歌手 - 歌名':
      result = `${singer} - ${name}`
      break
    case '歌名':
      result = name
      break
    case '歌名 - 歌手':
    default:
      result = `${name} - ${singer}`
      break
  }

  return `${result}.${ext}`
}

/**
 * 获取音质对应的文件扩展名
 */
export const getFileExt = (quality: LX.Quality): LX.Download.FileExt => {
  switch (quality) {
    case 'flac':
    case 'flac24bit':
      return 'flac'
    case 'wav':
      return 'wav'
    case 'ape':
      return 'ape'
    case '128k':
    case '192k':
    case '320k':
    default:
      return 'mp3'
  }
}

/**
 * 嵌入元数据（下载封面和歌词文件）
 * 使用 setImmediate 确保不阻塞主线程
 */
const embedMetadata = async(taskId: string, task: LX.Download.ListItem): Promise<void> => {
  // 延迟执行，让主线程保持响应
  await new Promise(resolve => setImmediate(resolve))

  const setting = settingState.setting
  const musicInfo = task.metadata.musicInfo

  // 扩展名修正后 store 中的路径已更新，这里必须取最新任务信息，否则用到旧的 .mp3 路径
  const currentTask = downloadAction.getTask(taskId) ?? task

  // 获取文件路径（去掉扩展名）
  const baseFilePath = currentTask.metadata.filePath.replace(/\.[^/.]+$/, '')

  log.info(`[embedMetadata] 开始处理元数据: ${musicInfo.name}`)

  // 下载封面
  if (setting['download.embedCover']) {
    try {
      log.info('[embedMetadata] 正在获取封面...')
      const picUrl = await getPicUrl({
        musicInfo,
        listId: '',
        isRefresh: false,
      })

      if (picUrl && picUrl.startsWith('http')) {
        log.info(`[embedMetadata] 封面URL: ${picUrl}`)
        const coverPath = `${baseFilePath}.jpg`

        // 下载封面
        const { promise } = RNFS.downloadFile({
          fromUrl: picUrl,
          toFile: coverPath,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Linux; Android 10; Pixel 3) AppleWebKit/537.36',
          },
        })

        const result = await promise
        if (result.statusCode >= 200 && result.statusCode < 300) {
          log.info(`[embedMetadata] 封面下载成功: ${coverPath}`)
        } else {
          log.warn(`[embedMetadata] 封面下载失败: HTTP ${result.statusCode}`)
          await unlink(coverPath).catch(() => {})
        }
      } else {
        log.info('[embedMetadata] 未找到封面URL')
      }
    } catch (error: any) {
      log.error(`[embedMetadata] 下载封面失败: ${error.message}`)
    }
  }

  // 让出主线程
  await new Promise(resolve => setImmediate(resolve))

  // 下载歌词
  if (setting['download.embedLyric']) {
    try {
      log.info('[embedMetadata] 正在获取歌词...')
      const lyricInfo = await getLyricInfo({
        musicInfo,
        isRefresh: false,
      })

      if (lyricInfo?.lyric) {
        const lrcPath = `${baseFilePath}.lrc`
        let lrcContent = lyricInfo.lyric

        // 添加翻译歌词
        if (setting['download.embedLyricTranslation'] && lyricInfo.tlyric) {
          lrcContent = mergeLyrics(lrcContent, lyricInfo.tlyric)
        }

        // 添加罗马音
        if (setting['download.embedLyricRoma'] && lyricInfo.rlyric) {
          lrcContent = mergeLyrics(lrcContent, lyricInfo.rlyric)
        }

        await writeFile(lrcPath, lrcContent, 'utf8')
        log.info(`[embedMetadata] 歌词保存成功: ${lrcPath}`)
      } else {
        log.info('[embedMetadata] 未找到歌词')
      }
    } catch (error: any) {
      log.error(`[embedMetadata] 保存歌词失败: ${error.message}`)
    }
  }

  // MP3 真实嵌入 ID3 标签（标题/艺术家/封面）；失败或非 MP3 时保留旁车文件方案
  if (setting['download.embedCover'] || setting['download.embedLyric']) {
    try {
      const embedded = await embedId3Tags(currentTask.metadata.filePath, {
        title: musicInfo.name ?? '',
        artist: musicInfo.singer ?? '',
        coverPath: setting['download.embedCover'] ? `${baseFilePath}.jpg` : null,
        lyricPath: setting['download.embedLyric'] ? `${baseFilePath}.lrc` : null,
      })
      if (embedded) log.info('[embedMetadata] ID3 标签已写入音频文件')
    } catch (error: any) {
      log.warn(`[embedMetadata] ID3 嵌入失败（不影响文件）: ${error.message}`)
    }
  }

  log.info('[embedMetadata] 元数据处理完成')
}

/**
 * 合并歌词（简单合并，不做复杂的时间轴匹配）
 */
const mergeLyrics = (original: string, translation: string): string => {
  return `${original}\n\n${translation}`
}

/**
 * 确保保存目录存在（使用 RNFS，递归创建所有父目录）
 */
const ensureSaveDir = async(dirPath: string): Promise<void> => {
  const exists = await RNFS.exists(dirPath)
  if (exists) return

  const parts = dirPath.split('/').filter(p => p)
  let currentPath = ''
  for (const part of parts) {
    currentPath += '/' + part
    try {
      const partExists = await RNFS.exists(currentPath)
      if (!partExists) {
        await RNFS.mkdir(currentPath)
      }
    } catch (mkdirError: any) {
      if (mkdirError.message?.includes('already exists') || mkdirError.message?.includes('File exists')) {
        continue
      }
      throw mkdirError
    }
  }

  if (!await RNFS.exists(dirPath)) {
    throw new Error(`目录创建失败：${dirPath} 创建后验证不存在`)
  }
}

class HttpStatusError extends Error {
  statusCode: number
  constructor(statusCode: number) {
    super(`HTTP ${statusCode}`)
    this.statusCode = statusCode
  }
}

class ValidateError extends Error {}

/**
 * 下载停滞错误（传输层无进度超时，用于触发换链接重试）
 */
class StallError extends Error {
  constructor() {
    super('下载停滞：长时间无传输进度')
  }
}

/**
 * 移动临时文件到最终路径并验证结果。
 * react-native-file-system 的 mv 会静默吞掉 renameTo 失败（FUSE 存储上常见），
 * 导致"假完成"，因此改用带 copy+delete 兜底的 RNFS.moveFile，并显式验证目标文件存在。
 */
const moveToFinalPath = async(fromPath: string, toPath: string): Promise<void> => {
  await RNFS.moveFile(fromPath, toPath)
  if (!await existsFile(toPath).catch(() => false)) {
    throw new Error('文件移动失败：目标文件不存在')
  }
}

/**
 * 执行一次下载尝试：下载到临时文件并校验
 */
const downloadOnce = async({ url, tempPath, taskId, task, control }: {
  url: string
  tempPath: string
  taskId: string
  task: LX.Download.ListItem
  control: { jobId: number | null, cancelled: boolean }
}): Promise<void> => {
  let downloadStartTime = 0
  let expectedSize = 0

  const result = await new Promise<RNFS.DownloadResult>((resolve, reject) => {
    let stalled = false
    let lastProgressAt = 0
    let lastBytes = 0
    let watchdogTimer: ReturnType<typeof setInterval> | null = null
    let downloadJobId: number | null = null
    const clearWatchdog = () => {
      if (watchdogTimer != null) {
        clearInterval(watchdogTimer)
        watchdogTimer = null
      }
    }

    const { jobId, promise } = downloadFile(url, tempPath, {
      connectionTimeout: CONNECTION_TIMEOUT,
      readTimeout: READ_TIMEOUT,
      progressInterval: 500,
      begin: (res) => {
        downloadStartTime = Date.now()
        lastProgressAt = Date.now()
        lastBytes = 0
        clearWatchdog()
        watchdogTimer = setInterval(() => {
          if (Date.now() - lastProgressAt <= STALL_TIMEOUT_MS) return
          clearWatchdog()
          stalled = true
          if (downloadJobId != null) stopDownload(downloadJobId)
          // 原生下载线程可能阻塞在 read() 永远无法 settle，看门狗直接拒绝外层 promise 触发重试
          reject(new StallError())
        }, 5_000)
        expectedSize = Math.max(res.contentLength ?? 0, 0)
        downloadAction.updateTask(taskId, {
          total: expectedSize,
          downloaded: 0,
          progress: 0,
          speed: '0 B/s',
        })
      },
      progress: (res) => {
        if (res.bytesWritten > lastBytes) {
          lastBytes = res.bytesWritten
          lastProgressAt = Date.now()
        }
        // 节流检查
        const now = Date.now()
        const lastUpdate = progressThrottleMap.get(taskId) ?? 0
        if (now - lastUpdate < PROGRESS_THROTTLE_MS) {
          return
        }
        progressThrottleMap.set(taskId, now)

        const downloaded = res.bytesWritten
        const total = Math.max(res.contentLength ?? 0, 0)
        const progress = total > 0 ? downloaded / total : 0
        const elapsedSeconds = downloadStartTime > 0 ? (now - downloadStartTime) / 1000 : 0
        const speed = elapsedSeconds > 0 ? formatSpeed(Math.floor(res.bytesWritten / elapsedSeconds)) : '0 B/s'

        downloadAction.updateTaskProgress(taskId, {
          progress,
          speed,
          downloaded,
          total,
        })
      },
    })

    control.jobId = jobId
    downloadJobId = jobId
    downloadAction.updateTask(taskId, { jobId })

    promise.then(
      (res) => {
        clearWatchdog()
        resolve(res)
      },
      (error) => {
        clearWatchdog()
        reject(stalled ? new StallError() : error)
      },
    )
  })

  if (control.cancelled) return

  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw new HttpStatusError(result.statusCode)
  }

  // 完整性校验：大小 + 文件头
  const validateError = await validateAudioFile(tempPath, expectedSize)
  if (validateError) {
    throw new ValidateError(validateError)
  }
}

/**
 * 下载任务主流程
 */
const runDownloadTask = async(taskId: string, task: LX.Download.ListItem, control: { jobId: number | null, cancelled: boolean }): Promise<void> => {
  const filePath = task.metadata.filePath
  const tempPath = `${filePath}${TEMP_FILE_SUFFIX}`

  // 确保保存目录存在
  const dirPath = filePath.substring(0, filePath.lastIndexOf('/'))
  try {
    await ensureSaveDir(dirPath)
  } catch (error: any) {
    throw new Error(`创建保存目录失败: ${error.message}`)
  }
  if (control.cancelled) return

  // 检查最终文件是否已存在：有效则直接标记完成，无效则删除后重新下载
  if (await existsFile(filePath)) {
    const invalidReason = await validateAudioFile(filePath)
    if (invalidReason == null) {
      const fileStat = await stat(filePath)
      downloadAction.updateTask(taskId, {
        status: 'completed',
        isComplate: true,
        statusText: '下载完成',
        progress: 1,
        downloaded: fileStat.size,
        total: fileStat.size,
        finishTime: Date.now(),
      })
      return
    }
    log.warn(`[下载] 已存在文件校验失败（${invalidReason}），删除后重新下载: ${filePath}`)
    await unlink(filePath).catch(() => {})
  }

  // 清理上次异常退出可能残留的临时文件
  if (await existsFile(tempPath)) {
    await unlink(tempPath).catch(() => {})
  }

  const autoSwitchSource = settingState.setting['download.autoSwitchSource']
  let lastError: Error | null = null
  // 跨尝试跟踪当前 URL：HTTP 错误/内容校验失败时刷新，纯网络中断时复用
  let currentUrl = task.metadata.url

  // 下载完成后的收尾逻辑（扩展名修正+原子移动+标记完成+元数据），循环内与换源兜底共用
  const finalizeDownload = async(tmpPath: string): Promise<void> => {
    // 校验通过后按文件魔数修正扩展名（如 tx 128k 实际返回 m4a）
    let finalFilePath = filePath
    let finalFileName = task.metadata.fileName
    let finalExt: LX.Download.ListItem['metadata']['ext'] = task.metadata.ext
    try {
      const headBytes = await readFileHeadBytes(tmpPath)
      const detectedExt = detectAudioExt(headBytes)
      if (detectedExt && detectedExt !== task.metadata.ext) {
        const baseName = task.metadata.fileName.replace(/\.[^/.]+$/, '')
        finalExt = detectedExt as LX.Download.ListItem['metadata']['ext']
        finalFileName = `${baseName}.${detectedExt}`
        finalFilePath = `${dirPath}/${finalFileName}`
        log.info(`[下载] 按文件内容修正扩展名: ${task.metadata.ext} -> ${detectedExt}`)
      }
    } catch (error: any) {
      log.warn(`[下载] 扩展名检测失败，沿用原扩展名: ${error.message}`)
    }

    // 校验通过，原子性移动到最终路径
    if (await existsFile(finalFilePath)) await unlink(finalFilePath).catch(() => {})
    await moveToFinalPath(tmpPath, finalFilePath)
    // RNFS copy 兜底删除源文件可能失败，显式清理一次（已不存在则无操作）
    await unlink(tmpPath).catch(() => {})
    if (finalFilePath != filePath) {
      downloadAction.updateTask(taskId, {
        metadata: {
          ...task.metadata,
          ext: finalExt,
          fileName: finalFileName,
          filePath: finalFilePath,
        },
      })
    }

    const fileStat = await stat(finalFilePath)
    downloadAction.updateTask(taskId, {
      status: 'completed',
      isComplate: true,
      statusText: '下载完成',
      progress: 1,
      downloaded: fileStat.size,
      total: fileStat.size,
      finishTime: Date.now(),
    })

    // 异步处理元数据（不阻塞主流程）
    void embedMetadata(taskId, task).catch((error: any) => {
      log.error(`嵌入元数据失败（不影响下载）: ${error.message}`, error)
    })
  }

  let attemptTempPath = tempPath
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (control.cancelled) return

    try {
      const needRefreshUrl = !currentUrl || (attempt > 1 && (lastError instanceof HttpStatusError || lastError instanceof ValidateError || lastError instanceof StallError))
      if (needRefreshUrl) {
        downloadAction.updateTaskStatus(taskId, 'run', attempt > 1 ? `正在重新获取下载链接 (${attempt}/${MAX_ATTEMPTS})...` : '正在获取下载链接...')
        currentUrl = await getMusicUrl({
          musicInfo: task.metadata.musicInfo,
          quality: task.metadata.quality,
          isRefresh: true,
          allowToggleSource: autoSwitchSource,
          onToggleSource: (toggleMusicInfo) => {
            log.info(`[下载] 换源下载: ${task.metadata.musicInfo.source} -> ${toggleMusicInfo?.source ?? 'unknown'}`)
          },
        })
        if (control.cancelled) return

        // 更新URL到任务
        downloadAction.updateTask(taskId, {
          metadata: {
            ...task.metadata,
            url: currentUrl,
          },
        })
      }

      downloadAction.updateTaskStatus(taskId, 'run', attempt > 1 ? `正在重试下载 (${attempt}/${MAX_ATTEMPTS})...` : '正在下载...')

      if (!currentUrl) throw new Error('下载链接为空')
      // 重试使用独立临时文件，避免上一次尝试泄漏的原生线程继续写同一路径导致串数据
      attemptTempPath = attempt === 1 ? tempPath : `${tempPath}~r${attempt}`
      await downloadOnce({ url: currentUrl, tempPath: attemptTempPath, taskId, task, control })
      if (control.cancelled) return

      await finalizeDownload(attemptTempPath)
      return
    } catch (error: any) {
      // 清理本次尝试残留的临时文件
      control.jobId = null
      if (await existsFile(attemptTempPath).catch(() => false)) {
        await unlink(attemptTempPath).catch(() => {})
      }
      if (control.cancelled) return

      lastError = error
      log.warn(`[下载] 任务 ${taskId} 第 ${attempt}/${MAX_ATTEMPTS} 次尝试失败: ${error.message}`)

      if (attempt < MAX_ATTEMPTS) {
        downloadAction.updateTaskStatus(taskId, 'run', `下载失败，${RETRY_DELAY_MS / 1000} 秒后重试 (${attempt}/${MAX_ATTEMPTS}): ${error.message}`)
        await delay(RETRY_DELAY_MS)
      }
    }
  }

  if (control.cancelled) return

  // 传输层重试耗尽后的兜底：强制跳过原源，搜索其他平台做最后一次尝试
  if (autoSwitchSource) {
    try {
      log.info(`[下载] 重试耗尽，强制换源尝试: ${task.metadata.musicInfo.source}`)
      downloadAction.updateTaskStatus(taskId, 'run', '重试失败，正在换源下载...')
      const switchUrl = await getMusicUrl({
        musicInfo: task.metadata.musicInfo,
        quality: task.metadata.quality,
        isRefresh: true,
        allowToggleSource: true,
        forceOtherSource: true,
        onToggleSource: (toggleMusicInfo) => {
          log.info(`[下载] 强制换源: ${task.metadata.musicInfo.source} -> ${toggleMusicInfo?.source ?? 'unknown'}`)
        },
      })
      if (control.cancelled) return
      const switchTempPath = `${tempPath}~sw`
      await unlink(switchTempPath).catch(() => {})
      await downloadOnce({ url: switchUrl, tempPath: switchTempPath, taskId, task, control })
      if (control.cancelled) return
      await finalizeDownload(switchTempPath)
      log.info('[下载] 强制换源下载成功')
      return
    } catch (error: any) {
      log.warn(`[下载] 强制换源也失败: ${error.message}`)
      await unlink(`${tempPath}~sw`).catch(() => {})
    }
  }

  throw lastError ?? new Error('下载失败')
}

/**
 * 启动下载任务
 */
export const startDownloadTask = async(taskId: string): Promise<void> => {
  // 如果任务已在运行（含取链接阶段），直接返回
  if (downloadTasks.has(taskId)) {
    log.warn(`下载任务 ${taskId} 已在运行中`)
    return
  }

  // 查找任务信息
  const taskList = downloadAction.getTaskList()
  const task = taskList.find(t => t.id === taskId)
  if (!task) {
    log.error(`下载任务 ${taskId} 不存在`)
    return
  }

  // 如果已完成，不再下载
  if (task.status === 'completed') {
    log.info(`下载任务 ${taskId} 已完成`)
    return
  }

  // 同步登记任务（在任何 await 之前），防止并发重复启动，并计入并发数
  const control = { jobId: null as number | null, cancelled: false }
  downloadTasks.set(taskId, control)
  downloadAction.updateTaskStatus(taskId, 'run', '准备下载...')

  try {
    await runDownloadTask(taskId, task, control)
  } catch (error: any) {
    if (!control.cancelled) {
      log.error(`下载任务 ${taskId} 失败:`, error)
      downloadAction.updateTask(taskId, {
        status: 'error',
        statusText: `下载失败: ${error.message ?? '未知错误'}`,
        retryCount: (task.retryCount ?? 0) + 1,
      })
    }
    throw error
  } finally {
    downloadTasks.delete(taskId)
    progressThrottleMap.delete(taskId)
    // 任务结束（成功/失败/取消）后触发队列处理，启动下一个等待任务
    setImmediate(() => {
      void processDownloadQueue()
    })
  }
}

/**
 * 暂停下载任务
 */
export const pauseDownloadTask = (taskId: string): void => {
  const control = downloadTasks.get(taskId)
  if (!control) {
    log.warn(`下载任务 ${taskId} 不在运行中`)
    return
  }

  // 标记取消：取链接阶段会在下一个检查点退出，下载阶段由 stopDownload 中断
  control.cancelled = true
  if (control.jobId != null) {
    stopDownload(control.jobId)
  }

  // 更新状态
  downloadAction.updateTaskStatus(taskId, 'pause', '已暂停')

  // 暂停后触发队列处理，启动下一个等待任务
  setImmediate(() => {
    void processDownloadQueue()
  })
}

/**
 * 取消下载任务
 */
export const cancelDownloadTask = (taskId: string): void => {
  const control = downloadTasks.get(taskId)
  if (control) {
    control.cancelled = true
    if (control.jobId != null) {
      stopDownload(control.jobId)
    }
  }

  // 移除任务
  downloadAction.removeTask(taskId)

  // 取消后触发队列处理
  setImmediate(() => {
    void processDownloadQueue()
  })
}

/**
 * 获取正在运行的任务数量（含正在获取链接的任务）
 */
export const getRunningTaskCount = (): number => {
  return downloadTasks.size
}

/**
 * 检查任务是否正在运行
 */
export const isTaskRunning = (taskId: string): boolean => {
  return downloadTasks.has(taskId)
}
