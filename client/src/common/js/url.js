import axios from 'axios'

/**
 * 统一处理 OSS 完整 URL 与本地相对路径:
 * - 如果是 http(s):// 开头,直接返回(OSS 等外链)
 * - 否则视为相对路径,补上 axios baseURL(本地磁盘老资源)
 *
 * 用于 DB 中 downloadUrl/icon 同时存在两种格式时的兼容拼接.
 */
export function resolveUrl(u) {
  if (!u) return ''
  return /^https?:\/\//i.test(u) ? u : `${axios.defaults.baseURL}${u}`
}

export default resolveUrl
