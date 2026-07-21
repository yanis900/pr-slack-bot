import { Request, Response, Router } from "express";
import crypto from "crypto";
import { WebClient } from "@slack/web-api";
import { config } from "./config";
import { Database, TrackedPR, Reaction } from "./database";
import { GitHubService } from "./github";

export class WebhookHandler {
  private slackClient: WebClient;
  private router: Router;

  constructor(
    private github: GitHubService,
    private db: Database,
  ) {
    this.slackClient = new WebClient(config.slack.botToken);
    this.router = Router();
    this.setupRoutes();
  }

  getRouter(): Router {
    return this.router;
  }

  private setupRoutes(): void {
    this.router.post("/github/webhooks", async (req: Request, res: Response) => {
      const signature = req.headers["x-hub-signature-256"] as string | undefined;
      const body = (req as any).rawBody || JSON.stringify(req.body);

      if (!this.verifySignature(body, signature)) {
        res.status(401).json({ error: "Invalid signature" });
        return;
      }

      const event = req.headers["x-github-event"] as string;
      const payload = req.body;

      try {
        switch (event) {
          case "pull_request_review":
            if (payload.action === "submitted") {
              await this.handlePullRequestReview(payload);
            } else if (payload.action === "dismissed") {
              await this.handlePullRequestReviewDismissed(payload);
            }
            break;

          case "pull_request_review_comment":
            if (payload.action === "created") {
              await this.handleComment(payload);
            } else if (payload.action === "deleted") {
              await this.handleCommentDeleted(payload);
            }
            break;

          case "issue_comment":
            if (payload.action === "created") {
              await this.handleComment(payload);
            } else if (payload.action === "deleted") {
              await this.handleCommentDeleted(payload);
            }
            break;

          case "pull_request":
            if (payload.action === "closed") {
              await this.handlePullRequestClosed(payload);
            }
            break;
        }
      } catch (error) {
        console.error("Error processing webhook:", error);
      }

      res.status(200).json({ ok: true });
    });
  }

  private verifySignature(payload: string, signature: string | undefined): boolean {
    if (!signature) return false;
    const expected =
      "sha256=" +
      crypto
        .createHmac("sha256", config.github.webhookSecret)
        .update(payload)
        .digest("hex");
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  }

  private async addReaction(tracked: TrackedPR, name: string): Promise<void> {
    try {
      await this.slackClient.reactions.add({
        channel: tracked.slack_channel_id,
        timestamp: tracked.slack_message_ts,
        name,
      });
    } catch (error: any) {
      if (error?.data?.error !== "already_reacted") {
        console.error(`Failed to add reaction ${name}:`, error);
      }
    }
  }

  private async removeReaction(tracked: TrackedPR, name: string): Promise<void> {
    try {
      await this.slackClient.reactions.remove({
        channel: tracked.slack_channel_id,
        timestamp: tracked.slack_message_ts,
        name,
      });
    } catch (error: any) {
      if (error?.data?.error !== "no_reaction") {
        console.error(`Failed to remove reaction ${name}:`, error);
      }
    }
  }

  private extractRepo(payload: any): string {
    const repo = payload.repository;
    return `${repo.owner.login}/${repo.name}`;
  }

  private async updateApprovalInMessage(
    tracked: TrackedPR,
    owner: string,
    repoName: string,
    prNumber: number,
  ): Promise<void> {
    try {
      const msgResult = await this.slackClient.conversations.history({
        channel: tracked.slack_channel_id,
        latest: tracked.slack_message_ts,
        inclusive: true,
        limit: 1,
      });

      const message = msgResult.messages?.[0];
      if (!message || !message.blocks) return;

      const blocks = message.blocks as any[];
      const cardBlock = blocks.find((b: any) => b.type === "card");
      if (!cardBlock?.subtitle?.text) return;

      const octokit = await this.github.getOctokit(owner, repoName);
      const { data: prData } = await octokit.rest.pulls.get({
        owner,
        repo: repoName,
        pull_number: prNumber,
      });
      const approvalStatus = await this.github.getApprovalStatus(
        octokit,
        owner,
        repoName,
        prNumber,
        prData.base.ref,
      );
      const approvalText = ` · ✅ ${this.github.formatApprovalStatus(approvalStatus)}`;

      const fullRepo = `${owner}/${repoName}`;
      const subtitleBase = `${fullRepo} · #${prNumber}`;
      cardBlock.subtitle.text = `${subtitleBase}${approvalText}`;

      await this.slackClient.chat.update({
        channel: tracked.slack_channel_id,
        ts: tracked.slack_message_ts,
        blocks,
        text: message.text || "",
      });
      console.log(`Updated approval status for ${fullRepo}#${prNumber}: ${this.github.formatApprovalStatus(approvalStatus)}`);
    } catch (error) {
      console.error(`Failed to update approval in message for ${owner}/${repoName}#${prNumber}:`, error);
    }
  }

