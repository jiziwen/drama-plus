/**
 * 资产图上传前在浏览器端压缩：线上上传耗时主要花在把数 MB 原图 PNG 传到服务器，
 * 这里在不影响参考图质量的前提下（≤4K 像素预算、高质量编码）先缩小体积。
 *
 * - 小图（≤ 1.5 MB 且不超 4K 像素预算）原样上传；
 * - 不透明图转 JPEG（q=0.92），带透明通道的转 WebP（q=0.92），保留透明；
 * - 压缩结果不明显更小、浏览器不支持或解码失败时，一律回退原文件。
 */

export const IMAGE_UPLOAD_COMPRESS_BYTES = 1.5 * 1024 * 1024
/** 与 Seedance 4K 帧像素预算一致，后端提交时也不会用到更高像素。 */
export const IMAGE_UPLOAD_MAX_PIXELS = 3840 * 2160
export const IMAGE_UPLOAD_MAX_EDGE = 4096
export const IMAGE_UPLOAD_QUALITY = 0.92

type Canvas2D = {
  drawImage: (image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number) => void
  getImageData: (sx: number, sy: number, sw: number, sh: number) => { data: Uint8ClampedArray }
  imageSmoothingEnabled?: boolean
  imageSmoothingQuality?: string
}

export function imageUploadScale(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return 1
  return Math.min(1, Math.sqrt(IMAGE_UPLOAD_MAX_PIXELS / (width * height)), IMAGE_UPLOAD_MAX_EDGE / Math.max(width, height))
}

function hasTransparency(data: Uint8ClampedArray): boolean {
  for (let index = 3; index < data.length; index += 4) if (data[index]! < 255) return true
  return false
}

function makeCanvas(width: number, height: number) {
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(width, height)
    return {
      context: canvas.getContext('2d') as unknown as Canvas2D | null,
      encode: (type: string, quality: number) => canvas.convertToBlob({ type, quality }).catch(() => null),
    }
  }
  if (typeof document === 'undefined') return undefined
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return {
    context: canvas.getContext('2d') as unknown as Canvas2D | null,
    encode: (type: string, quality: number) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality)),
  }
}

export async function prepareImageUpload(file: File): Promise<File> {
  const type = (file.type || '').toLowerCase()
  const known = /^image\/(?:png|jpeg|webp)$/u.test(type) || (!type && /\.(?:png|jpe?g|webp)$/iu.test(file.name))
  if (!known || !file.size || typeof createImageBitmap !== 'function') return file

  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }) }
  catch { return file }
  try {
    const scale = imageUploadScale(bitmap.width, bitmap.height)
    if (scale === 1 && file.size <= IMAGE_UPLOAD_COMPRESS_BYTES) return file
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = makeCanvas(width, height)
    if (!canvas?.context) return file
    canvas.context.imageSmoothingEnabled = true
    canvas.context.imageSmoothingQuality = 'high'
    canvas.context.drawImage(bitmap, 0, 0, width, height)
    const isJpeg = type === 'image/jpeg' || /\.jpe?g$/iu.test(file.name)
    const transparent = !isJpeg && hasTransparency(canvas.context.getImageData(0, 0, width, height).data)
    const outputType = transparent ? 'image/webp' : 'image/jpeg'
    const blob = await canvas.encode(outputType, IMAGE_UPLOAD_QUALITY)
    // 浏览器不支持目标编码时会静默退回 PNG，此时没有收益。
    if (!blob || blob.type !== outputType || !blob.size) return file
    if (blob.size >= file.size * (scale === 1 ? 0.9 : 1)) return file
    const stem = file.name.replace(/\.[^./]+$/u, '') || 'image'
    return new File([blob], `${stem}.${transparent ? 'webp' : 'jpg'}`, { type: outputType, lastModified: file.lastModified })
  } catch {
    return file
  } finally {
    bitmap.close?.()
  }
}
