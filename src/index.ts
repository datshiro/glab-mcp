#!/usr/bin/env node

// Subcommand routing — must run before the TTY check
if (process.argv[2] === 'init') {
  const { runInit } = await import('./cli/init.js')
  await runInit()
  process.exit(0)
}

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { loadConfig } from './config.js'
import { GitLabClient } from './gitlab-client.js'
import { createMrTool, updateMrTool, listMrsTool, listLabelsTool, commentMrTool, approveMrTool, getMrTool, mergeMrTool, listMrDiscussionsTool, resolveMrDiscussionTool, replyMrDiscussionTool, getMrStatusChecksTool } from './tools/mr.js'
import { listMrThreadsTool } from './tools/mr-threads.js'
import { postReviewFindingsTool } from './tools/mr-review.js'
import { getPipelineStatusTool, getPipelineErrorsTool, listPipelineJobsTool, retryPipelineTool, getJobDetailTool, playJobTool, watchJobTool } from './tools/pipeline.js'
import { shipMrTool, watchPipelineTool } from './tools/workflow.js'
import { createBranchTool } from './tools/repository.js'

// When run directly in a terminal (not piped by an MCP client), explain how to use it.
if (process.stdin.isTTY) {
  console.log(`glab-mcp — GitLab MCP server

This process communicates over stdin/stdout using the MCP protocol.
It is meant to be launched by an MCP client (Claude Code, Claude Desktop, Cursor),
not run directly in a terminal.

Quick setup:

  npx glab-mcp init

Or add it to your MCP client config manually:

  {
    "mcpServers": {
      "gitlab": {
        "command": "npx",
        "args": ["-y", "glab-mcp"],
        "env": {
          "GITLAB_URL": "https://gitlab.com",
          "GITLAB_PAT": "glpat-xxxx"
        }
      }
    }
  }

Required environment variables:
  GITLAB_URL   Your GitLab instance URL (e.g. https://gitlab.com)
  GITLAB_PAT   Personal Access Token with api scope
`)
  process.exit(0)
}

const config = loadConfig()
const client = new GitLabClient(config.url, config.pat)

const server = new McpServer({
  name: 'glab-mcp',
  version: '1.0.0',
})

// ── MR tools ──────────────────────────────────────────────────────────────────

