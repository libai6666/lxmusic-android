/**
 * 下载模块 React Hooks
 */

import { useEffect, useState } from 'react'
import downloadState from './state'

/**
 * 使用下载列表
 */
export const useDownloadList = () => {
  const [list, setList] = useState(downloadState.list)

  useEffect(() => {
    const handler = (newList: LX.Download.ListItem[]) => {
      setList(newList)
    }

    global.state_event.on('downloadListChanged', handler)
    return () => {
      global.state_event.off('downloadListChanged', handler)
    }
  }, [])

  return list
}

/**
 * 使用下载配置
 */
export const useDownloadConfig = () => {
  const [config, setConfig] = useState(downloadState.config)

  useEffect(() => {
    const handler = (newConfig: LX.Download.DownloadConfig) => {
      setConfig(newConfig)
    }

    global.state_event.on('downloadConfigChanged', handler)
    return () => {
      global.state_event.off('downloadConfigChanged', handler)
    }
  }, [])

  return config
}

/**
 * 使用正在运行的下载任务数量
 */
export const useRunningDownloadsCount = () => {
  const [count, setCount] = useState(downloadState.runningIds.length)

  useEffect(() => {
    const handler = (newList: LX.Download.ListItem[]) => {
      const runningCount = newList.filter(item => item.status === 'run').length
      setCount(runningCount)
    }

    global.state_event.on('downloadListChanged', handler)
    return () => {
      global.state_event.off('downloadListChanged', handler)
    }
  }, [])

  return count
}

/**
 * 使用下载统计信息
 */
const computeDownloadStats = (list: LX.Download.ListItem[]) => ({
  total: list.length,
  running: list.filter(item => item.status === 'run').length,
  waiting: list.filter(item => item.status === 'waiting').length,
  paused: list.filter(item => item.status === 'pause').length,
  completed: list.filter(item => item.status === 'completed').length,
  error: list.filter(item => item.status === 'error').length,
})

export const useDownloadStats = () => {
  // 初始值必须基于当前列表计算：进入页面时若没有新的列表变更事件，
  // 全零初始值会导致顶部统计与列表行状态不一致
  const [stats, setStats] = useState(() => computeDownloadStats(downloadState.list))

  useEffect(() => {
    // 挂载时校正一次（兜底事件错过期间的变化）
    setStats(computeDownloadStats(downloadState.list))

    const handler = (newList: LX.Download.ListItem[]) => {
      setStats(computeDownloadStats(newList))
    }

    global.state_event.on('downloadListChanged', handler)
    return () => {
      global.state_event.off('downloadListChanged', handler)
    }
  }, [])

  return stats
}

