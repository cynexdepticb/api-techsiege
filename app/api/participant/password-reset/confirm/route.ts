import { requirePool } from "@/lib/server/db";
import { fail, ok, readJson, route } from "@/lib/server/http";
import { hashParticipantPassword, hashPasswordResetToken } from "@/lib/server/participant-password";
import { passwordResetConfirmSchema } from "@/lib/server/participant-project";
import { rateLimit } from "@/lib/server/rateLimit";

export const dynamic = "force-dynamic";

export const POST = route(async (req) => {
  const data = passwordResetConfirmSchema.parse(await readJson(req));
  const tokenHash = hashPasswordResetToken(data.token);
  await rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    scope: "participant-password-reset-confirm",
    identifier: tokenHash,
  })(req);
  const passwordHash = hashParticipantPassword(data.password);
  const { rows } = await requirePool().query(
    `UPDATE public.teams
        SET participant_password_hash = $1,
            participant_password_changed_at = now(),
            participant_password_reset_token_hash = '',
            participant_password_reset_expires_at = NULL,
            participant_session_version = participant_session_version + 1
      WHERE participant_password_reset_token_hash = $2
        AND participant_password_reset_expires_at > now()
        AND event_slug = 'hackathon'
        AND registration_status = 'CONFIRMED'
        AND payment_status = 'VERIFIED'
      RETURNING id`,
    [passwordHash, tokenHash],
  );
  if (!rows[0]) return fail(400, "This reset link is invalid or has expired. Request a new link.");
  return ok({ message: "Password updated. You can now log in with the new password." });
});
