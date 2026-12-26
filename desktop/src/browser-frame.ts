import type { NativeImage, Size } from 'electron'
import type { ViewportFrameFormat } from '@ludens/protocol/viewport'

/** CDP reports device dimensions, not necessarily the pixel size of the encoded frame.
 * Read only the header on the common 1:1 JPEG path, without decoding the bitmap. */
function jpegSize(data: string): Size | undefined {
  const buf = Buffer.from(data.slice(0, 1024), 'base64')
  if (buf.length < 2 || buf.readUInt16BE(0) !== 0xffd8) return
  for (let i = 2; i + 9 <= buf.length && buf[i] === 0xff;) {
    const marker = buf[i + 1]
    const length = buf.readUInt16BE(i + 2)
    if (length < 2 || marker === 0xda) return
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
    }
    i += length + 2
  }
}

type EncodedFrame = { dataBase64: string; format: ViewportFrameFormat }

/** Keep screenshot pixels in the CSS coordinate system used by browser input.
 * Reject old-aspect frames still in flight after a resize instead of stretching them. */
export function normalizeBrowserFrame(
  source: string | NativeImage,
  format: ViewportFrameFormat,
  { width, height }: Size,
  quality: number,
  nativeImage: Pick<typeof import('electron').nativeImage, 'createFromBuffer' | 'createFromBitmap'>,
): EncodedFrame | null {
  if (typeof source === 'string' && format === 'jpeg') {
    const size = jpegSize(source)
    if (size?.width === width && size.height === height) return { dataBase64: source, format }
  }
  let image = typeof source === 'string' ? nativeImage.createFromBuffer(Buffer.from(source, 'base64')) : source
  if (image.isEmpty()) return null
  // capturePage() can return only a @2x representation. Its getSize() is in DIP,
  // resize() retains the scale and toJPEG() requires a 1x representation.
  const scales = image.getScaleFactors()
  if (!scales.includes(1)) {
    const scaleFactor = scales[0]
    const dip = image.getSize(scaleFactor)
    const pixels = { width: Math.round(dip.width * scaleFactor), height: Math.round(dip.height * scaleFactor) }
    const bitmap = image.toBitmap({ scaleFactor })
    image = bitmap.length === pixels.width * pixels.height * 4
      ? nativeImage.createFromBitmap(bitmap, pixels)
      : nativeImage.createFromBuffer(image.toPNG({ scaleFactor }))
    if (image.isEmpty()) return null
  }
  const size = image.getSize()
  const scaled = size.width !== width || size.height !== height
  if (scaled && Math.abs(size.width * height - size.height * width) > Math.max(width, height)) return null
  if (typeof source === 'string' && !scaled) return { dataBase64: source, format }

  const output = scaled ? image.resize({ width, height, quality: 'good' }) : image
  // NativeImage has no WebP encoder. Report the actual fallback encoding.
  const bytes = format === 'png' ? output.toPNG() : output.toJPEG(Math.max(20, Math.min(100, Math.round(quality))))
  return bytes.length ? { dataBase64: bytes.toString('base64'), format: format === 'png' ? 'png' : 'jpeg' } : null
}
