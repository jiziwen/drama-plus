/**
 * 数据目录统一解析 — 全项目唯一的路径锚点
 *
 * dev：锚定仓库根 data/（__dirname 相对推断，src 与 tsc 产物深度一致）。
 * Electron 桌面版：主进程注入 HUOBAO_DATA_DIR 指向 userData 可写目录
 * （打包后 asar 内的 __dirname 相对推断不可用，写路径必须落在包外）。
 *
 * STORAGE_PATH 语义保持不变：仅覆盖 static 存储根；未注入 HUOBAO_DATA_DIR
 * 时以其父目录为数据根，保证 getAbsolutePath('static/...') 的既有行为。
 */
import path from 'path'
import { fileURLToPath } from 'url'
import { defaultTestStorageDirectory, isTestProcess, testStoragePath } from './test-storage.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// src/utils → 上三级为仓库根
const repoRoot = path.resolve(__dirname, '../../..')

const configuredDataRoot = process.env.HUOBAO_DATA_DIR
const configuredStorageRoot = process.env.STORAGE_PATH
const storageRoot = isTestProcess ? testStoragePath(configuredStorageRoot) : configuredStorageRoot
export const DATA_ROOT = (isTestProcess ? testStoragePath(configuredDataRoot) : configuredDataRoot)
  ?? (storageRoot ? path.dirname(path.resolve(storageRoot)) : isTestProcess ? defaultTestStorageDirectory() : path.join(repoRoot, 'data'))

export const STORAGE_ROOT = storageRoot ?? path.join(DATA_ROOT, 'static')
