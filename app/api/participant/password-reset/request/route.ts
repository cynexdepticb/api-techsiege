import { requirePool } from "@/lib/server/db";
import { ok, readJson, route } from "@/lib/server/http";
import { participantPasswordResetEmail, sendMail } from "@/lib/server/mail";
import { generatePasswordResetToken, hashPasswordResetToken } from "@/lib/server/participant-password";
import { passwordResetRequestSchema } from "@/lib/server/participant-project";
import { rateLimit } from "@/lib/server/rateLimit";

export const dynamic = "force-dynamic";

const GENERIC_MESSAGE = "If that Team ID is eligible, a password reset link has been sent to the team leader.";

/**
 * Doubles as first-time setup: no code path ever issues a team a temporary
 * password, so a team's hash is empty until it is set here. Requiring a
 * non-empty hash (as this used to) made the reset a silent no-op for exactly
 * the teams that could not log in. Eligibility is the same as for login:
 * a confirmed, payment-verified Hackathon team, and the link only ever goes to
 * the registered leader's email.
 */
export const POST = route(async (req) => {
  const { teamCode } = passwordResetRequestSchema.parse(await readJson(req));
  await rateLimit({
    windowMs: 15 * 60_000,
    max: 5,
    scope: "participant-password-reset-request",
    identifier: teamCode,
  })(req);
  const pool = requirePool();
  const { rows } = await pool.query(
    `SELECT t.id, t.team_code, t.team_name, m.full_name AS leader_name, m.email AS leader_email
       FROM public.teams t
       JOIN public.members m ON m.team_id = t.id AND m.is_lead = true
      WHERE upper(t.team_code) = $1
        AND t.event_slug = 'hackathon'
        AND t.registration_status = 'CONFIRMED'
        AND t.payment_status = 'VERIFIED'
      LIMIT 1`,
    [teamCode],
  );
  const team = rows[0] as { id: string; team_code: string; team_name: string; leader_name: string; leader_email: string } | undefined;
  if (!team) return ok({ message: GENERIC_MESSAGE });

  const token = generatePasswordResetToken();
  const tokenHash = hashPasswordResetToken(token);
  await pool.query(
    `UPDATE public.teams
        SET participant_password_reset_token_hash = $1,
            participant_password_reset_expires_at = now() + interval '30 minutes',
            participant_password_reset_requested_at = now()
      WHERE id = $2`,
    [tokenHash, team.id],
  );

  const loginUrl = (process.env.PARTICIPANT_LOGIN_URL?.trim() || "https://techsiege.cynexicb.com/participant").replace(/\/$/, "");
  const resetUrl = `${loginUrl}/reset-password?token=${encodeURIComponent(token)}`;
  const result = await sendMail({
    to: team.leader_email,
    ...participantPasswordResetEmail({
      teamName: team.team_name,
      teamCode: team.team_code,
      leaderName: team.leader_name,
      resetUrl,
    }),
  });

  if (result.status === "FAILED") {
    await pool.query(
      `UPDATE public.teams
          SET participant_password_reset_token_hash = '',
              participant_password_reset_expires_at = NULL
        WHERE id = $1 AND participant_password_reset_token_hash = $2`,
      [team.id, tokenHash],
    );
    console.error(`[participant-password-reset] email failed team=${team.team_code}: ${result.error ?? "unknown error"}`);
  }

  return ok({ message: GENERIC_MESSAGE });
});
