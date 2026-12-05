import { loadEnvConfig } from "@next/env";
import { Pool } from "pg";
import { findProblemStatement } from "../lib/problem-statements";
import { evaluateThirdRound, THIRD_ROUND_MAX_SCORE, type EvaluationProfile } from "../lib/server/second-round-evaluation";

loadEnvConfig(process.cwd());

const hasProfileInformation = (profile: EvaluationProfile) => [
  profile.problem_statement_title, profile.project_title, profile.solution_summary, profile.target_users,
  profile.architecture, profile.key_features, profile.data_and_apis, profile.ai_usage, profile.innovation,
  profile.scalability, profile.limitations, profile.testing_approach, profile.team_contributions,
  profile.prior_work_declaration,
].some((value) => typeof value === "string" && value.trim().length > 0) || Boolean(profile.tech_stack && JSON.stringify(profile.tech_stack) !== "[]");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const overwrite = process.argv.includes("--overwrite");
  let evaluated = 0;
  let skipped = 0;
  let existing = 0;
  try {
    const { rows } = await pool.query(`
      SELECT t.id, t.team_code, t.team_name, p.*
      FROM public.teams t
      JOIN public.hackathon_project_profiles p ON p.team_id = t.id
      WHERE t.event_slug = 'hackathon' AND t.registration_status <> 'CANCELLED'
      ORDER BY t.team_code`);
    for (const row of rows as Array<{ id: string; team_code: string; team_name: string } & EvaluationProfile>) {
      if (!hasProfileInformation(row)) { skipped += 1; continue; }
      const statement = findProblemStatement(row.problem_statement_id);
      if (!statement) { skipped += 1; console.warn(`Skipped ${row.team_code}: no recognized problem statement.`); continue; }
      const found = await pool.query(`SELECT 1 FROM hackathon_round_scores WHERE team_id=$1 AND round='THIRD_ROUND'`, [row.id]);
      if (found.rowCount && !overwrite) { existing += 1; continue; }
      const result = evaluateThirdRound(statement, row);
      await pool.query(`
        INSERT INTO hackathon_round_scores (team_id, round, score, max_score, criteria, rationale, evaluator, updated_at)
        VALUES ($1, 'THIRD_ROUND', $2, $3, $4::jsonb, $5, 'AI_EVALUATOR_RUBRIC_V1', now())
        ON CONFLICT (team_id, round) DO UPDATE SET score=EXCLUDED.score, max_score=EXCLUDED.max_score,
          criteria=EXCLUDED.criteria, rationale=EXCLUDED.rationale, evaluator=EXCLUDED.evaluator, updated_at=now()`,
        [row.id, result.score, THIRD_ROUND_MAX_SCORE, JSON.stringify(result.criteria), result.rationale],
      );
      evaluated += 1;
      console.log(`${row.team_code} ${row.team_name}: ${result.score}/${THIRD_ROUND_MAX_SCORE}`);
    }
    console.log(JSON.stringify({ evaluated, skipped, existing, overwrite }));
  } finally {
    await pool.end();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
