import {
  Controller,
  Post,
  Request,
  Response,
  BadRequestException,
  RawBodyRequest,
} from '@nestjs/common';
import { WebhookService } from './webhook.service';

@Controller('github/webhooks')
export class WebhooksController {
  constructor(private webhookService: WebhookService) {}

  @Post()
  async handleWebhook(
    @Request() req: any,
    @Response() res: any
  ): Promise<void> {
    const signature = req.headers['x-hub-signature-256'] as
      | string
      | undefined;
    const body = req.rawBody || JSON.stringify(req.body);

    if (!this.webhookService.verifyWebhookSignature(body, signature)) {
      throw new BadRequestException('Invalid signature');
    }

    const event = req.headers['x-github-event'] as string;
    const payload = req.body;

    try {
      switch (event) {
        case 'pull_request_review':
          if (payload.action === 'submitted') {
            await this.webhookService.handlePullRequestReview(payload);
          }
          break;

        case 'pull_request_review_comment':
          if (payload.action === 'created') {
            await this.webhookService.handleComment(payload);
          }
          break;

        case 'issue_comment':
          if (payload.action === 'created') {
            await this.webhookService.handleComment(payload);
          }
          break;

        case 'pull_request':
          if (payload.action === 'closed') {
            await this.webhookService.handlePullRequestClosed(payload);
          }
          break;
      }
    } catch (error) {
      console.error('Error processing webhook:', error);
    }

    res.status(200).json({ ok: true });
  }
}
