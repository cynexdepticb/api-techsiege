import { ok, route } from "@/lib/server/http";
import { profilePayload } from "@/lib/server/participant-project";
import { requireCurrentParticipantSession } from "@/lib/server/participant-session";

export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const session = await requireCurrentParticipantSession(req);
  return ok(await profilePayload(session.teamId));
});
