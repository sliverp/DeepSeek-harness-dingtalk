import { describe, expect, it, vi } from 'vitest'
import { DingTalkApiClient } from '../src/api.js'
import { testConfig } from './fixtures.js'

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('DingTalkApiClient', () => {
  it('gets a modern token and sends replies as native DingTalk Markdown', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ accessToken: 'api-token', expireIn: 7200 }))
      .mockResolvedValueOnce(json({ errcode: 0 }))
    const api = new DingTalkApiClient('ding-client', 'secret', testConfig(), fetchMock)
    await api.sendText('https://api.dingtalk.com/session/send', 'hello')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const webhook = fetchMock.mock.calls[1]
    expect(webhook?.[1]).toMatchObject({ method: 'POST', headers: expect.objectContaining({ 'x-acs-dingtalk-access-token': 'api-token' }) })
    expect(JSON.parse(String(webhook?.[1]?.body))).toEqual({
      msgtype: 'markdown',
      markdown: { title: 'DeepSeek Harness', text: 'hello' },
    })
  })

  it('uploads image media and sends its DingTalk URL as markdown', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ errcode: 0, access_token: 'oapi-token', expires_in: 7200 }))
      .mockResolvedValueOnce(json({ errcode: 0, media_id: '@media-id' }))
      .mockResolvedValueOnce(json({ accessToken: 'api-token', expireIn: 7200 }))
      .mockResolvedValueOnce(json({ errcode: 0 }))
    const api = new DingTalkApiClient('ding-client', 'secret', testConfig(), fetchMock)
    await api.sendImage('https://api.dingtalk.com/session/send', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'test.png')
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBeInstanceOf(FormData)
    const sent = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))
    expect(sent.markdown.text).toContain('https://down.dingtalk.com/media/media-id')
  })

  it('exchanges a download code and returns image bytes', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ accessToken: 'api-token', expireIn: 7200 }))
      .mockResolvedValueOnce(json({ downloadUrl: 'https://download.dingtalk.com/signed/image' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    const api = new DingTalkApiClient('ding-client', 'secret', testConfig(), fetchMock)
    await expect(api.downloadImage('download-code')).resolves.toEqual(Buffer.from([1, 2, 3]))
  })

  it('accepts an authenticated DingTalk HTTP signed download URL', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ accessToken: 'api-token', expireIn: 7200 }))
      .mockResolvedValueOnce(json({ downloadUrl: 'http://download.dingtalk.com/signed/file' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([4, 5, 6]), { status: 200 }))
    const api = new DingTalkApiClient('ding-client', 'secret', testConfig(), fetchMock)
    await expect(api.downloadFile('download-code')).resolves.toEqual(Buffer.from([4, 5, 6]))
  })

  it('uploads and sends files with the DingTalk-required @ mediaId', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ errcode: 0, access_token: 'oapi-token', expires_in: 7200 }))
      .mockResolvedValueOnce(json({ errcode: 0, media_id: '@media-file' }))
      .mockResolvedValueOnce(json({ accessToken: 'api-token', expireIn: 7200 }))
      .mockResolvedValueOnce(json({ errcode: 0 }))
    const api = new DingTalkApiClient('ding-client', 'secret', testConfig(), fetchMock)
    await api.sendFile('https://api.dingtalk.com/session/send', Buffer.from('csv data'), '../report.csv')
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('type=file')
    const sent = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))
    expect(sent).toEqual({
      msgtype: 'file',
      file: { mediaId: '@media-file', fileName: '.._report.csv', fileType: 'csv' },
    })
  })

  it('retries transient webhook failures and rejects insecure URLs', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ accessToken: 'api-token', expireIn: 7200 }))
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json({ errcode: 0 }))
    const api = new DingTalkApiClient('ding-client', 'secret', testConfig({ sendRetries: 1 }), fetchMock)
    await api.sendText('https://api.dingtalk.com/session/send', 'hello')
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await expect(api.sendText('http://localhost/send', 'hello')).rejects.toThrow('HTTPS')
  })

  it('does not treat a success=false webhook response as successful', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ accessToken: 'api-token', expireIn: 7200 }))
      .mockResolvedValueOnce(json({ success: false }))
    const api = new DingTalkApiClient('ding-client', 'secret', testConfig(), fetchMock)
    await expect(api.sendText('https://api.dingtalk.com/session/send', 'hello')).rejects.toThrow('success=false')
  })
})
