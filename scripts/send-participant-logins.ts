/**
 * Issues and emails one temporary participant-workspace password per verified
 * Hackathon team. Safe to re-run: teams with a SENT access email are skipped.
 *
 * Scheduled for 4 December 2026, 9:00 AM Asia/Kolkata.
 * Manual dry run: npm run participant:send-logins -- --dry-run
 */
import { loadEnvConfig } from "@next/env";
import { Pool } from "pg";
import { participantLoginEmail, sendMail } from "../lib/server/mail";
import { generateParticipantPassword, hashParticipantPassword } from "../lib/server/participant-password";

loadEnvConfig(process.cwd());

const dryRun = process.argv.includes("--dry-run");
const LOGIN_URL = process.env.PARTICIPANT_LOGIN_URL?.trim() || "https://techsiege.in/participant";
const ADVISORY_LOCK = 202612040900;

type Team = {
  id: string;
  team_code: string;
  team_name: string;
  leader_name: string;
  leader_email: string;
};

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  if (!dryRun && (!process.env.SMTP_USER?.trim() || !process.env.SMTP_PASSWORD?.trim())) {
    throw new Error("SMTP is not configured; refusing to issue passwords that cannot be delivered.");
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  let lockHeld = false;
  try {
    const lock = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [ADVISORY_LOCK]);
    lockHeld = Boolean(lock.rows[0]?.locked);
    if (!lockHeld) throw new Error("Another participant-login dispatch is already running.");

    const { rows } = await client.query<Team>(
      `SELECT t.id::text, t.team_code, t.team_name,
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

    if (dryRun) {
      console.log(`Dry run: ${rows.length} verified Hackathon team(s) would receive login credentials.`);
      return;
    }

    let sent = 0;
    let failed = 0;
    for (const team of rows) {
      const temporaryPassword = generateParticipantPassword();
      const passwordHash = hashParticipantPassword(temporaryPassword);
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
