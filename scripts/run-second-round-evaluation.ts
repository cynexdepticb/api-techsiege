import { loadEnvConfig } from "@next/env";
import { Pool } from "pg";
import { findProblemStatement } from "../lib/problem-statements";
import { evaluateSecondRound, SECOND_ROUND_MAX_SCORE, type EvaluationProfile } from "../lib/server/second-round-evaluation";

loadEnvConfig(process.cwd());

const hasSolutionInformation = (profile: EvaluationProfile) => [
  profile.problem_statement_title, profile.project_title, profile.solution_summary, profile.target_users,
  profile.key_features, profile.innovation,
].some((value) => typeof value === "string" && value.trim().length > 0);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const overwrite = process.argv.includes("--overwrite");
  let evaluated = 0;
  let skipped = 0;
  let existing = 0;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS hackathon_round_scores (
        team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        round VARCHAR(32) NOT NULL,
        score NUMERIC(5,2) NOT NULL,
        max_score INTEGER NOT NULL,
        criteria JSONB NOT NULL DEFAULT '{}'::jsonb,
        rationale TEXT NOT NULL DEFAULT '',
        evaluator VARCHAR(80) NOT NULL DEFAULT 'AI_EVALUATOR_RUBRIC_V1',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (team_id, round),
        CONSTRAINT hackathon_round_scores_round_check CHECK (round IN ('SECOND_ROUND', 'THIRD_ROUND')),
        CONSTRAINT hackathon_round_scores_score_check CHECK (score >= 0 AND score <= max_score),
        CONSTRAINT hackathon_round_scores_max_check CHECK (max_score > 0)
      );
      ALTER TABLE hackathon_round_scores DROP CONSTRAINT IF EXISTS hackathon_round_scores_round_check;
      ALTER TABLE hackathon_round_scores ADD CONSTRAINT hackathon_round_scores_round_check CHECK (round IN ('FIRST_ROUND', 'SECOND_ROUND', 'THIRD_ROUND'))`);
    const { rows } = await pool.query(`
      SELECT t.id, t.team_code, t.team_name, p.*
      FROM public.teams t
      JOIN public.hackathon_project_profiles p ON p.team_id = t.id
      WHERE t.event_slug = 'hackathon' AND t.registration_status <> 'CANCELLED'
      ORDER BY t.team_code`);
    for (const row of rows as Array<{ id: string; team_code: string; team_name: string } & EvaluationProfile>) {
      if (!hasSolutionInformation(row)) { skipped += 1; continue; }
      const statement = findProblemStatement(row.problem_statement_id);
      if (!statement) { skipped += 1; console.warn(`Skipped ${row.team_code}: no recognized problem statement.`); continue; }
      const found = await pool.query(`SELECT 1 FROM hackathon_round_scores WHERE team_id=$1 AND round='SECOND_ROUND'`, [row.id]);
      if (found.rowCount && !overwrite) { existing += 1; continue; }
      const result = evaluateSecondRound(statement, row);
      await pool.query(`
        INSERT INTO hackathon_round_scores (team_id, round, score, max_score, criteria, rationale, evaluator, updated_at)
        VALUES ($1, 'SECOND_ROUND', $2, $3, $4::jsonb, $5, 'AI_EVALUATOR_RUBRIC_V1', now())
        ON CONFLICT (team_id, round) DO UPDATE SET score=EXCLUDED.score, max_score=EXCLUDED.max_score,
          criteria=EXCLUDED.criteria, rationale=EXCLUDED.rationale, evaluator=EXCLUDED.evaluator, updated_at=now()`,
        [row.id, result.score, SECOND_ROUND_MAX_SCORE, JSON.stringify(result.criteria), result.rationale],
      );
      evaluated += 1;
      console.log(`${row.team_code} ${row.team_name}: ${result.score}/${SECOND_ROUND_MAX_SCORE}`);
    }
    console.log(JSON.stringify({ evaluated, skipped, existing, overwrite }));
  } finally {
    await pool.end();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
