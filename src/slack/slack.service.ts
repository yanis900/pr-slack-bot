import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App, ExpressReceiver } from '@slack/bolt';
import { GitHubService } from '../github/github.service';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class SlackService implements OnModuleInit {
  private app!: App;
  private receiver!: any;

  constructor(
    private configService: ConfigService,
    private githubService: GitHubService,
    private databaseService: DatabaseService
  ) {}

  onModuleInit() {
    this.initSlackApp();
  }

  private initSlackApp(): void {
    const signingSecret = this.configService.get<string>(
      'slack.signingSecret'
    )!;
    const botToken = this.configService.get<string>('slack.botToken')!;

    const receiver = new ExpressReceiver({
      signingSecret,
    });

    this.receiver = receiver;
    this.app = new App({
      token: botToken,
      receiver,
    });

    this.registerSlashCommand();
  }

  private registerSlashCommand(): void {
    this.app.command('/pr', async ({ command, ack, respond, client }) => {
      await ack();

      const url = command.text.trim();

      // Validate URL
      const parsed = this.githubService.parseGitHubPRUrl(url);
      if (!parsed) {
        await respond({
          response_type: 'ephemeral',
          text: 'Please provide a valid GitHub Pull Request URL.',
        });
        return;
      }

      const { owner, repo, prNumber } = parsed;
      const fullRepo = `${owner}/${repo}`;

      // Check for duplicate
      const existing = this.databaseService.findByGitHubPR(fullRepo, prNumber);
      if (existing) {
        await respond({
          response_type: 'ephemeral',
          text: 'This PR is already being tracked.',
        });
        return;
      }

      // Fetch PR details from GitHub
      let prData;
      try {
        const octokit = await this.githubService.getOctokit(owner, repo);
        const { data } = await octokit.rest.pulls.get({
          owner,
          repo,
          pull_number: prNumber,
        });
        prData = data;
      } catch (error) {
        await respond({
          response_type: 'ephemeral',
          text: 'Unable to access this Pull Request. Verify the repository is accessible by the GitHub App.',
        });
        return;
      }

      // Truncate description
      let description = prData.body || '';
      if (description.length > 200) {
        description = description.substring(0, 200) + '...';
      }

      // Post message to channel
      const messageText = [
        '🚀 PR Ready For Review',
        '',
        `*${prData.title}*`,
        '',
        description,
        '',
        `👤 Submitted by <@${command.user_id}>`,
        '',
        `🔗 ${url}`,
      ].join('\n');

      const result = await client.chat.postMessage({
        channel: command.channel_id,
        text: messageText,
      });

      if (!result.ts) {
        await respond({
          response_type: 'ephemeral',
          text: 'Failed to post message to channel.',
        });
        return;
      }

      // Add initial 👀 reaction
      await client.reactions.add({
        channel: command.channel_id,
        timestamp: result.ts,
        name: 'eyes',
      });

      // Save mapping
      this.databaseService.insertTrackedPR({
        github_pr_id: prNumber,
        github_repo: fullRepo,
        slack_channel_id: command.channel_id,
        slack_message_ts: result.ts,
        created_by_slack_user: command.user_id,
      });
    });
  }

  getApp(): App {
    return this.app;
  }

  getReceiver(): any {
    return this.receiver;
  }
}
