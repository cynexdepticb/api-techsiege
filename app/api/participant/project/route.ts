import { requirePool } from "@/lib/server/db";
import { ok, readJson, route } from "@/lib/server/http";
import { participantTeam, profilePayload, projectSchema, UPSERT_PROJECT_SQL, validateProjectForTeam } from "@/lib/server/participant-project";
import { requireCurrentParticipantSession } from "@/lib/server/participant-session";

export const dynamic = "force-dynamic";

export const PUT = route(async (req) => {
  const session = await requireCurrentParticipantSession(req);
  const data = projectSchema.parse(await readJson(req));
  const team = await participantTeam(session.teamId);
  const statement = validateProjectForTeam(data, team.track_id);

  const status = data.submit ? "SUBMITTED" : "DRAFT";
  const pool = requirePool();
  await pool.query(
    UPSERT_PROJECT_SQL,
    [
      session.teamId, data.problemStatementId, statement?.title ?? "", data.projectTitle, data.solutionSummary,
      data.targetUsers, JSON.stringify(data.techStack), data.architecture, data.keyFeatures,
      data.dataAndApis, data.aiUsage, data.repositoryUrl, data.demoUrl, data.deploymentUrl,
      data.innovation, data.scalability, data.limitations, data.testingApproach, data.teamContributions,
      data.priorWorkDeclaration, status,
    ],
  );

  return ok({ ...(await profilePayload(session.teamId)), message: data.submit ? "Project submitted for evaluation." : "Draft saved." });
});
