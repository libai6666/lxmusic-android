import RNFS from 'react-native-fs'
import { stat } from '@/utils/fs'
import { log } from '@/utils/log'
import { sizeFormate } from '@/utils/common'

export const MIN_AUDIO_FILE_SIZE = 32 * 1024 // 小于 32KB 基本不可能是正常音频

/**
 * 读取文件头部字节（通过 ascii 读取，charCode 即字节值）
 */
export const readFileHeadBytes = async(path: string, length = 64): Promise<number[]> => {
  const head = await RNFS.read(path, length, 0, 'ascii')
  const bytes: number[] = []
  for (let i = 0; i < head.length; i++) {
    bytes.push(head.charCodeAt(i) & 0xff)
  }
  return bytes
}

const asciiAt = (bytes: number[], start: number, len: number): string => {
  return bytes.slice(start, start + len).map(b => String.fromCharCode(b)).join('')
}

/**
 * 按文件头魔数识别音频格式对应的扩展名，无法识别返回 null
 */
export const detectAudioExt = (bytes: number[]): string | null => {
  if (bytes.length < 4) return null
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return 'mp3' // ID3v2
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'mp3' // MP3 帧同步
  if (asciiAt(bytes, 0, 4) === 'fLaC') return 'flac'
  if (asciiAt(bytes, 0, 4) === 'RIFF') return 'wav'
  if (asciiAt(bytes, 0, 4) === 'MAC ') return 'ape'
  if (asciiAt(bytes, 0, 4) === 'OggS') return 'ogg'
  if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === 'ftyp') return 'm4a'
  return null
}

/**
 * 检测文件头是否为已知音频格式
 */
export const isKnownAudioMagic = (bytes: number[]): boolean => detectAudioExt(bytes) != null

/**
 * 检测文件头是否明显是文本（HTML 错误页 / JSON 错误响应等）
 */
export const isObviouslyText = (bytes: number[]): boolean => {
  if (!bytes.length) return true
  const head = asciiAt(bytes, 0, Math.min(bytes.length, 256)).trimStart()
  if (head.startsWith('<') || head.startsWith('{') || head.startsWith('[')) return true
  // 前 64 字节全部为可打印 ASCII/空白，基本可判定为文本文件
  const sample = bytes.slice(0, 64)
  return sample.every(b => b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20 && b < 0x7f))
}

/**
 * 校验已下载文件是否是有效音频
 * 返回 null 表示有效，返回字符串表示失败原因
 */
export const validateAudioFile = async(filePath: string, expectedSize = 0): Promise<string | null> => {
  let size = 0
  try {
    const fileStat = await stat(filePath)
    size = fileStat.size
  } catch {
    return '文件不存在或无法读取'
  }

  if (size < MIN_AUDIO_FILE_SIZE) {
    return `文件过小 (${sizeFormate(size)})，可能是错误响应`
  }
  // 服务器给出了内容长度时，实际大小不应小于它（允许超出，防止 chunked/压缩差异）
  if (expectedSize > 0 && size < expectedSize) {
    return `文件不完整 (${sizeFormate(size)}/${sizeFormate(expectedSize)})`
  }

  let bytes: number[]
  try {
    bytes = await readFileHeadBytes(filePath)
  } catch (error: any) {
    return `读取文件头失败: ${error.message}`
  }

  if (isKnownAudioMagic(bytes)) return null
  if (isObviouslyText(bytes)) return '文件内容是文本（可能是 HTML 错误页或 JSON 错误响应）'

  // 未知二进制头：不直接判失败（部分 CDN 会返回非常规封装的流），仅警告
  log.warn(`[validateAudioFile] 未知文件头，仍保留: ${filePath} magic: ${bytes.slice(0, 8).map(b => b.toString(16)).join(' ')}`)
  return null
}
