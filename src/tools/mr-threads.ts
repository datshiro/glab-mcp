import { writeFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { GitLabClient } from '../gitlab-client.js'
import { MARKER_RE } from './mr-review-helpers.js'
import { MAX_ITEMS, fetchAllPages } from './mr-review-reconcile.js'

// A caller puts this marker in its own replies, so they can be told apart from replies the token user wrote by hand.
export const FOLLOWUP_RE = /<!-- glab-mcp-followup:([0-9a-f]{40}) -->/

const HEADING_RE = /^\*\*\[([A-Z]+)\] (.+)\*\*$/m
const MAX_BODY = 1500

interface RawNote {
  id: number
  author?: { id: number; username: string }
  body: string
  system?: boolean
  created_at: string
  resolvable?: boolean
  resolved?: boolean
  resolved_by?: { username: string } | null
  position?: {
    head_sha?: string
    new_path?: string | null
    new_line?: number | null
    old_path?: string | null
    old_line?: number | null
  }
}

interface RawDiscussion {
  id: string
  notes: RawNote[]
}

export interface ThreadNote {
  note_id: number
  author: string
  created_at: string
  body: string
  truncated: boolean
  followup_head_sha: string | null
}

export interface MrThread {
  id: string
  own_finding: { severity: string; title: string } | null
  resolvable: boolean
  resolved: boolean
  resolved_by: string | null
  file: string | null
  new_line: number | null
  old_line: number | null
  position_head_sha: string | null
  root: ThreadNote
  replies: ThreadNote[]
}

export interface MrThreads {
  me: string
  head_sha: string
  truncated: boolean
  versions: Array<{ head_sha: string; created_at: string }>
  threads: MrThread[]
}

function toNote(n: RawNote, me: number): ThreadNote {
  const followup = n.author?.id === me ? n.body.match(FOLLOWUP_RE) : null
  const body = n.body.replace(/<!--[\s\S]*?-->/g, '').trim()
  return {
    note_id: n.id,
    author: n.author?.username ?? '',
    created_at: n.created_at,
    body: body.slice(0, MAX_BODY),
    truncated: body.length > MAX_BODY,
    followup_head_sha: followup ? followup[1] : null,
  }
}

function toThread(d: RawDiscussion, me: number): MrThread | null {
  const root = d.notes?.[0]
  if (!root || root.system) return null
  const own = root.author?.id === me && MARKER_RE.test(root.body)
  if (!root.resolvable && !own) return null
  const heading = own ? root.body.match(HEADING_RE) : null
  return {
    id: d.id,
    own_finding: own ? { severity: heading?.[1].toLowerCase() ?? '', title: heading?.[2] ?? '' } : null,
    resolvable: root.resolvable ?? false,
    resolved: root.resolved ?? false,
    resolved_by: root.resolved_by?.username ?? null,
    file: root.position?.new_path ?? root.position?.old_path ?? null,
    new_line: root.position?.new_line ?? null,
    old_line: root.position?.old_line ?? null,
    position_head_sha: root.position?.head_sha ?? null,
    root: toNote(root, me),
    replies: d.notes.slice(1).filter(n => !n.system).map(n => toNote(n, me)),
  }
}

export async function listMrThreadsTool(
  client: GitLabClient,
  args: { project_id: number | string; mr_iid: number; save_to?: string },
) {
  if (args.save_to !== undefined && (!isAbsolute(args.save_to) || !args.save_to.endsWith('.json'))) {
    throw new Error('save_to must be an absolute path ending in .json')
  }
  const project = typeof args.project_id === 'string' ? encodeURIComponent(args.project_id) : String(args.project_id)
  const base = `/api/v4/projects/${project}/merge_requests/${Number(args.mr_iid)}`
  const [user, mr, versions, discussions] = await Promise.all([
    client.request<{ id: number; username: string }>('/api/v4/user'),
    client.request<{ sha: string }>(base),
    fetchAllPages<{ head_commit_sha: string; created_at: string }>(client, `${base}/versions`),
    fetchAllPages<RawDiscussion>(client, `${base}/discussions`),
  ])
  const result: MrThreads = {
    me: user.username,
    head_sha: mr.sha,
    truncated: discussions.length >= MAX_ITEMS,
    versions: versions.map(v => ({ head_sha: v.head_commit_sha, created_at: v.created_at })),
    threads: discussions.map(d => toThread(d, user.id)).filter((t): t is MrThread => t !== null),
  }
  if (args.save_to === undefined) return result
  // wx: never overwrite, so a wrong path cannot destroy a file
  await writeFile(args.save_to, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
  return {
    saved_to: args.save_to,
    head_sha: result.head_sha,
    truncated: result.truncated,
    threads: result.threads.length,
    own_findings: result.threads.filter(t => t.own_finding).length,
  }
}
