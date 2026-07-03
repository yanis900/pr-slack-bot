import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebClient } from '@slack/web-api';
import crypto from 'crypto';
import { DatabaseService, TrackedPR } from '../database/database.service';

@Injectable()
export class WebhookService {
  private slackClient: WebClient;

  constructor(
    private configService: ConfigService,
    private databaseService: DatabaseService
  ) {
    const botToken = this.configService.get<string>('slack.botToken');
    this.slackClient = new WebClient(botToken);
  }

  verifyWebhookSignature(payload: string, signature: string | undefined): boolean {
    if (!signature) return false;
    const webhookSecret = this.configService.get<string>('github.webhookSecret')!;
    const expected =
      'sha256=' +
      crypto
        .createHmac('sha256', webhookSecret)
        .update(payload)
        .digest('hex');
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expected)
    );
  }

  private async addReaction(tracked: TrackedPR, name: string): Promise<void> {
    try {
      await this.slackClient.reactions.add({
        channel: tracked.slack_channel_id,
        timestamp: tracked.slack_message_ts,
        name,
      });
    } catch (error: any) {
      if (error?.data?.error !== 'already_reacted') {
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
      if (error?.data?.error !== 'no_reaction') {
        console.error(`Failed to remove reaction ${name}:`, error);
      }
    }
  }

  private extractRepo(payload: any): string {
    const repo = payload.repository;
    return `${repo.owner.login}/${repo.name}`;
  }

  async handlePullRequestReview(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);
    const prNumber = payload.pull_request.number;
    const review = payload.review;

    const trackedPRs = this.databaseService.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    for (const tracked of trackedPRs) {
      if (review.state === 'approved') {
        await this.removeReaction(tracked, 'x');
        await this.addReaction(tracked, 'white_check_mark');
      } else if (review.state === 'changes_requested') {
        await this.removeReaction(tracked, 'white_check_mark');
        await this.addReaction(tracked, 'x');
      }
    }
  }

  async handleComment(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);

    let prNumber: number;
    if (payload.pull_request) {
      prNumber = payload.pull_request.number;
    } else if (payload.issue?.pull_request) {
      prNumber = payload.issue.number;
    } else {
      return;
    }

    const trackedPRs = this.databaseService.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    for (const tracked of trackedPRs) {
      await this.addReaction(tracked, 'speech_balloon');
    }
  }

  async handlePullRequestClosed(payload: any): Promise<void> {
    const repo = this.extractRepo(payload);
    const prNumber = payload.pull_request.number;
    const merged = payload.pull_request.merged;

    const trackedPRs = this.databaseService.findAllByGitHubPR(repo, prNumber);
    if (trackedPRs.length === 0) return;

    for (const tracked of trackedPRs) {
      if (merged) {
        await this.addReaction(tracked, 'twisted_rightwards_arrows');
      } else {
        await this.addReaction(tracked, 'no_entry_sign');
      }
    }
  }
}
