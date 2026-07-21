import { App, ExpressReceiver } from "@slack/bolt";
import { config } from "./config";
import { Database } from "./database";
import { GitHubService } from "./github";
import { SlackCommandHandler } from "./slack";
import { WebhookHandler } from "./webhooks";

async function main() {
  // Initialize services
  const db = new Database();
  await db.init();

  const github = new GitHubService();
  const webhookHandler = new WebhookHandler(github, db);
  const slackHandler = new SlackCommandHandler(github, db);

  // Create Express receiver for Slack Bolt + custom routes
  const receiver = new ExpressReceiver({
    signingSecret: config.slack.signingSecret,
  });

  // Register GitHub webhook routes on the Express app
  // We need raw body for signature verification
  receiver.router.use("/github/webhooks", (req, res, next) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      (req as any).rawBody = data;
      req.body = data ? JSON.parse(data) : {};
      next();
    });
  });
  receiver.router.use(webhookHandler.getRouter());

  // Create Slack app
  const app = new App({
    token: config.slack.botToken,
    receiver,
  });

  // Register slash commands
  slackHandler.register(app);

  // Start server
  await app.start(config.port);
  console.log(`⚡ PR Slack Bot is running on port ${config.port}`);
  console.log(`   Slack: listening for /pr commands`);
  console.log(
    `   GitHub webhooks: POST http://localhost:${config.port}/github/webhooks`,
  );
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
