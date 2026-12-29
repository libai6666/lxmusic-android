import RNFS from 'react-native-fs'
import { log } from '@/utils/log'

/**
 * 纯 JS 实现的 ID3v2.3 标签写入（仅 MP3）。
 * 写入标题(TIT2)、艺术家(TPE1)、封面(APIC)。
 * 安全策略：构造完整新文件内容并验证结构后才替换原文件，任何一步失败都不会损坏原文件。
 */

// 同步安全整数（7bit/byte）
const toSyncsafe = (num: number): number[] => [
  (num >> 21) & 0x7f,
  (num >> 14) & 0x7f,
  (num >> 7) & 0x7f,
  num & 0x7f,
]

const toUInt32BE = (num: number): number[] => [
  (num >>> 24) & 0xff,
  (num >>> 16) & 0xff,
  (num >>> 8) & 0xff,
  num & 0xff,
]

// 文本帧内容：UTF-16LE with BOM（ID3v2.3 的 unicode 编码标志 0x01）
const encodeTextFramePayload = (text: string): number[] => {
  const bytes: number[] = [0x01, 0xff, 0xfe]
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    bytes.push(code & 0xff, (code >> 8) & 0xff)
  }
  bytes.push(0x00, 0x00) // UTF-16 终止符
  return bytes
}

const buildFrame = (id: string, payload: number[]): number[] => {
  const frame: number[] = []
  for (let i = 0; i < 4; i++) frame.push(id.charCodeAt(i))
  frame.push(...toUInt32BE(payload.length))
  frame.push(0x00, 0x00) // flags
  frame.push(...payload)
  return frame
}

const buildApicPayload = (imageBytes: number[], mime: string): number[] => {
  const payload: number[] = [0x00] // ISO-8859-1 编码（mime 与描述符部分）
  for (let i = 0; i < mime.length; i++) payload.push(mime.charCodeAt(i))
  payload.push(0x00) // mime 结束符
  payload.push(0x03) // 图片类型：封面(front)
  payload.push(0x00) // 描述（空）结束符
  payload.push(...imageBytes)
  return payload
}

// USLT 非同步歌词帧：编码(1) + 语言(3) + 描述符(UTF16,空) + 文本(UTF16)
const buildUsltPayload = (lyricText: string): number[] => {
  const payload: number[] = [0x01] // UTF-16 编码
  payload.push(0x7a, 0x68, 0x6f) // 语言 'zho'
  payload.push(0xff, 0xfe, 0x00, 0x00) // 空描述符（BOM + 终止符）
  for (let i = 0; i < lyricText.length; i++) {
    const code = lyricText.charCodeAt(i)
    payload.push(code & 0xff, (code >> 8) & 0xff)
  }
  payload.push(0x00, 0x00)
  return payload
}

const base64ToBytes = (base64: string): number[] => {
  const binstr = global.atob(base64)
  const bytes: number[] = new Array(binstr.length)
  for (let i = 0; i < binstr.length; i++) {
    bytes[i] = binstr.charCodeAt(i)
  }
  return bytes
}

const bytesToBase64 = (bytes: number[] | Uint8Array): string => {
  let binstr = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binstr += String.fromCharCode.apply(null, bytes.slice(i, i + chunk) as any)
  }
  return global.btoa(binstr)
}

/**
 * 为 MP3 文件嵌入 ID3v2.3 标签。非 MP3 或任何失败都返回 false（调用方保留旁车文件方案）。
 */
export const embedId3Tags = async(filePath: string, meta: { title: string, artist: string, coverPath?: string | null, lyricPath?: string | null }): Promise<boolean> => {
  try {
    if (!filePath.toLowerCase().endsWith('.mp3')) return false

    // 读取原文件（跳过大文件保护：>30MB 不处理避免内存压力）
    const fileStat = await RNFS.stat(filePath)
    if (fileStat.size > 30 * 1024 * 1024) return false
    const base64 = await RNFS.readFile(filePath, 'base64')
    const bytes = base64ToBytes(base64)

    // 剥离已有 ID3v2 标签
    let audioStart = 0
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      const tagSize = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
      audioStart = 10 + tagSize
    }
    // 验证剥离后的起始位置确实是 MP3 帧同步
    if (!(bytes[audioStart] === 0xff && (bytes[audioStart + 1] & 0xe0) === 0xe0)) {
      log.warn(`[id3] 帧同步验证失败，放弃嵌入: ${filePath}`)
      return false
    }
    const audioBytes = bytes.slice(audioStart)

    // 构建帧
    const frames: number[] = []
    frames.push(...buildFrame('TIT2', encodeTextFramePayload(meta.title)))
    frames.push(...buildFrame('TPE1', encodeTextFramePayload(meta.artist)))

    if (meta.coverPath) {
      try {
        const coverStat = await RNFS.stat(meta.coverPath)
        if (coverStat.size > 0 && coverStat.size < 2 * 1024 * 1024) {
          const coverBase64 = await RNFS.readFile(meta.coverPath, 'base64')
          const coverBytes = base64ToBytes(coverBase64)
          // 简单识别 mime
          const mime = coverBytes[0] === 0xff && coverBytes[1] === 0xd8 ? 'image/jpeg' : 'image/png'
          frames.push(...buildFrame('APIC', buildApicPayload(coverBytes, mime)))
        }
      } catch {
        // 封面读取失败不影响文本标签
      }
    }

    if (meta.lyricPath) {
      try {
        const lyricText = await RNFS.readFile(meta.lyricPath, 'utf8')
        if (lyricText.trim()) {
          frames.push(...buildFrame('USLT', buildUsltPayload(lyricText)))
        }
      } catch {
        // 歌词读取失败不影响其他标签
      }
    }

    // 组装标签头 + 帧 + 原始音频
    const header = [0x49, 0x44, 0x33, 0x03, 0x00, 0x00, ...toSyncsafe(frames.length)]
    const output = new Uint8Array(header.length + frames.length + audioBytes.length)
    output.set(header, 0)
    output.set(frames, header.length)
    output.set(audioBytes, header.length + frames.length)

    // 写到临时文件，验证后再替换
    const tempPath = `${filePath}.id3tmp`
    await RNFS.writeFile(tempPath, bytesToBase64(output), 'base64')

    // 验证：读回头部确认 ID3 结构且音频帧同步位置正确
    const verifyBase64 = await RNFS.readFile(tempPath, 'base64')
    const verify = base64ToBytes(verifyBase64)
    if (!(verify[0] === 0x49 && verify[1] === 0x44 && verify[2] === 0x33)) throw new Error('写入后验证失败：缺少 ID3 头')
    const newTagSize = ((verify[6] & 0x7f) << 21) | ((verify[7] & 0x7f) << 14) | ((verify[8] & 0x7f) << 7) | (verify[9] & 0x7f)
    const framePos = 10 + newTagSize
    if (!(verify[framePos] === 0xff && (verify[framePos + 1] & 0xe0) === 0xe0)) throw new Error('写入后验证失败：音频帧同步错位')
    const verifyStat = await RNFS.stat(tempPath)
    if (Math.abs(verifyStat.size - output.length) > 0) throw new Error('写入后验证失败：大小不符')

    // 验证通过，替换原文件
    await RNFS.unlink(filePath)
    await RNFS.moveFile(tempPath, filePath)
    log.info(`[id3] 标签嵌入成功: ${filePath}`)
    return true
  } catch (error: any) {
    log.warn(`[id3] 嵌入失败（不影响音频文件）: ${error.message}`)
    return false
  }
}
