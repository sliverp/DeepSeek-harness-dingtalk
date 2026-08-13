import { describe, expect, it, vi } from 'vitest'
import { detectImageMediaType, extractMessage, inboundContent } from '../src/inbound.js'
import { message, testConfig } from './fixtures.js'

function context(): never {
  return {
    attachments: {
      imageLimits: { maxImagesPerMessage: 4, maxMessageImageBytes: 100, maxImageBytes: 100 },
      saveImage: vi.fn(async ({ data, mediaType }: { data: Buffer; mediaType: string }) => ({
        attachmentId: 'sha256:image', mediaType, bytes: data.byteLength, width: 1, height: 1,
      })),
    },
  } as never
}

describe('DingTalk inbound content', () => {
  it('extracts text, picture, rich text, and voice transcription', () => {
    expect(extractMessage(message('hello')).text).toBe('hello')
    expect(extractMessage(message('', { msgtype: 'picture', content: { downloadCode: 'code-1' } })))
      .toEqual({ text: '[图片]', imageDownloadCodes: ['code-1'] })
    expect(extractMessage(message('', {
      msgtype: 'richText', content: { richText: [{ text: 'caption' }, { type: 'picture', downloadCode: 'code-2' }] },
    }))).toEqual({ text: 'caption', imageDownloadCodes: ['code-2'] })
    expect(extractMessage(message('', { msgtype: 'audio', content: { recognition: 'voice text' } })).text).toBe('voice text')
  })

  it('downloads and stores DingTalk pictures as Harness images', async () => {
    const api = { downloadImage: vi.fn(async () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) }
    const blocks = await inboundContent(context(), testConfig(), api as never, message('', {
      msgtype: 'picture', content: { downloadCode: 'code-1' },
    }))
    expect(blocks[1]).toMatchObject({ type: 'image', attachment: { mediaType: 'image/png' } })
    expect(api.downloadImage).toHaveBeenCalledWith('code-1')
  })

  it('stores images but emits metadata for text-only models', async () => {
    const api = { downloadImage: vi.fn(async () => Buffer.from([0xff, 0xd8, 0xff, 0])) }
    const blocks = await inboundContent(context(), testConfig(), api as never, message('', {
      msgtype: 'picture', content: { downloadCode: 'code-1' },
    }), false)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ type: 'text', text: expect.stringContaining('text-only') })
  })

  it('enforces attachment limits and image signatures', async () => {
    const api = { downloadImage: vi.fn(async () => Buffer.alloc(101)) }
    await expect(inboundContent(context(), testConfig(), api as never, message('', {
      msgtype: 'picture', content: { downloadCode: 'code-1' },
    }))).rejects.toThrow('attachment limit')
    expect(detectImageMediaType(Buffer.from('GIF89a'))).toBe('image/gif')
    const webp = Buffer.alloc(12)
    webp.write('RIFF', 0)
    webp.write('WEBP', 8)
    expect(detectImageMediaType(webp)).toBe('image/webp')
    expect(() => detectImageMediaType(Buffer.from('invalid'))).toThrow('unrecognized')
  })
})
