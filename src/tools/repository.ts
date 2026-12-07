import { GitLabClient } from '../gitlab-client.js'

function encodeId(id: number | string): string {
  return typeof id === 'string' ? encodeURIComponent(id) : String(id)
}

export async function createBranchTool(
  client: GitLabClient,
  args: { project_id: number | string; branch: string; ref: string }
) {
  const branch = await client.request<{ name: string; commit: { id: string }; protected: boolean; web_url: string }>(
    `/api/v4/projects/${encodeId(args.project_id)}/repository/branches`,
    { method: 'POST', body: JSON.stringify({ branch: args.branch, ref: args.ref }) }
  )
  return { name: branch.name, commit_sha: branch.commit.id, protected: branch.protected, url: branch.web_url }
}
