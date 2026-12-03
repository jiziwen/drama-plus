import assert from 'node:assert/strict'
import test from 'node:test'
import {
  IMAGE_UPLOAD_COMPRESS_BYTES,
  imageUploadScale,
  prepareImageUpload,
} from '../app/utils/prepareImageUpload.ts'

function installCanvas({ width, height, alpha = false, encodedSize = 400_000, encodedType }) {
  const calls = { encode: [], draw: [], closed: 0 }
  globalThis.createImageBitmap = async () => ({ width, height, close: () => { calls.closed++ } })
  globalThis.OffscreenCanvas = class {
    constructor(w, h) { this.width = w; this.height = h }
    getContext() {
      return {
        drawImage: (_image, x, y, w, h) => calls.draw.push([w, h]),
        getImageData: (_x, _y, w, h) => {
          const data = new Uint8ClampedArray(w * h * 4).fill(255)
          if (alpha) data[3] = 0
          return { data }
        },
      }
    }
    async convertToBlob({ type, quality }) {
      calls.encode.push({ type, quality })
      return new Blob([new Uint8Array(encodedSize)], { type: encodedType ?? type })
    }
  }
  return calls
}

function fakeFile(name, type, size) {
  return new File([new Uint8Array(size)], name, { type })
}

test.afterEach(() => {
  delete globalThis.createImageBitmap
  delete globalThis.OffscreenCanvas
})

test('imageUploadScale keeps images within the 4K pixel budget', () => {
  assert.equal(imageUploadScale(2560, 1440), 1)
  assert.equal(imageUploadScale(3840, 2160), 1)
  const scale = imageUploadScale(7680, 4320)
  assert.ok(Math.abs(scale - 0.5) < 1e-9)
  assert.ok(imageUploadScale(8000, 1000) <= 4096 / 8000)
})

test('large opaque PNG is re-encoded as JPEG at the same size', async () => {
  const calls = installCanvas({ width: 2560, height: 1440 })
  const source = fakeFile('角色.png', 'image/png', 2_800_000)
  const result = await prepareImageUpload(source)
  assert.equal(result.name, '角色.jpg')
  assert.equal(result.type, 'image/jpeg')
  assert.equal(result.size, 400_000)
  assert.deepEqual(calls.draw, [[2560, 1440]])
  assert.deepEqual(calls.encode, [{ type: 'image/jpeg', quality: 0.92 }])
  assert.equal(calls.closed, 1)
})

test('transparent PNG keeps alpha via WebP', async () => {
  installCanvas({ width: 2048, height: 2048, alpha: true })
  const result = await prepareImageUpload(fakeFile('道具.png', 'image/png', 3_000_000))
  assert.equal(result.type, 'image/webp')
  assert.equal(result.name, '道具.webp')
})

test('oversized images are downscaled even below the byte threshold', async () => {
  const calls = installCanvas({ width: 7680, height: 4320, encodedSize: 900_000 })
  const result = await prepareImageUpload(fakeFile('a.jpg', 'image/jpeg', 1_000_000))
  assert.deepEqual(calls.draw, [[3840, 2160]])
  assert.equal(result.type, 'image/jpeg')
})

test('small images and non-beneficial encodes keep the original file', async () => {
  let calls = installCanvas({ width: 1280, height: 720 })
  const small = fakeFile('s.png', 'image/png', IMAGE_UPLOAD_COMPRESS_BYTES - 1)
  assert.equal(await prepareImageUpload(small), small)
  assert.equal(calls.encode.length, 0)

  installCanvas({ width: 2560, height: 1440, encodedSize: 2_700_000 })
  const noGain = fakeFile('n.png', 'image/png', 2_800_000)
  assert.equal(await prepareImageUpload(noGain), noGain)

  installCanvas({ width: 2560, height: 1440, encodedType: 'image/png' })
  const unsupported = fakeFile('u.png', 'image/png', 2_800_000)
  assert.equal(await prepareImageUpload(unsupported), unsupported)
})

test('decode failures and missing APIs fall back to the original file', async () => {
  const file = fakeFile('x.png', 'image/png', 5_000_000)
  assert.equal(await prepareImageUpload(file), file)
  globalThis.createImageBitmap = async () => { throw new Error('bad image') }
  assert.equal(await prepareImageUpload(file), file)
  const gif = fakeFile('g.gif', 'image/gif', 5_000_000)
  assert.equal(await prepareImageUpload(gif), gif)
})
