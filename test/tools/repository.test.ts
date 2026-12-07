import { describe, it, expect, vi } from 'vitest'
import { GitLabClient, GitLabError } from '../../src/gitlab-client.js'
import { createBranchTool } from '../../src/tools/repository.js'

const branchPayload = {
  name: 'release/1.2',
  commit: { id: 'a1b2c3d4' },
  protected: true,
  web_url: 'https://gl.example.com/group/project/-/tree/release/1.2',
}

function makeClient(request: ReturnType<typeof vi.fn>) {
  return { request, getJobTrace: vi.fn() } as unknown as GitLabClient
}

describe('create_branch', () => {
  it('POSTs branch and ref to the repository branches endpoint', async () => {
    const request = vi.fn().mockResolvedValue(branchPayload)
    await createBranchTool(makeClient(request), { project_id: 42, branch: 'release/1.2', ref: 'main' })

    expect(request).toHaveBeenCalledTimes(1)
    const [path, opts] = request.mock.calls[0]
    expect(path).toBe('/api/v4/projects/42/repository/branches')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toEqual({ branch: 'release/1.2', ref: 'main' })
  })

  it('URL-encodes a project path', async () => {
    const request = vi.fn().mockResolvedValue(branchPayload)
    await createBranchTool(makeClient(request), { project_id: 'group/sub/project', branch: 'release/1.2', ref: 'v1.1.0' })

    expect(request.mock.calls[0][0]).toBe('/api/v4/projects/group%2Fsub%2Fproject/repository/branches')
  })

  it('returns name, commit sha, protected flag and url', async () => {
    const request = vi.fn().mockResolvedValue(branchPayload)
    const result = await createBranchTool(makeClient(request), { project_id: 42, branch: 'release/1.2', ref: 'main' })

    expect(result).toEqual({
      name: 'release/1.2',
      commit_sha: 'a1b2c3d4',
      protected: true,
      url: 'https://gl.example.com/group/project/-/tree/release/1.2',
    })
  })

  it('propagates GitLab errors such as an existing branch', async () => {
    const request = vi.fn().mockRejectedValue(new GitLabError('GitLab API error 400: Branch already exists', 400))

    await expect(
      createBranchTool(makeClient(request), { project_id: 42, branch: 'release/1.2', ref: 'main' })
    ).rejects.toThrow('Branch already exists')
  })
})
