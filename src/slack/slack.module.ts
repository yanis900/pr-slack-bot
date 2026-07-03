import { Module } from '@nestjs/common';
import { SlackService } from './slack.service';
import { GitHubModule } from '../github/github.module';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [GitHubModule, DatabaseModule],
  providers: [SlackService],
  exports: [SlackService],
})
export class SlackModule {}
