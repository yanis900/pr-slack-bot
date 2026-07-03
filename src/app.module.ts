import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { configuration } from './config/configuration';
import { DatabaseModule } from './database/database.module';
import { GitHubModule } from './github/github.module';
import { SlackModule } from './slack/slack.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      load: [configuration],
      isGlobal: true,
    }),
    DatabaseModule,
    GitHubModule,
    SlackModule,
    WebhooksModule,
  ],
})
export class AppModule {}
