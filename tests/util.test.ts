import { describe, expect, it } from 'vitest'
import { baseSessionIdOf, newSessionIdFor, SeenMessageIds, sessionIdFor, truncateText, withTimeout } from '../src/util.js'
import { message } from './fixtures.js'

describe('DingTalk utilities', () => {
  it('creates stable isolated session ids', () => {
    const direct = sessionIdFor('account', message('one'))
    expect(sessionIdFor('account', message('two'))).toBe(direct)
    expect(sessionIdFor('account', message('group', { conversationType: '2' }))).not.toBe(direct)
    expect(direct).toMatch(/^dingtalk-v2-single-[a-f0-9]{32}$/)
  })

  it('mints and recognizes durable successor session ids', () => {
    const base = sessionIdFor('account', message('one'))
    const next = newSessionIdFor(base)
    expect(next).toMatch(new RegExp(`^${base}-new-[a-f0-9-]+$`))
    expect(baseSessionIdOf(base)).toBe(base)
    expect(baseSessionIdOf(next)).toBe(base)
    expect(baseSessionIdOf(base.replace('v2', 'v1'))).toBeUndefined()
  })

  it('truncates by Unicode code point', () => {
    expect(truncateText('甲乙丙丁', 3, '…')).toBe('甲乙…')
    expect(truncateText(' ok ', 10)).toBe('ok')
  })

  it('bounds duplicate memory and labels duplicates', () => {
    const seen = new SeenMessageIds(2)
    expect(seen.hasOrAdd('a')).toBe(false)
    expect(seen.hasOrAdd('a')).toBe(true)
    seen.hasOrAdd('b')
    seen.hasOrAdd('c')
    expect(seen.hasOrAdd('a')).toBe(false)
  })

  it('labels timeouts', async () => {
    await expect(withTimeout(new Promise(() => undefined), 5, 'operation')).rejects.toThrow('operation timed out')
  })
})