server.registerTool('create_mr', {
  description: 'Create a GitLab merge request. Use this when creating a new MR for a GitLab project path (e.g. "group/project" extracted from a GitLab URL like https://gitlab.example.com/group/project).',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" from https://gitlab.example.com/group/project/-/merge_requests/...)'),
    source_branch: z.string().describe('Source branch name'),
    target_branch: z.string().describe('Target branch name'),
    title: z.string().describe('MR title'),
    description: z.string().optional().describe('MR description'),
    labels: z.string().optional().describe('Comma-separated labels'),
  },
}, async (args) => {
  const result = await createMrTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('update_mr', {
  description: 'Update a GitLab merge request. Use when given a GitLab MR URL — extract the project path and MR IID from it.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" from https://gitlab.example.com/group/project/-/merge_requests/...)'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    title: z.string().optional().describe('New MR title'),
    description: z.string().optional().describe('New MR description'),
    labels: z.string().optional().describe('Comma-separated labels'),
    target_branch: z.string().optional().describe('New target branch'),
    state_event: z.enum(['close', 'reopen']).optional().describe('Close or reopen the MR'),
  },
}, async (args) => {
  const result = await updateMrTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('list_mrs', {
  description: 'List merge requests for a GitLab project. Use when given a GitLab project URL or path — extract "namespace/project" from the URL as project_id.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" from https://gitlab.example.com/group/project/-/merge_requests/...)'),
    state: z.enum(['opened', 'closed', 'merged', 'all']).optional().describe('Filter by state'),
    author: z.string().optional().describe('Filter by author username'),
    labels: z.string().optional().describe('Filter by labels (comma-separated)'),
    page: z.coerce.number().int().min(1).optional().describe('Page number'),
    per_page: z.coerce.number().int().min(1).max(100).optional().describe('Items per page'),
  },
}, async (args) => {
  const result = await listMrsTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('get_mr', {
  description: 'Get one GitLab merge request: state, head sha, author username, and whether the current user has approved it.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
  },
}, async (args) => {
  const result = await getMrTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('list_labels', {
  description: 'List labels for a GitLab project',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" from https://gitlab.example.com/group/project/-/...)'),
    search: z.string().optional().describe('Filter labels by name'),
    page: z.coerce.number().int().min(1).optional().describe('Page number'),
    per_page: z.coerce.number().int().min(1).max(100).optional().describe('Items per page'),
  },
}, async (args) => {
  const result = await listLabelsTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('comment_mr', {
  description: 'Post a comment on a merge request. Given a GitLab MR URL (https://gitlab.example.com/group/project/-/merge_requests/42), use "group/project" as project_id and 42 as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    body: z.string().describe('Comment body'),
  },
}, async (args) => {
  const result = await commentMrTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('approve_mr', {
  description: 'Approve a GitLab merge request. Given a GitLab MR URL, extract "group/project" as project_id and the trailing number as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    sha: z.string().min(1).optional().describe('Head commit SHA the approval is for; GitLab rejects the approval if the MR head differs'),
  },
}, async (args) => {
  const result = await approveMrTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('merge_mr', {
  description: 'Merge (pull/accept) a GitLab merge request. Given a GitLab MR URL, extract "group/project" as project_id and the trailing number as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    merge_commit_message: z.string().optional().describe('Custom merge commit message'),
  },
}, async (args) => {
  const result = await mergeMrTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('list_mr_discussions', {
  description: 'List discussion threads on a GitLab merge request (includes inline code comments and resolve status). Use when given a GitLab MR URL — extract "group/project" as project_id and the MR number as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    page: z.coerce.number().int().min(1).optional().describe('Page number'),
    per_page: z.coerce.number().int().min(1).max(100).optional().describe('Items per page'),
  },
}, async (args) => {
  const result = await listMrDiscussionsTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('list_mr_threads', {
  description: 'List every review thread of a GitLab merge request in a compact form: all pages, replies, resolve state, position, and which threads post_review_findings created for the token user (own_finding). System notes and plain comments are left out. Set save_to to write the result to a file and get only counts back, which keeps comment text out of the conversation.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    save_to: z.string().optional().describe('Absolute path of a new .json file for the result; an existing file is never overwritten'),
  },
}, async (args) => {
  const result = await listMrThreadsTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('resolve_mr_discussion', {
  description: 'Mark a GitLab merge request discussion thread as resolved (or unresolved). Only works on resolvable threads — get discussion_id from the top-level "id" field of list_mr_discussions. Given a GitLab MR URL, extract "group/project" as project_id and the trailing number as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    discussion_id: z.string().describe('Discussion thread ID — the top-level "id" field from list_mr_discussions'),
    resolved: z.boolean().optional().describe('true to resolve (default), false to unresolve'),
  },
}, async (args) => {
  const result = await resolveMrDiscussionTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('reply_mr_discussion', {
  description: 'Reply inside a specific GitLab merge request discussion thread (adds a note to the existing thread rather than a new top-level comment). Get discussion_id from the top-level "id" field of list_mr_discussions. Given a GitLab MR URL, extract "group/project" as project_id and the trailing number as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    discussion_id: z.string().describe('Discussion thread ID — the top-level "id" field from list_mr_discussions'),
    body: z.string().describe('Reply body (markdown)'),
  },
}, async (args) => {
  const result = await replyMrDiscussionTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('post_review_findings', {
  description: 'Post a code-review report as anchored inline discussions on a GitLab MR. Each finding becomes one discussion thread on the exact file:line (supports `suggestion` blocks). Re-runs reconcile: updates changed bodies, auto-resolves stale findings, skips unchanged ones. Off-diff findings fall back to general MR notes. Given a GitLab MR URL, extract "group/project" as project_id and the trailing number as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    findings: z.array(z.object({
      file: z.string().describe('Path of the file containing the finding (must match the path in the MR diff)'),
      severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).describe('Severity level'),
      title: z.string().describe('Short title summarising the finding'),
      body: z.string().describe('Detailed explanation in markdown'),
      new_line: z.coerce.number().int().optional().describe('Line number on the new (added) side of the diff'),
      old_line: z.coerce.number().int().optional().describe('Line number on the old (deleted) side of the diff'),
      suggestion: z.string().optional().describe('Optional replacement code — rendered as a GitLab "Apply suggestion" block'),
    })).optional().describe('Structured findings array (preferred over report_markdown)'),
    report_markdown: z.string().optional().describe('Fallback: raw markdown report. Parser extracts findings matching "### [SEVERITY] path:line — title" headings. If nothing parses, the whole report is posted as a single MR note.'),
    dedupe: z.boolean().optional().describe('Reconcile against existing tool-tagged threads to avoid duplicates (default: true). Set false to always post fresh.'),
    auto_resolve_stale: z.boolean().optional().describe('Auto-resolve threads from previous runs that are no longer in the current findings (default: true). Set false to leave stale threads open.'),
    concurrency: z.coerce.number().int().min(1).max(20).optional().describe('Max parallel GitLab API requests (default: 4)'),
  },
}, async (args) => {
  const result = await postReviewFindingsTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('get_mr_status_checks', {
  description: 'Get external status checks (SonarQube, coverage, security scanners) for a GitLab merge request; returns status name, state, and report URL. Given a GitLab MR URL, extract "group/project" as project_id and the MR number as mr_iid.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    mr_iid: z.coerce.number().int().describe('MR internal ID (the number at the end of the GitLab MR URL)'),
    name_filter: z.string().optional().describe('Case-insensitive filter on status name (e.g. "sonar")'),
  },
}, async (args) => {
  const result = await getMrStatusChecksTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

// ── Repository tools ───────────────────────────────────────────────────────────

server.registerTool('create_branch', {
  description: 'Create a branch in a GitLab project from a branch, tag or commit SHA. Use this for protected branch patterns (e.g. release/*) that refuse creation via git push.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    branch: z.string().min(1).describe('Name of the new branch (e.g. release/1.2.0)'),
    ref: z.string().min(1).describe('Branch name, tag or commit SHA to create the branch from'),
  },
}, async (args) => {
  const result = await createBranchTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

// ── Pipeline tools ─────────────────────────────────────────────────────────────

server.registerTool('get_pipeline_status', {
  description: 'Get the latest pipeline status for a branch',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    ref: z.string().optional().describe('Branch/tag name (defaults to current git branch in working_dir)'),
    working_dir: z.string().optional().describe('Path to git repo for auto-detecting current branch'),
  },
}, async (args) => {
  const result = await getPipelineStatusTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('get_pipeline_errors', {
  description: 'Get error logs from failed pipeline jobs',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    pipeline_id: z.coerce.number().int().describe('Pipeline ID'),
    tail_lines: z.coerce.number().int().min(1).max(500).optional().describe('Number of log lines to return per job (default: 100)'),
  },
}, async (args) => {
  const result = await getPipelineErrorsTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('list_pipeline_jobs', {
  description: 'List all jobs in a pipeline',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    pipeline_id: z.coerce.number().int().describe('Pipeline ID'),
  },
}, async (args) => {
  const result = await listPipelineJobsTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('retry_pipeline', {
  description: 'Retry a failed pipeline',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    pipeline_id: z.coerce.number().int().describe('Pipeline ID'),
  },
}, async (args) => {
  const result = await retryPipelineTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('get_job_detail', {
  description: 'Get full details of a pipeline job including status, duration, runner, coverage, artifacts, and optionally the trace log',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    job_id: z.coerce.number().int().describe('Job ID'),
    include_trace: z.boolean().optional().describe('Include the job trace/log (default: false)'),
    tail_lines: z.coerce.number().int().min(1).max(500).optional().describe('Number of log lines to return (default: 100, requires include_trace)'),
  },
}, async (args) => {
  const result = await getJobDetailTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('play_job', {
  description: 'Trigger a manual pipeline job (e.g. deploy-stag-sea, deploy-service-on-test)',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    job_id: z.coerce.number().int().describe('Job ID to trigger'),
  },
}, async (args) => {
  const result = await playJobTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('watch_job', {
  description: 'Poll a single job until it reaches a terminal state (success/failed/canceled) or times out. Returns trace log on failure.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    job_id: z.coerce.number().int().describe('Job ID to watch'),
    timeout_minutes: z.coerce.number().min(0.1).max(120).optional().describe('Max minutes to wait (default: 30)'),
    include_trace_on_failure: z.boolean().optional().describe('Include job trace log on failure (default: true)'),
  },
}, async (args) => {
  const result = await watchJobTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

// ── Workflow tools ─────────────────────────────────────────────────────────────

server.registerTool('ship_mr', {
  description: 'Stage all changes, commit, push, and create a GitLab MR in one step. Aborts if secret files (.env, *.pem, etc.) are detected.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    target_branch: z.string().describe('Target branch for the MR (e.g. main)'),
    title: z.string().describe('MR title (also used as commit message if commit_message is not set)'),
    commit_message: z.string().optional().describe('Commit message (overrides title for the commit)'),
    description: z.string().optional().describe('MR description'),
    working_dir: z.string().optional().describe('Path to git repo (defaults to process.cwd())'),
  },
}, async (args) => {
  const result = await shipMrTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

server.registerTool('watch_pipeline', {
  description: 'Poll a pipeline until it reaches a terminal state (success/failed/canceled) or times out. Returns error logs on failure.',
  inputSchema: {
    project_id: z.union([z.number(), z.string()]).describe('Project ID or URL-encoded path — extract everything between the host and /-/ from a GitLab URL (e.g. "group/project" or "group/sub/project")'),
    pipeline_id: z.coerce.number().int().describe('Pipeline ID to watch'),
    timeout_minutes: z.coerce.number().min(0.1).max(120).optional().describe('Max minutes to wait (default: 30)'),
  },
}, async (args) => {
  const result = await watchPipelineTool(client, args)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})

// ── Start ──────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport()
await server.connect(transport)
process.stderr.write(`glab-mcp: connected to ${config.url}\n`)
