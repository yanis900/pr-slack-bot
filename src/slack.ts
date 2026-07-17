import { App } from "@slack/bolt";
import { config } from "./config";
import { parseGitHubPRUrl } from "./github";
import { getOctokit } from "./github";
import { insertTrackedPR, findByGitHubPR, findByChannel, deleteTrackedPR, deleteByMessageTs, updatePRStatus, Reaction } from "./database";

export function registerSlashCommand(app: App): void {
  registerPRCommand(app);
  registerPRsCommand(app);
  registerMessageDeletedHandler(app);
}

function registerPRCommand(app: App): void {
  app.command("/pr", async ({ command, ack, respond, client }) => {
    await ack();

    const url = command.text.trim();

    // Validate URL
    const parsed = parseGitHubPRUrl(url);
    if (!parsed) {
      await respond({
        response_type: "ephemeral",
        text: "Please provide a valid GitHub Pull Request URL.",
      });
      return;
    }

    const { owner, repo, prNumber } = parsed;
    const fullRepo = `${owner}/${repo}`;

    // Check for duplicate in this channel
    const existing = findByGitHubPR(fullRepo, prNumber, command.channel_id);
    if (existing) {
      await respond({
        response_type: "ephemeral",
        text: "This PR is already being tracked.",
      });
      return;
    }

    // Fetch PR details from GitHub
    let prData;
    try {
      const octokit = await getOctokit(owner, repo);
      const { data } = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: prNumber,
      });
      prData = data;
    } catch (error) {
      await respond({
        response_type: "ephemeral",
        text: "Unable to access this Pull Request. Verify the repository is accessible by the GitHub App.",
      });
      return;
    }

    // Truncate description
    let description = prData.body || "";
    const prTitle = `*<${url}|${prData.title}>*`;
    if (description) {
      const maxDescLength = 200 - prTitle.length - 2; // 2 for \n\n
      if (maxDescLength > 0) {
        description = description.length > maxDescLength
          ? description.substring(0, maxDescLength - 3) + "..."
          : description;
      } else {
        description = "";
      }
    }

    // Post message to channel using Block Kit
    const bodyText = `${prTitle}${description ? `\n\n${description}` : ""}`;
    const blocks = [
      {
        type: "card",
        title: {
          type: "mrkdwn",
          text: "🚀 PR Ready For Review",
          verbatim: false,
        },
        subtitle: {
          type: "mrkdwn",
          text: `${fullRepo} · #${prNumber}`,
          verbatim: false,
        },
        body: {
          type: "mrkdwn",
          text: bodyText,
          verbatim: false,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `Submitted by <@${command.user_id}> · <${url}|View on GitHub>`,
          },
        ],
      },
    ];

    const result = await client.chat.postMessage({
      channel: command.channel_id,
      text: `🚀 PR Ready For Review: ${prData.title}`,
      blocks,
    });

    if (!result.ts) {
      await respond({
        response_type: "ephemeral",
        text: "Failed to post message to channel.",
      });
      return;
    }

    // Add initial 👀 reaction
    await client.reactions.add({
      channel: command.channel_id,
      timestamp: result.ts,
      name: Reaction.Eyes,
    });

    // Save mapping
    insertTrackedPR({
      github_pr_id: prNumber,
      github_repo: fullRepo,
      slack_channel_id: command.channel_id,
      slack_channel_name: command.channel_name,
      slack_message_ts: result.ts,
      created_by_slack_user: command.user_id,
    });

    // Sync current GitHub state (reactions + status) for PRs that were
    // already reviewed, commented on, or merged before being tracked.
    const addReactionSafe = async (name: string) => {
      try {
        await client.reactions.add({ channel: command.channel_id, timestamp: result.ts!, name });
      } catch (error: any) {
        if (error?.data?.error !== "already_reacted") {
          console.error(`Failed to add reaction ${name}:`, error?.data?.error ?? error);
        }
      }
    };

    try {
      const octokit = await getOctokit(owner, repo);

      // Check for comments (review comments + issue comments)
      const { data: reviewComments } = await octokit.rest.pulls.listReviewComments({
        owner,
        repo,
        pull_number: prNumber,
      });
      const { data: issueComments } = await octokit.rest.issues.listComments({
        owner,
        repo,
        issue_number: prNumber,
      });

      if (reviewComments.length > 0 || issueComments.length > 0) {
        await addReactionSafe(Reaction.Comment);
      }

      // Check reviews for approvals / changes requested
      const { data: reviews } = await octokit.rest.pulls.listReviews({
        owner,
        repo,
        pull_number: prNumber,
      });

      // Use the latest review state per reviewer
      const latestByUser = new Map<string, string>();
      for (const review of reviews) {
        const user = review.user?.login ?? "";
        if (review.state === "APPROVED" || review.state === "CHANGES_REQUESTED") {
          latestByUser.set(user, review.state);
        }
      }

      const reviewStates = new Set(latestByUser.values());
      if (reviewStates.has("CHANGES_REQUESTED")) {
        await addReactionSafe(Reaction.ChangesRequested);
      }
      if (reviewStates.has("APPROVED")) {
        await addReactionSafe(Reaction.Approved);
      }

      // Check if PR is merged or closed
      if (prData.merged) {
        await addReactionSafe(Reaction.Merged);
        updatePRStatus(fullRepo, prNumber, "merged");
      } else if (prData.state === "closed") {
        await addReactionSafe(Reaction.Closed);
        updatePRStatus(fullRepo, prNumber, "closed");
      }
    } catch (error) {
      console.error("Failed to sync existing PR state:", error);
    }
  });
}

function registerPRsCommand(app: App): void {
  app.command("/prs", async ({ command, ack, respond }) => {
    await ack();

    const trackedPRs = findByChannel(command.channel_id);

    if (trackedPRs.length === 0) {
      await respond({
        response_type: "ephemeral",
        text: "No active PRs are being tracked in this channel.",
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: "📋 No active PRs are being tracked in this channel.",
            },
          },
        ],
      });
      return;
    }

    const prBlocks = trackedPRs.flatMap((pr) => {
      const prUrl = `https://github.com/${pr.github_repo}/pull/${pr.github_pr_id}`;
      const slackMsgUrl = `https://slack.com/archives/${pr.slack_channel_id}/p${pr.slack_message_ts.replace(".", "")}`;

      return [
        {
          type: "card",
          title: {
            type: "mrkdwn",
            text: `*<${prUrl}|${pr.github_repo}#${pr.github_pr_id}>* · \`1/2\``,
          },
          subtitle: {
            type: "mrkdwn",
            text: `1/2 · 👤 <@${pr.created_by_slack_user}> · <${slackMsgUrl}|View message>`,
          },
        },
      ];
    });

    const blocks = [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `📋 Active PRs in #${command.channel_name}`,
          emoji: true,
        },
      },
      ...prBlocks,
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${trackedPRs.length} PR${trackedPRs.length === 1 ? "" : "s"} being tracked`,
          },
        ],
      },
    ];

    await respond({
      response_type: "ephemeral",
      text: `Active PRs in #${command.channel_name}`,
      blocks,
    });
  });
}

function registerMessageDeletedHandler(app: App): void {
  app.event("message", async ({ event }) => {
    const msg = event as any;
    if (msg.subtype === "message_deleted") {
      const channelId = msg.channel;
      const messageTs = msg.previous_message?.ts;
      console.log(`Message deleted in ${channelId}: ${messageTs}`);
      if (channelId && messageTs) {
        deleteByMessageTs(channelId, messageTs);
      }
    }
  });
}
