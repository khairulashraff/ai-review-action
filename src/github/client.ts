import { Octokit } from '@octokit/rest'

export class GitHubAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitHubAuthError'
  }
}

export class GitHubRateLimitError extends Error {
  retryAfter: number

  constructor(retryAfter: number) {
    super(`Rate limited — retry after ${retryAfter}s`)
    this.name = 'GitHubRateLimitError'
    this.retryAfter = retryAfter
  }
}

export class GitHubNetworkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitHubNetworkError'
  }
}

export class GitHubClient {
  private octokit: Octokit

  constructor(token: string) {
    this.octokit = new Octokit({
      auth: token,
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    })
  }

  async validateToken(): Promise<string> {
    return this.withErrorHandling(async () => {
      const { data } = await this.octokit.users.getAuthenticated()
      return data.login
    })
  }

  async getIssue(owner: string, repo: string, issue_number: number): Promise<unknown> {
    return this.withErrorHandling(async () => {
      const { data } = await this.octokit.issues.get({ owner, repo, issue_number })
      return data
    })
  }

  async postComment(
    owner: string,
    repo: string,
    issue_number: number,
    body: string,
  ): Promise<{ html_url: string }> {
    return this.withErrorHandling(async () => {
      const { data } = await this.octokit.issues.createComment({ owner, repo, issue_number, body })
      return { html_url: data.html_url }
    })
  }

  // Posts a single grouped review: a summary body plus inline comments anchored
  // to diff lines. `event: COMMENT` means the bot comments without approving or
  // blocking the merge. The comments array is atomic — every anchor must be
  // valid (the caller validates against the parsed diff first) or GitHub 422s
  // the whole call.
  async createReview(
    owner: string,
    repo: string,
    prNumber: number,
    body: string,
    comments: Array<{ path: string; line: number; side: 'LEFT' | 'RIGHT'; body: string }>,
  ): Promise<{ html_url: string }> {
    return this.withErrorHandling(async () => {
      const { data } = await this.octokit.request(
        'POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews',
        { owner, repo, pull_number: prNumber, event: 'COMMENT', body, comments },
      )
      return { html_url: data.html_url }
    })
  }

  async getDiff(owner: string, repo: string, prNumber: number): Promise<string> {
    return this.withErrorHandling(async () => {
      const { data } = await this.octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
        owner,
        repo,
        pull_number: prNumber,
        headers: { accept: 'application/vnd.github.v3.diff' },
      })
      return data as unknown as string
    })
  }

  private async withErrorHandling<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await this.retryOnce(fn)
    } catch (err) {
      throw this.mapError(err)
    }
  }

  private async retryOnce<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (this.isNetworkError(err)) {
        return fn()
      }
      throw err
    }
  }

  private mapError(err: unknown): Error {
    const status = (err as { status?: number })?.status
    if (status === 401) return new GitHubAuthError('Bad credentials')
    if (status === 429) {
      const headers = (err as { response?: { headers?: Record<string, string> } })?.response
        ?.headers
      const retryAfter = parseInt(headers?.['retry-after'] ?? '60', 10)
      return new GitHubRateLimitError(retryAfter)
    }
    if (this.isNetworkError(err)) {
      return new GitHubNetworkError(String(err))
    }
    return err instanceof Error ? err : new Error(String(err))
  }

  private isNetworkError(err: unknown): boolean {
    const msg = String(err).toLowerCase()
    return (
      msg.includes('fetch failed') ||
      msg.includes('econnrefused') ||
      msg.includes('enotfound') ||
      msg.includes('econnreset') ||
      msg.includes('network') ||
      msg.includes('timeout') ||
      msg.includes('abort')
    )
  }
}
