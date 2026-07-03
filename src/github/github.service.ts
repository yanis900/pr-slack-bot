import { Injectable, OnModuleInit, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App as OctokitApp, Octokit } from 'octokit';
import fs from 'fs';

export interface ParsedPRUrl {
  owner: string;
  repo: string;
  prNumber: number;
}

@Injectable()
export class GitHubService implements OnModuleInit {
  private githubApp!: OctokitApp;

  constructor(private configService: ConfigService) {}

  onModuleInit() {
    this.initGitHubApp();
  }

  private initGitHubApp(): void {
    const appId = this.configService.get<string>('github.appId')!;
    const privateKeyPath = this.configService.get<string>(
      'github.privateKeyPath'
    )!;
    const webhookSecret = this.configService.get<string>(
      'github.webhookSecret'
    )!;

    const privateKey = fs.readFileSync(privateKeyPath, 'utf-8');
    this.githubApp = new OctokitApp({
      appId: parseInt(appId, 10),
      privateKey,
      webhooks: { secret: webhookSecret },
    });
  }

  async getOctokit(owner: string, repo: string): Promise<Octokit> {
    const { data: installation } =
      await this.githubApp.octokit.rest.apps.getRepoInstallation({
        owner,
        repo,
      });
    return this.githubApp.getInstallationOctokit(installation.id);
  }

  getGitHubApp(): OctokitApp {
    return this.githubApp;
  }

  parseGitHubPRUrl(url: string): ParsedPRUrl | null {
    const match = url.match(
      /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/
    );
    if (!match) return null;

    return {
      owner: match[1],
      repo: match[2],
      prNumber: parseInt(match[3], 10),
    };
  }
}
