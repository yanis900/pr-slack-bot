import initSqlJs, { Database as SqlJsDatabase } from "sql.js";
import fs from "fs";
import path from "path";
import { v4 as uuidv4 } from "uuid";

const DB_PATH = path.join(process.cwd(), "pr-slack-bot.db");

export enum Reaction {
  Eyes = "eyes",
  Approved = "github-approve",
  ChangesRequested = "git-changes-requested",
  Merged = "github-merged",
  Closed = "no_entry_sign",
  Comment = "speech_balloon",
  Rejected = "x",
}

export interface TrackedPR {
  id: string;
  github_pr_id: number;
  github_repo: string;
  slack_channel_id: string;
  slack_channel_name: string;
  slack_message_ts: string;
  created_by_slack_user: string;
  created_at: string;
  status: string;
}

export class Database {
  private db!: SqlJsDatabase;

  async init(): Promise<void> {
    const SQL = await initSqlJs();

    if (fs.existsSync(DB_PATH)) {
      const fileBuffer = fs.readFileSync(DB_PATH);
      this.db = new SQL.Database(fileBuffer);
    } else {
      this.db = new SQL.Database();
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS tracked_prs (
        id TEXT PRIMARY KEY,
        github_pr_id INTEGER NOT NULL,
        github_repo TEXT NOT NULL,
        slack_channel_id TEXT NOT NULL,
        slack_channel_name TEXT NOT NULL DEFAULT '',
        slack_message_ts TEXT NOT NULL,
        created_by_slack_user TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open'
      )
    `);

    // Migration: add slack_channel_name for existing databases
    const columns = this.db.exec(`PRAGMA table_info(tracked_prs)`);
    const hasChannelName = columns[0]?.values.some((col) => col[1] === "slack_channel_name");
    if (!hasChannelName) {
      this.db.run(`ALTER TABLE tracked_prs ADD COLUMN slack_channel_name TEXT NOT NULL DEFAULT ''`);
    }

    // Migration: add status column for existing databases
    const hasStatus = columns[0]?.values.some((col) => col[1] === "status");
    if (!hasStatus) {
      this.db.run(`ALTER TABLE tracked_prs ADD COLUMN status TEXT NOT NULL DEFAULT 'open'`);
    }

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_tracked_prs_github
      ON tracked_prs (github_repo, github_pr_id)
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_tracked_prs_channel
      ON tracked_prs (slack_channel_id)
    `);

    this.save();
  }

  private save(): void {
    const data = this.db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_PATH, buffer);
  }

  insertTrackedPR(params: {
    github_pr_id: number;
    github_repo: string;
    slack_channel_id: string;
    slack_channel_name: string;
    slack_message_ts: string;
    created_by_slack_user: string;
  }): TrackedPR {
    const id = uuidv4();
    const created_at = new Date().toISOString();
    const status = "open";

    this.db.run(
      `INSERT INTO tracked_prs (id, github_pr_id, github_repo, slack_channel_id, slack_channel_name, slack_message_ts, created_by_slack_user, created_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, params.github_pr_id, params.github_repo, params.slack_channel_id, params.slack_channel_name, params.slack_message_ts, params.created_by_slack_user, created_at, status],
    );

    this.save();

    return { id, ...params, created_at, status };
  }

  findByGitHubPR(repo: string, prId: number, channelId?: string): TrackedPR | undefined {
    const query = channelId
      ? `SELECT * FROM tracked_prs WHERE github_repo = ? AND github_pr_id = ? AND slack_channel_id = ? LIMIT 1`
      : `SELECT * FROM tracked_prs WHERE github_repo = ? AND github_pr_id = ? LIMIT 1`;
    const params = channelId ? [repo, prId, channelId] : [repo, prId];

    const stmt = this.db.prepare(query);
    stmt.bind(params);

    if (stmt.step()) {
      const row = stmt.getAsObject() as unknown as TrackedPR;
      stmt.free();
      return row;
    }
    stmt.free();
    return undefined;
  }

  findAllByGitHubPR(repo: string, prId: number): TrackedPR[] {
    const results: TrackedPR[] = [];
    const stmt = this.db.prepare(
      `SELECT * FROM tracked_prs WHERE github_repo = ? AND github_pr_id = ?`,
    );
    stmt.bind([repo, prId]);

    while (stmt.step()) {
      results.push(stmt.getAsObject() as unknown as TrackedPR);
    }
    stmt.free();
    return results;
  }

  findByChannel(channelId: string): TrackedPR[] {
    const results: TrackedPR[] = [];
    const stmt = this.db.prepare(
      `SELECT * FROM tracked_prs WHERE slack_channel_id = ? AND status = 'open' ORDER BY created_at DESC`,
    );
    stmt.bind([channelId]);

    while (stmt.step()) {
      results.push(stmt.getAsObject() as unknown as TrackedPR);
    }
    stmt.free();
    return results;
  }

  updatePRStatus(repo: string, prId: number, status: string): void {
    this.db.run(
      `UPDATE tracked_prs SET status = ? WHERE github_repo = ? AND github_pr_id = ?`,
      [status, repo, prId],
    );
    this.save();
  }

  deleteTrackedPR(id: string): void {
    this.db.run(`DELETE FROM tracked_prs WHERE id = ?`, [id]);
    this.save();
  }

  deleteByMessageTs(channelId: string, messageTs: string): void {
    this.db.run(
      `DELETE FROM tracked_prs WHERE slack_channel_id = ? AND slack_message_ts = ?`,
      [channelId, messageTs],
    );
    this.save();
  }
}
