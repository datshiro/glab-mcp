import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { GitLabClient } from '../../src/gitlab-client.js'
import { listMrThreadsTool, type MrThreads } from '../../src/tools/mr-threads.js'

const HASH = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const ME = { id: 7, username: 'bot-owner' }
const AUTHOR = { id: 8, username: 'dev' }
const finding = `**[MEDIUM] [conventions] hardcoded timeout**\n\nWhy.\n\n<!-- glab-mcp-finding:${HASH} -->`

function note(id: number, author: { id: number; username: string }, body: string, extra: Record<string, unknown> = {}) {
  return { id, author, body, system: false, created_at: `2026-01-0${id}T00:00:00Z`, resolvable: true, resolved: false, ...extra }
}

function clientFor(discussions: unknown[]) {
  const request = vi.fn(async (path: string, init?: { method?: string }) => {
    expect(init?.method ?? 'GET').toBe('GET')
    if (path === '/api/v4/user') return ME
    if (path.includes('/versions?')) return [{ head_commit_sha: HEAD, created_at: '2026-01-01T00:00:00Z' }]
    if (path.includes('/discussions?')) {
      const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
      return discussions.slice((page - 1) * 100, page * 100)
    }
    return { sha: HEAD }
  })
  return { request } as unknown as GitLabClient
}

const args = { project_id: 'group/project', mr_iid: 1 }
const list = async (discussions: unknown[]) => await listMrThreadsTool(clientFor(discussions), args) as MrThreads
const newPath = () => join(mkdtempSync(join(tmpdir(), 'threads-')), 'threads.json')

describe('list_mr_threads', () => {
  it('returns an own finding with its position, replies and resolver', async () => {
    const position = { head_sha: HEAD, new_path: 'a.ts', new_line: 5, old_path: null, old_line: null }
    const result = await list([
      { id: 'd1', notes: [note(1, ME, finding, { position, resolved: true, resolved_by: AUTHOR }), note(2, AUTHOR, 'On purpose.')] },
    ])
    expect(result).toMatchObject({ me: 'bot-owner', head_sha: HEAD, truncated: false, versions: [{ head_sha: HEAD }] })
    expect(result.threads[0]).toMatchObject({
      own_finding: { severity: 'medium', title: '[conventions] hardcoded timeout' },
      resolved: true, resolved_by: 'dev', file: 'a.ts', new_line: 5, position_head_sha: HEAD,
      replies: [{ author: 'dev', body: 'On purpose.', followup_head_sha: null }],
    })
    expect(result.threads[0].root.body).not.toContain('<!--')
  })

  it("does not take another person's marker for an own finding", async () => {
    const result = await list([{ id: 'd1', notes: [note(1, AUTHOR, finding)] }])
    expect(result.threads[0].own_finding).toBeNull()
  })

  it('reads the follow-up marker only from the token user', async () => {
    const reply = `Still stands.\n<!-- glab-mcp-followup:${HEAD} -->`
    const result = await list([{ id: 'd1', notes: [note(1, ME, finding), note(2, ME, reply), note(3, AUTHOR, reply)] }])
    expect(result.threads[0].replies.map(r => r.followup_head_sha)).toEqual([HEAD, null])
    expect(result.threads[0].replies[0].body).toBe('Still stands.')
  })

  it('drops system notes and plain comments but keeps an off-diff own finding', async () => {
    const result = await list([
      { id: 'sys', notes: [note(1, AUTHOR, 'added 1 commit', { system: true, resolvable: false })] },
      { id: 'plain', notes: [note(2, AUTHOR, 'LGTM', { resolvable: false })] },
      { id: 'off', notes: [note(3, ME, finding, { resolvable: false })] },
      { id: 'd1', notes: [note(4, ME, finding), note(5, AUTHOR, 'changed this line', { system: true })] },
    ])
    expect(result.threads.map(t => [t.id, t.replies.length])).toEqual([['off', 0], ['d1', 0]])
  })

  it('reads every page and flags a capped list', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `d${i}`, notes: [note(1, ME, finding)] }))
    const two = await list(many(150))
    expect([two.threads.length, two.truncated]).toEqual([150, false])
    const capped = await list(many(1200))
    expect([capped.threads.length, capped.truncated]).toEqual([1000, true])
  })

  it('clips a long body and says so', async () => {
    const result = await list([{ id: 'd1', notes: [note(1, ME, finding), note(2, AUTHOR, 'x'.repeat(2000))] }])
    expect(result.threads[0].replies[0].truncated).toBe(true)
    expect(result.threads[0].replies[0].body).toHaveLength(1500)
  })

  it('save_to writes the result and returns no comment text', async () => {
    const path = newPath()
    const client = clientFor([{ id: 'd1', notes: [note(1, ME, finding), note(2, AUTHOR, 'private reason')] }])
    const result = await listMrThreadsTool(client, { ...args, save_to: path })
    expect(result).toEqual({ saved_to: path, head_sha: HEAD, truncated: false, threads: 1, own_findings: 1 })
    expect(JSON.parse(readFileSync(path, 'utf8')).threads[0].replies[0].body).toBe('private reason')
  })

  it('save_to refuses an existing file, a relative path and another extension', async () => {
    const path = newPath()
    writeFileSync(path, 'keep')
    await expect(listMrThreadsTool(clientFor([]), { ...args, save_to: path })).rejects.toThrow(/EEXIST/)
    expect(readFileSync(path, 'utf8')).toBe('keep')
    await expect(listMrThreadsTool(clientFor([]), { ...args, save_to: 'threads.json' })).rejects.toThrow(/absolute/)
    await expect(listMrThreadsTool(clientFor([]), { ...args, save_to: '/tmp/x.sh' })).rejects.toThrow(/json/)
  })
})
