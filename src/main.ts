import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { SlackService } from './slack/slack.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const configService = app.get(ConfigService);
  const slackService = app.get(SlackService);
  const port = configService.get<number>('port') || 3000;

  // Register GitHub webhook routes on the Express app
  const slackReceiver = slackService.getReceiver();
  app.use(slackReceiver.router);

  // Start server
  await app.listen(port);
  console.log(`⚡ PR Slack Bot is running on port ${port}`);
  console.log(`   Slack: listening for /pr commands`);
  console.log(`   GitHub webhooks: POST http://localhost:${port}/github/webhooks`);
}

bootstrap().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
