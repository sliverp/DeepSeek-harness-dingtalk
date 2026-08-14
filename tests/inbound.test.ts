import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectImageMediaType, extractMessage, inboundContent, safeFileName } from '../src/inbound.js'
import { message, testConfig } from './fixtures.js'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function workspace(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'dsh-dingtalk-inbound-'))
  temporaryDirectories.push(path)
  return path
}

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
  it('extracts text, pictures, files, rich text, and voice transcription', () => {
    expect(extractMessage(message('hello')).text).toBe('hello')
    expect(extractMessage(message('', { msgtype: 'picture', content: { downloadCode: 'code-1' } })))
      .toEqual({ text: '[图片]', imageDownloadCodes: ['code-1'], files: [] })
    expect(extractMessage(message('', {
      msgtype: 'richText', content: { richText: [{ text: 'caption' }, { type: 'picture', downloadCode: 'code-2' }] },
    }))).toEqual({ text: 'caption', imageDownloadCodes: ['code-2'], files: [] })
    expect(extractMessage(message('', {
      msgtype: 'file', content: { fileName: 'report.csv', downloadCode: 'file-code' },
    }))).toEqual({
      text: '[文件: report.csv]', imageDownloadCodes: [],
      files: [{ fileName: 'report.csv', downloadCode: 'file-code' }],
    })
    expect(extractMessage(message('', { msgtype: 'audio', content: { recognition: 'voice text' } })).text).toBe('voice text')
  })

  it('downloads ordinary files into a private workspace inbox and exposes their safe path', async () => {
    const cwd = await workspace()
    const api = { downloadFile: vi.fn(async () => Buffer.from('id,value\n1,ok\n')) }
    const blocks = await inboundContent(context(), testConfig({ cwd }), api as never, message('', {
      msgtype: 'file', content: { fileName: '../../report.csv', downloadCode: 'file-code' },
    }))
    expect(api.downloadFile).toHaveBeenCalledWith('file-code')
    const text = blocks[0]?.type === 'text' ? blocks[0].text : ''
    expect(text).toContain('[DingTalk file downloaded: report.csv.')
    const absolutePath = /Absolute path: ([^\n]+report\.csv)\./.exec(text)?.[1]
    expect(absolutePath).toBeDefined()
    expect(await readFile(absolutePath!, 'utf8')).toBe('id,value\n1,ok\n')
    expect(absolutePath).toContain(join(cwd, '.dsh-dingtalk', 'inbox'))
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

  it('enforces file, attachment, and image signature limits', async () => {
    const cwd = await workspace()
    const fileApi = { downloadFile: vi.fn(async () => Buffer.alloc(5)) }
    await expect(inboundContent(context(), testConfig({ cwd, maxInboundFileBytes: 4 }), fileApi as never, message('', {
      msgtype: 'file', content: { fileName: 'large.bin', downloadCode: 'file-code' },
    }))).rejects.toThrow('inbound file limit')

    const imageApi = { downloadImage: vi.fn(async () => Buffer.alloc(101)) }
    await expect(inboundContent(context(), testConfig(), imageApi as never, message('', {
      msgtype: 'picture', content: { downloadCode: 'code-1' },
    }))).rejects.toThrow('attachment limit')
    expect(detectImageMediaType(Buffer.from('GIF89a'))).toBe('image/gif')
    const webp = Buffer.alloc(12)
    webp.write('RIFF', 0)
    webp.write('WEBP', 8)
    expect(detectImageMediaType(webp)).toBe('image/webp')
    expect(() => detectImageMediaType(Buffer.from('invalid'))).toThrow('unrecognized')
    expect(safeFileName('..\\..\\secret.txt')).toBe('secret.txt')
  })
})
