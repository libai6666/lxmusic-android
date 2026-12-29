/**
 * 默认音乐源配置
 * 可以在此添加或修改预设的音乐源 URL
 *
 * 选型说明（移动端 QuickJS 沙箱兼容性已逐一核实）：
 * - allinone：pdone 仓库官方维护的聚合调度器，多 Provider 竞争取链，
 *   HEAD/Range 预校验音频 URL，单 Provider 失效自动切换
 * - qingliang：四平台多线路并发取链，音频头校验，含超时取消与冷却
 * - qdy：聚合多个上游音源，多链路自动回退
 */

export interface DefaultMusicSource {
  name: string
  /** 上游原始地址（GitHub Raw），拉取时会按镜像列表自动加速/回退 */
  url: string
}

// 每次修改默认源列表时，递增此版本号，触发升级用户重新导入
export const DEFAULT_SOURCES_VERSION = 3

const RAW_BASE = 'https://raw.githubusercontent.com/pdone/lx-music-source/main'

const defaultMusicSources: DefaultMusicSource[] = [
  {
    name: 'All in One 聚合音源',
    url: `${RAW_BASE}/allinone/latest.js`,
  },
  {
    name: '轻量音源（四平台并行）',
    url: `${RAW_BASE}/qingliang/latest.js`,
  },
  {
    name: '全豆靥聚合音源',
    url: `${RAW_BASE}/qdy/latest.js`,
  },
]

/**
 * 国内可访问的 GitHub 加速镜像前缀，按优先级排序；
 * 最后一个元素为 null，表示直连 Raw 兜底
 */
export const GITHUB_MIRROR_PREFIXES: Array<string | null> = [
  'https://gh-proxy.org/',
  'https://ghproxy.net/',
  'https://ghfast.top/',
  null,
]

export default defaultMusicSources
