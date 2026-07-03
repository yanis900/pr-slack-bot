# PR Slack Bot - NestJS Version

A Slack bot that tracks GitHub PR review status via reactions. This application has been migrated to use **NestJS** framework for better scalability and maintainability.

## Key Features Implemented

1. **/pr \<url\> slash command** - Validates URL, checks for duplicates, fetches PR details from GitHub, posts formatted message, adds eyes reaction, saves mapping.
2. **GitHub webhook handler** (POST /github/webhooks) with signature verification:
   - pull_request_review.submitted (approved → white_check_mark, changes_requested → x)
   - pull_request_review_comment.created / issue_comment.created → speech_balloon
   - pull_request.closed → twisted_rightwards_arrows (merged) or no_entry_sign (closed)
3. **Reaction state management** - Removes conflicting reactions (e.g., removes x before adding white_check_mark on re-approval).
4. **Edge cases** - Duplicate PR detection, invalid URL handling, PR not found, graceful webhook failures.

## Architecture

The application follows NestJS modular architecture:

- **Config Module** - Environment configuration management using @nestjs/config
- **Database Module** - sql.js database service for tracking PR mappings
- **GitHub Module** - Octokit service for GitHub API interactions
- **Slack Module** - Slack Bolt service for handling slash commands
- **Webhooks Module** - Controller and service for GitHub webhook events

## To Run

1. Copy `.env.example` to `.env` and fill in credentials:
   ```bash
   cp .env.example .env
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Build and start:
   ```bash
   npm run build && npm start
   ```
   
   Or for development with auto-reload:
   ```bash
   npm run dev
   ```

4. Configure your GitHub App webhook URL to `https://<your-host>/github/webhooks`

## Migration from Express

This codebase has been successfully migrated from a plain Express + Slack Bolt setup to a full NestJS application. Key improvements:

- **Dependency Injection**: All services use NestJS dependency injection for better testability
- **Module Organization**: Code is organized into feature modules (slack, github, database, webhooks)
- **Separation of Concerns**: Each module has clear responsibilities (services, controllers, modules)
- **Configuration Management**: Uses @nestjs/config for environment variable handling
- **Type Safety**: Enhanced TypeScript strict mode configuration
