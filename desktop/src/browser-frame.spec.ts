import type { NativeImage } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { normalizeBrowserFrame } from './browser-frame.js'

const phone = { width: 390, height: 844 }
const retina = { width: 780, height: 1688 }

function mockImage(size: typeof phone, scale = 1) {
  return {
    getScaleFactors: () => [scale],
    getSize: () => size,
    isEmpty: () => false,
    resize: vi.fn(() => mockImage(phone)),
    toJPEG: () => Buffer.from('jpeg'),
    toPNG: () => Buffer.from('png'),
    toBitmap: () => Buffer.alloc(size.width * size.height * scale * scale * 4),
  } as unknown as NativeImage
}

describe('browser capture coordinates', () => {
  it('forwards matching CDP JPEG frames directly without decoding or re-encoding', () => {
    // SOI, APP0 segment, SOF0 with 844 rows and 390 columns.
    const jpeg = Buffer.from('ffd8ffe000040102ffc0001108034c018603', 'hex').toString('base64')
    const nativeImage = { createFromBuffer: vi.fn(), createFromBitmap: vi.fn() }
    expect(normalizeBrowserFrame(jpeg, 'jpeg', phone, 80, nativeImage)).toEqual({ dataBase64: jpeg, format: 'jpeg' })
    expect(nativeImage.createFromBuffer).not.toHaveBeenCalled()
  })

  it('resizes 2x CDP images to logical pixels', () => {
    const raw = mockImage(retina)
    const nativeImage = { createFromBuffer: () => raw, createFromBitmap: vi.fn() }
    const result = normalizeBrowserFrame('test', 'png', phone, 80, nativeImage)
    expect(raw.resize).toHaveBeenCalledWith(expect.objectContaining(phone))
    expect(result?.format).toBe('png')
  })

  it('unwraps an Electron @2x capturePage image before downscaling', () => {
    const raw = mockImage(retina)
    const nativeImage = { createFromBuffer: vi.fn(), createFromBitmap: vi.fn(() => raw) }
    const result = normalizeBrowserFrame(mockImage(phone, 2), 'jpeg', phone, 80, nativeImage)
    expect(nativeImage.createFromBitmap).toHaveBeenCalledWith(expect.any(Buffer), retina)
    expect(raw.resize).toHaveBeenCalledWith(expect.objectContaining(phone))
    expect(result?.format).toBe('jpeg')
  })

  it('discards in-flight landscape images after a portrait switch', () => {
    const old = mockImage({ width: 1280, height: 720 })
    const nativeImage = { createFromBuffer: () => old, createFromBitmap: vi.fn() }
    expect(normalizeBrowserFrame('test', 'jpeg', phone, 80, nativeImage)).toBeNull()
    expect(old.resize).not.toHaveBeenCalled()
  })
})
