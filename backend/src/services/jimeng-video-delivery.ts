import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

/**
 * 先由即梦官方 CLI 下载到本机常规临时目录（避开 COS FUSE 挂载卷对原子发布系统调用的限制），
 * 再由 Node.js 流式写入目标目录的 .part 临时文件并原子改名为正式文件名，触发 FUSE 自动上传 COS。
 * 无论成功或失败，都会清理本机临时目录及未完成的 .part 文件。
 */
export async function deliverJimengVideoToStorage(
  destinationPath: string,
  downloadToPath: (localTempPath: string) => Promise<void>,
  options: { tempParentDir?: string } = {},
): Promise<void> {
  const folder = path.dirname(destinationPath)
  await mkdir(folder, { recursive: true })
  const temporary = await mkdtemp(path.join(options.tempParentDir ?? tmpdir(), 'drama-jimeng-download-'))
  const baseName = path.basename(destinationPath, path.extname(destinationPath))
  const partial = path.join(folder, `${baseName}.${randomUUID()}.part`)
  try {
    const downloaded = path.join(temporary, 'result.mp4')
    await downloadToPath(downloaded)
    const info = await stat(downloaded)
    if (!info.size) throw new Error('即梦返回了空视频文件')
    await pipeline(createReadStream(downloaded), createWriteStream(partial))
    const staged = await stat(partial)
    if (staged.size !== info.size) throw new Error('即梦视频写入不完整')
    await rename(partial, destinationPath)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {})
    throw error
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => {})
  }
}