  private async handlePullRequestReview(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);
    const [owner, repoName] = repo.split("/");
    const prNumber = payload.pull_request.number;
    const review = payload.review;

    const trackedPRs = this.db.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    console.log(`Review ${review.state} on ${repo}#${prNumber} by ${review.user?.login}`);

    for (const tracked of trackedPRs) {
      if (review.state === "approved") {
        await this.removeReaction(tracked, Reaction.Rejected);
        await this.addReaction(tracked, Reaction.Approved);
      } else if (review.state === "changes_requested") {
        await this.removeReaction(tracked, Reaction.Approved);
        await this.addReaction(tracked, Reaction.ChangesRequested);
      }
      await this.updateApprovalInMessage(tracked, owner, repoName, prNumber);
    }
  }

  private async handlePullRequestReviewDismissed(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);
    const [owner, repoName] = repo.split("/");
    const prNumber = payload.pull_request.number;

    const trackedPRs = this.db.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    console.log(`Review dismissed on ${repo}#${prNumber}`);

    const octokit = await this.github.getOctokit(owner, repoName);
    const { data: reviews } = await octokit.rest.pulls.listReviews({
      owner,
      repo: repoName,
      pull_number: prNumber,
    });

    const latestByUser = new Map<string, string>();
    for (const review of reviews) {
      const user = review.user?.login ?? "";
      if (review.state === "APPROVED" || review.state === "CHANGES_REQUESTED") {
        latestByUser.set(user, review.state);
      }
    }

    const reviewStates = new Set(latestByUser.values());

    for (const tracked of trackedPRs) {
      if (!reviewStates.has("APPROVED")) {
        await this.removeReaction(tracked, Reaction.Approved);
      }
      if (!reviewStates.has("CHANGES_REQUESTED")) {
        await this.removeReaction(tracked, Reaction.ChangesRequested);
      }
      await this.updateApprovalInMessage(tracked, owner, repoName, prNumber);
    }
  }

  private async handleComment(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);

    let prNumber: number;
    if (payload.pull_request) {
      prNumber = payload.pull_request.number;
    } else if (payload.issue?.pull_request) {
      prNumber = payload.issue.number;
    } else {
      return;
    }

    const trackedPRs = this.db.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    for (const tracked of trackedPRs) {
      await this.addReaction(tracked, Reaction.Comment);
    }
  }

  private async handleCommentDeleted(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);
    const [owner, repoName] = repo.split("/");

    let prNumber: number;
    if (payload.pull_request) {
      prNumber = payload.pull_request.number;
    } else if (payload.issue?.pull_request) {
      prNumber = payload.issue.number;
    } else {
      return;
    }

    const trackedPRs = this.db.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    const octokit = await this.github.getOctokit(owner, repoName);
    const { data: reviewComments } = await octokit.rest.pulls.listReviewComments({
      owner,
      repo: repoName,
      pull_number: prNumber,
    });
    const { data: issueComments } = await octokit.rest.issues.listComments({
      owner,
      repo: repoName,
      issue_number: prNumber,
    });

    if (reviewComments.length === 0 && issueComments.length === 0) {
      for (const tracked of trackedPRs) {
        await this.removeReaction(tracked, Reaction.Comment);
      }
    }
  }

  private async handlePullRequestClosed(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);
    const prNumber = payload.pull_request.number;
    const merged = payload.pull_request.merged;

    const trackedPRs = this.db.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    console.log(`PR ${repo}#${prNumber} ${merged ? "merged" : "closed"}`);

    this.db.updatePRStatus(repo, prNumber, merged ? "merged" : "closed");

    for (const tracked of trackedPRs) {
      if (merged) {
        await this.addReaction(tracked, Reaction.Merged);
      } else {
        await this.addReaction(tracked, Reaction.Closed);
      }
    }
  }
}
