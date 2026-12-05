import { z } from "zod";
import { HttpError } from "./errors";
import { requirePool } from "./db";
import { findProblemStatement, problemStatementsForTrack } from "../problem-statements";

export const loginSchema = z.object({
  teamCode: z.string().trim().min(4).max(16).transform((value) => value.toUpperCase()),
  password: z.string().trim().min(8).max(128),
});

export const passwordResetRequestSchema = z.object({
  teamCode: z.string().trim().min(4).max(16).transform((value) => value.toUpperCase()),
});

export const passwordResetConfirmSchema = z.object({
  token: z.string().trim().min(40).max(128),
  password: z.string().min(10).max(128),
});

const optionalUrl = z.union([z.literal(""), z.string().trim().url().max(500)]).default("");
export const projectSchema = z.object({
  problemStatementId: z.string().trim().max(80).default(""),
  projectTitle: z.string().trim().max(120).default(""),
  solutionSummary: z.string().trim().max(2000).default(""),
  targetUsers: z.string().trim().max(1000).default(""),
  techStack: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  architecture: z.string().trim().max(3000).default(""),
  keyFeatures: z.string().trim().max(2000).default(""),
  dataAndApis: z.string().trim().max(2000).default(""),
  aiUsage: z.string().trim().max(2000).default(""),
  repositoryUrl: optionalUrl,
  demoUrl: optionalUrl,
  deploymentUrl: optionalUrl,
  innovation: z.string().trim().max(2000).default(""),
  scalability: z.string().trim().max(2000).default(""),
  limitations: z.string().trim().max(2000).default(""),
  testingApproach: z.string().trim().max(2000).default(""),
  teamContributions: z.string().trim().max(2000).default(""),
  priorWorkDeclaration: z.string().trim().max(1000).default(""),
  submit: z.boolean().default(false),
});

export type ProjectInput = z.infer<typeof projectSchema>;

export const UPSERT_PROJECT_SQL = `
  INSERT INTO public.hackathon_project_profiles
    (team_id, problem_statement_id, problem_statement_title, project_title, solution_summary, target_users,
     tech_stack, architecture, key_features, data_and_apis, ai_usage, repository_url,
     demo_url, deployment_url, innovation, scalability, limitations,
     testing_approach, team_contributions, prior_work_declaration, submission_status, submitted_at, updated_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::varchar,
    CASE WHEN $21::varchar = 'SUBMITTED' THEN now() ELSE NULL END, now())
  ON CONFLICT (team_id) DO UPDATE SET
    problem_statement_id = EXCLUDED.problem_statement_id,
    problem_statement_title = EXCLUDED.problem_statement_title,
    project_title = EXCLUDED.project_title,
    solution_summary = EXCLUDED.solution_summary,
    target_users = EXCLUDED.target_users,
    tech_stack = EXCLUDED.tech_stack,
    architecture = EXCLUDED.architecture,
    key_features = EXCLUDED.key_features,
    data_and_apis = EXCLUDED.data_and_apis,
    ai_usage = EXCLUDED.ai_usage,
    repository_url = EXCLUDED.repository_url,
    demo_url = EXCLUDED.demo_url,
    deployment_url = EXCLUDED.deployment_url,
    innovation = EXCLUDED.innovation,
    scalability = EXCLUDED.scalability,
    limitations = EXCLUDED.limitations,
    testing_approach = EXCLUDED.testing_approach,
    team_contributions = EXCLUDED.team_contributions,
    prior_work_declaration = EXCLUDED.prior_work_declaration,
    submission_status = EXCLUDED.submission_status,
    submitted_at = CASE WHEN EXCLUDED.submission_status = 'SUBMITTED' THEN now() ELSE hackathon_project_profiles.submitted_at END,
    updated_at = now()`;

export async function participantTeam(teamId: string) {
  const pool = requirePool();
  const { rows } = await pool.query(
    `SELECT id, team_code, team_name, institution, track_id, registration_status, payment_status
       FROM public.teams
      WHERE id = $1 AND event_slug = 'hackathon' AND registration_status <> 'CANCELLED'`,
    [teamId],
  );
  if (!rows[0]) throw new HttpError(401, "This Hackathon team is no longer available.");
  return rows[0] as {
    id: string; team_code: string; team_name: string; institution: string; track_id: string;
    registration_status: string; payment_status: string;
  };
}

export function validateProjectForTeam(data: ProjectInput, trackId: string) {
  const statement = findProblemStatement(data.problemStatementId);
  if (data.problemStatementId && statement?.trackId !== trackId) {
    throw new HttpError(400, "Choose a problem statement from your registered track.");
  }
  if (data.submit) {
    const missing = [
      ["problem statement", data.problemStatementId],
      ["project title", data.projectTitle],
      ["solution summary", data.solutionSummary],
      ["target users", data.targetUsers],
      ["architecture and data flow", data.architecture],
      ["key features", data.keyFeatures],
      ["innovation", data.innovation],
      ["originality and prior work", data.priorWorkDeclaration],
    ].filter(([, value]) => !value).map(([label]) => label);
    if (missing.length || data.techStack.length === 0) {
      if (data.techStack.length === 0) missing.push("technology stack");
      throw new HttpError(400, `Complete these required fields before submitting: ${missing.join(", ")}.`);
    }
  }
  return statement;
}

export async function profilePayload(teamId: string) {
  const team = await participantTeam(teamId);
  const pool = requirePool();
  const { rows } = await pool.query(
    `SELECT problem_statement_id, problem_statement_title, project_title, solution_summary, target_users, tech_stack,
            architecture, key_features, data_and_apis, ai_usage, repository_url, demo_url,
            deployment_url, innovation, scalability, limitations, testing_approach, team_contributions, prior_work_declaration,
            submission_status, updated_at, submitted_at
       FROM public.hackathon_project_profiles WHERE team_id = $1`,
    [teamId],
  );
  const project = rows[0] as Record<string, unknown> | undefined;
  return {
    team: {
      id: team.id,
      code: team.team_code,
      name: team.team_name,
      institution: team.institution,
      trackId: team.track_id,
      registrationStatus: team.registration_status,
      paymentStatus: team.payment_status,
    },
    problemStatements: problemStatementsForTrack(team.track_id),
    project: project ? {
      problemStatementId: project.problem_statement_id,
      problemStatementTitle: project.problem_statement_title,
      projectTitle: project.project_title,
      solutionSummary: project.solution_summary,
      targetUsers: project.target_users,
      techStack: project.tech_stack,
      architecture: project.architecture,
      keyFeatures: project.key_features,
      dataAndApis: project.data_and_apis,
      aiUsage: project.ai_usage,
      repositoryUrl: project.repository_url,
      demoUrl: project.demo_url,
      deploymentUrl: project.deployment_url,
      innovation: project.innovation,
      scalability: project.scalability,
      limitations: project.limitations,
      testingApproach: project.testing_approach,
      teamContributions: project.team_contributions,
      priorWorkDeclaration: project.prior_work_declaration,
      submissionStatus: project.submission_status,
      updatedAt: project.updated_at,
      submittedAt: project.submitted_at,
    } : null,
  };
}
