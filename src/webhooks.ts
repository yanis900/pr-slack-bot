import { Request, Response, Router } from "express";
import crypto from "crypto";
import { WebClient } from "@slack/web-api";
import { config } from "./config";
import { findAllByGitHubPR, TrackedPR, updatePRStatus, Reaction } from "./database";
import { getOctokit } from "./github";

const router = Router();

function verifyWebhookSignature(
  payload: string,
  signature: string | undefined,
): boolean {
  if (!signature) return false;
  const expected =
    "sha256=" +
    crypto
      .createHmac("sha256", config.github.webhookSecret)
      .update(payload)
      .digest("hex");
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

const slackClient = new WebClient(config.slack.botToken);

async function addReaction(tracked: TrackedPR, name: string): Promise<void> {
  try {
    await slackClient.reactions.add({
      channel: tracked.slack_channel_id,
      timestamp: tracked.slack_message_ts,
      name,
    });
  } catch (error: any) {
    // "already_reacted" is expected if reaction already exists
    if (error?.data?.error !== "already_reacted") {
      console.error(`Failed to add reaction ${name}:`, error);
    }
  }
}

async function removeReaction(tracked: TrackedPR, name: string): Promise<void> {
  try {
    await slackClient.reactions.remove({
      channel: tracked.slack_channel_id,
      timestamp: tracked.slack_message_ts,
      name,
    });
  } catch (error: any) {
    // "no_reaction" is expected if reaction doesn't exist
    if (error?.data?.error !== "no_reaction") {
      console.error(`Failed to remove reaction ${name}:`, error);
    }
  }
}

function extractRepo(payload: any): string {
  const repo = payload.repository;
  return `${repo.owner.login}/${repo.name}`;
}

async function handlePullRequestReview(payload: any): Promise<void> {
  const repo = extractRepo(payload);
  const prNumber = payload.pull_request.number;
  const review = payload.review;

  const trackedPRs = findAllByGitHubPR(repo, prNumber);
  if (trackedPRs.length === 0) return;

  for (const tracked of trackedPRs) {
    if (review.state === "approved") {
      await removeReaction(tracked, Reaction.Rejected);
      await addReaction(tracked, Reaction.Approved);
    } else if (review.state === "changes_requested") {
      await removeReaction(tracked, Reaction.Approved);
      await addReaction(tracked, Reaction.ChangesRequested);
    }
  }
}

async function handlePullRequestReviewDismissed(payload: any): Promise<void> {
  const repo = extractRepo(payload);
  const [owner, repoName] = repo.split("/");
  const prNumber = payload.pull_request.number;

  const trackedPRs = findAllByGitHubPR(repo, prNumber);
  if (trackedPRs.length === 0) return;

  // Fetch remaining reviews to determine which reactions should stay
  const octokit = await getOctokit(owner, repoName);
  const { data: reviews } = await octokit.rest.pulls.listReviews({
    owner: owner,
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
      await removeReaction(tracked, Reaction.Approved);
    }
    if (!reviewStates.has("CHANGES_REQUESTED")) {
      await removeReaction(tracked, Reaction.ChangesRequested);
    }
  }
}

async function handleComment(payload: any): Promise<void> {
  const repo = extractRepo(payload);

  // For issue_comment, check if it's on a PR
  let prNumber: number;
  if (payload.pull_request) {
    prNumber = payload.pull_request.number;
  } else if (payload.issue?.pull_request) {
    prNumber = payload.issue.number;
  } else {
    return; // Not a PR comment
  }

  const trackedPRs = findAllByGitHubPR(repo, prNumber);
  if (trackedPRs.length === 0) return;

  for (const tracked of trackedPRs) {
    await addReaction(tracked, Reaction.Comment);
  }
}

async function handleCommentDeleted(payload: any): Promise<void> {
  const repo = extractRepo(payload);
  const [owner, repoName] = repo.split("/");

  let prNumber: number;
  if (payload.pull_request) {
    prNumber = payload.pull_request.number;
  } else if (payload.issue?.pull_request) {
    prNumber = payload.issue.number;
  } else {
    return;
  }

  const trackedPRs = findAllByGitHubPR(repo, prNumber);
  if (trackedPRs.length === 0) return;

  // Check if any comments remain
  const octokit = await getOctokit(owner, repoName);
  const { data: reviewComments } = await octokit.rest.pulls.listReviewComments({
    owner: owner,
    repo: repoName,
    pull_number: prNumber,
  });
  const { data: issueComments } = await octokit.rest.issues.listComments({
    owner: owner,
    repo: repoName,
    issue_number: prNumber,
  });

  if (reviewComments.length === 0 && issueComments.length === 0) {
    for (const tracked of trackedPRs) {
      await removeReaction(tracked, Reaction.Comment);
    }
  }
}

async function handlePullRequestClosed(payload: any): Promise<void> {
  const repo = extractRepo(payload);
  const prNumber = payload.pull_request.number;
  const merged = payload.pull_request.merged;

  const trackedPRs = findAllByGitHubPR(repo, prNumber);
  if (trackedPRs.length === 0) return;

  // Update status in database
  updatePRStatus(repo, prNumber, merged ? "merged" : "closed");

  for (const tracked of trackedPRs) {
    if (merged) {
      await addReaction(tracked, Reaction.Merged);
    } else {
      await addReaction(tracked, Reaction.Closed);
    }
  }
}

router.post("/github/webhooks", async (req: Request, res: Response) => {
  const signature = req.headers["x-hub-signature-256"] as string | undefined;
  const body = (req as any).rawBody || JSON.stringify(req.body);

  if (!verifyWebhookSignature(body, signature)) {
    res.status(401).json({ error: "Invalid signature" });
    return;
  }

  const event = req.headers["x-github-event"] as string;
  const payload = req.body;

  try {
    switch (event) {
      case "pull_request_review":
        if (payload.action === "submitted") {
          await handlePullRequestReview(payload);
        } else if (payload.action === "dismissed") {
          await handlePullRequestReviewDismissed(payload);
        }
        break;

      case "pull_request_review_comment":
        if (payload.action === "created") {
          await handleComment(payload);
        } else if (payload.action === "deleted") {
          await handleCommentDeleted(payload);
        }
        break;

      case "issue_comment":
        if (payload.action === "created") {
          await handleComment(payload);
        } else if (payload.action === "deleted") {
          await handleCommentDeleted(payload);
        }
        break;

      case "pull_request":
        if (payload.action === "closed") {
          await handlePullRequestClosed(payload);
        }
        break;
    }
  } catch (error) {
    console.error("Error processing webhook:", error);
  }

  res.status(200).json({ ok: true });
});

export { router as webhookRouter };
