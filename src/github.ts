import { App as OctokitApp, Octokit } from "octokit";
import fs from "fs";
import { config } from "./config";

export interface ParsedPRUrl {
  owner: string;
  repo: string;
  prNumber: number;
}

export interface ApprovalStatus {
  current: number;
  required: number | null;
}

export class GitHubService {
  private app: OctokitApp;

  constructor() {
    const privateKey = fs.readFileSync(config.github.privateKeyPath, "utf-8");
    this.app = new OctokitApp({
      appId: config.github.appId,
      privateKey,
      webhooks: { secret: config.github.webhookSecret },
    });
  }

  async getOctokit(owner: string, repo: string): Promise<Octokit> {
    const { data: installation } =
      await this.app.octokit.rest.apps.getRepoInstallation({ owner, repo });
    return this.app.getInstallationOctokit(installation.id);
  }

  getApp(): OctokitApp {
    return this.app;
  }

  /**
   * Get the number of required approving reviews from branch protection rules
   * or repository rulesets. Checks legacy branch protection first, then falls
   * back to the newer rulesets API.
   */
  async getRequiredApprovals(
    octokit: Octokit,
    owner: string,
    repo: string,
    branch: string,
  ): Promise<number | null> {
    // Try legacy branch protection rules first
    try {
      const { data } = await octokit.rest.repos.getBranchProtection({
        owner,
        repo,
        branch,
      });
      const count = data.required_pull_request_reviews?.required_approving_review_count;
      if (count != null) return count;
    } catch {
      // No legacy branch protection or insufficient permissions
    }

    // Try newer repository rulesets (branch-specific rules)
    try {
      const { data: rules } = await octokit.request(
        "GET /repos/{owner}/{repo}/rules/branches/{branch}",
        { owner, repo, branch },
      );

      for (const rule of rules as any[]) {
        if (rule.type === "pull_request" && rule.parameters?.required_approving_review_count != null) {
          return rule.parameters.required_approving_review_count;
        }
      }
    } catch {
      // Branch rules endpoint not available
    }

    // Try listing rulesets directly and fetching their details
    try {
      const { data: rulesets } = await octokit.request(
        "GET /repos/{owner}/{repo}/rulesets",
        { owner, repo, includes_parents: true },
      );

      for (const ruleset of rulesets as any[]) {
        if (ruleset.enforcement !== "active") continue;

        const { data: fullRuleset } = await octokit.request(
          "GET /repos/{owner}/{repo}/rulesets/{ruleset_id}",
          { owner, repo, ruleset_id: ruleset.id },
        );

        const rules = (fullRuleset as any).rules ?? [];
        for (const rule of rules) {
          if (rule.type === "pull_request" && rule.parameters?.required_approving_review_count != null) {
            return rule.parameters.required_approving_review_count;
          }
        }
      }
    } catch {
      // Rulesets not available
    }

    return null;
  }

  /**
   * Count the current number of unique approvals on a PR.
   * Only counts the latest review per user.
   */
  async countCurrentApprovals(
    octokit: Octokit,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<number> {
    const { data: reviews } = await octokit.rest.pulls.listReviews({
      owner,
      repo,
      pull_number: pullNumber,
    });

    const latestByUser = new Map<string, string>();
    for (const review of reviews) {
      const user = review.user?.login ?? "";
      if (review.state === "APPROVED" || review.state === "CHANGES_REQUESTED") {
        latestByUser.set(user, review.state);
      }
    }

    let count = 0;
    for (const state of latestByUser.values()) {
      if (state === "APPROVED") count++;
    }
    return count;
  }

  /**
   * Get full approval status for a PR: current approvals and required count.
   */
  async getApprovalStatus(
    octokit: Octokit,
    owner: string,
    repo: string,
    pullNumber: number,
    baseBranch: string,
  ): Promise<ApprovalStatus> {
    const [current, required] = await Promise.all([
      this.countCurrentApprovals(octokit, owner, repo, pullNumber),
      this.getRequiredApprovals(octokit, owner, repo, baseBranch),
    ]);
    return { current, required };
  }

  /**
   * Format approval status for display, e.g. "0/1" or "2/2".
   * If no required count is configured, returns just the current count.
   */
  formatApprovalStatus(status: ApprovalStatus): string {
    if (status.required !== null) {
      return `${status.current}/${status.required}`;
    }
    return `${status.current}`;
  }

  /**
   * Parse a GitHub PR URL into its components.
   */
  parseUrl(url: string): ParsedPRUrl | null {
    const match = url.match(
      /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/,
    );
    if (!match) return null;

    return {
      owner: match[1],
      repo: match[2],
      prNumber: parseInt(match[3], 10),
    };
  }
}
