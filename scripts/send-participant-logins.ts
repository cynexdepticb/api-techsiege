/**
 * Issues and emails one temporary participant-workspace password per verified
 * Hackathon team. Safe to re-run: teams with a SENT access email are skipped.
 *
 * Scheduled for 4 December 2026, 9:00 AM Asia/Kolkata.
 * Manual dry run: npm run participant:send-logins -- --dry-run
 */
import { loadEnvConfig } from "@next/env";
import { readFile, stat } from "node:fs/promises";
import { Pool } from "pg";
import { participantLoginEmail, sendMail } from "../lib/server/mail";
import {
  generateParticipantPassword,
  hashParticipantPassword,
  verifyParticipantPassword,
} from "../lib/server/participant-password";

loadEnvConfig(process.cwd());

const dryRun = process.argv.includes("--dry-run");
const credentialsArg = process.argv.find((arg) => arg.startsWith("--credentials-file="));
const credentialsFile = credentialsArg?.slice("--credentials-file=".length).trim() || "";
const LOGIN_URL = process.env.PARTICIPANT_LOGIN_URL?.trim() || "https://techsiege.cynexicb.com/participant";
const ADVISORY_LOCK = 202612040900;

type Team = {
  id: string;
  team_code: string;
  team_name: string;
  leader_name: string;
  leader_email: string;
  participant_password_hash: string;
};

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      fields.push(field);
      field = "";
    } else {
      field += character;
    }
  }
  fields.push(field);
  return fields;
}

async function loadCredentials(file: string): Promise<Map<string, string>> {
  if (!file) return new Map();
  const details = await stat(file);
  if ((details.mode & 0o077) !== 0) throw new Error("Credentials file must not be accessible by group or other users.");
  const lines = (await readFile(file, "utf8")).trim().split(/\r?\n/);
  const headers = parseCsvLine(lines.shift() ?? "");
  const teamCodeIndex = headers.indexOf("Team ID");
  const passwordIndex = headers.indexOf("Temporary password");
  if (teamCodeIndex < 0 || passwordIndex < 0) throw new Error("Credentials file has an invalid header.");
  const credentials = new Map<string, string>();
  for (const line of lines) {
    const fields = parseCsvLine(line);
    const teamCode = fields[teamCodeIndex]?.trim().toUpperCase();
    const password = fields[passwordIndex] ?? "";
    if (!teamCode || !password) throw new Error("Credentials file contains an incomplete row.");
    if (credentials.has(teamCode)) throw new Error(`Credentials file contains duplicate Team ID ${teamCode}.`);
    credentials.set(teamCode, password);
  }
  return credentials;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  if (!dryRun && (!process.env.SMTP_USER?.trim() || !process.env.SMTP_PASSWORD?.trim())) {
    throw new Error("SMTP is not configured; refusing to issue passwords that cannot be delivered.");
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  let lockHeld = false;
  try {
    const savedCredentials = await loadCredentials(credentialsFile);
    const lock = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [ADVISORY_LOCK]);
    lockHeld = Boolean(lock.rows[0]?.locked);
    if (!lockHeld) throw new Error("Another participant-login dispatch is already running.");

    const { rows } = await client.query<Team>(
      `SELECT t.id::text, t.team_code, t.team_name, t.participant_password_hash,
              m.full_name AS leader_name, lower(m.email) AS leader_email
         FROM public.teams t
         JOIN public.members m ON m.team_id = t.id AND m.is_lead = true
        WHERE t.event_slug = 'hackathon'
          AND t.registration_status = 'CONFIRMED'
          AND t.payment_status = 'VERIFIED'
          AND t.participant_login_email_status <> 'SENT'
          AND t.team_code IS NOT NULL
        ORDER BY t.submitted_at, t.id`,
    );

    for (const team of rows) {
      const savedPassword = savedCredentials.get(team.team_code);
      if (savedCredentials.size > 0 && !savedPassword) {
        throw new Error(`Credentials file has no password for ${team.team_code}.`);
      }
      if (team.participant_password_hash) {
        if (!savedPassword) {
          throw new Error(
            `${team.team_code} already has an issued password. Pass --credentials-file=<path> to send it without rotating credentials.`,
          );
        }
        if (!verifyParticipantPassword(savedPassword, team.participant_password_hash)) {
          throw new Error(`Saved password does not match the active credential for ${team.team_code}.`);
        }
      }
    }

    if (dryRun) {
      console.log(
        `Dry run: ${rows.length} verified Hackathon team(s) would receive login credentials` +
          (savedCredentials.size ? " using the secured credential file." : "."),
      );
      return;
    }

    let sent = 0;
    let failed = 0;
    for (const team of rows) {
      const temporaryPassword = savedCredentials.get(team.team_code) ?? generateParticipantPassword();
      const passwordHash = team.participant_password_hash || hashParticipantPassword(temporaryPassword);
      await client.query(
        `UPDATE public.teams
            SET participant_password_hash = $1,
                participant_password_issued_at = now(),
                participant_login_email_status = 'QUEUED',
                participant_login_email_error = '',
                updated_at = now()
          WHERE id = $2::uuid`,
        [passwordHash, team.id],
      );

      const message = participantLoginEmail({
        teamName: team.team_name,
        teamCode: team.team_code,
        leaderName: team.leader_name,
        temporaryPassword,
        loginUrl: LOGIN_URL,
      });
      const result = await sendMail({
        to: team.leader_email,
        subject: message.subject,
        html: message.html,
        text: message.text,
      });

      if (result.status === "SENT") {
        sent += 1;
        await client.query(
          `UPDATE public.teams
              SET participant_login_email_status = 'SENT',
                  participant_login_email_sent_at = now(),
                  participant_login_email_error = '',
                  updated_at = now()
            WHERE id = $1::uuid`,
          [team.id],
        );
      } else {
        failed += 1;
        await client.query(
          `UPDATE public.teams
              SET participant_login_email_status = 'FAILED',
                  participant_login_email_error = $1,
                  updated_at = now()
            WHERE id = $2::uuid`,
          [result.error || "SMTP send failed", team.id],
        );
        console.error(`[participant-login] delivery failed for ${team.team_code}: ${result.error || "SMTP send failed"}`);
      }
    }

    console.log(`Participant login dispatch complete: ${sent} sent, ${failed} failed, ${rows.length} attempted.`);
    if (failed > 0) process.exitCode = 2;
  } finally {
    if (lockHeld) await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK]).catch(() => {});
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
