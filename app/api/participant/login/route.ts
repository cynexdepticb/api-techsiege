import { requirePool } from "@/lib/server/db";
import { fail, ok, readJson, route } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/rateLimit";
import { loginSchema } from "@/lib/server/participant-project";
import { verifyParticipantPasswordOrDummy } from "@/lib/server/participant-password";
import { createParticipantSession, PARTICIPANT_COOKIE } from "@/lib/server/participant-session";

export const dynamic = "force-dynamic";

export const POST = route(async (req) => {
  const credentials = loginSchema.parse(await readJson(req));
  await rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    scope: "participant-login",
    identifier: credentials.teamCode,
  })(req);
  const pool = requirePool();
  const { rows } = await pool.query(
    `SELECT t.id, t.team_code, t.team_name, t.participant_password_hash, t.participant_session_version
       FROM public.teams t
      WHERE upper(t.team_code) = $1
        AND t.event_slug = 'hackathon'
        AND t.registration_status = 'CONFIRMED'
        AND t.payment_status = 'VERIFIED'
      LIMIT 1`,
    [credentials.teamCode],
  );
  const team = rows[0] as { id: string; team_code: string; team_name: string; participant_password_hash: string; participant_session_version: number } | undefined;
  const valid = verifyParticipantPasswordOrDummy(credentials.password, team?.participant_password_hash);
  if (!team || !valid) return fail(401, "Team code or temporary password is incorrect.");

  const session = createParticipantSession(team.id, team.team_code, team.participant_session_version);
  const response = ok({ team: { code: team.team_code, name: team.team_name } });
  response.cookies.set(PARTICIPANT_COOKIE, session.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: session.maxAge,
  });
  return response;
});
