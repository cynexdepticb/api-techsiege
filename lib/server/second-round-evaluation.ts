import type { ProblemStatement } from "../problem-statements";

export const SECOND_ROUND_MAX_SCORE = 25;
export const THIRD_ROUND_MAX_SCORE = 25;

export type EvaluationProfile = {
  problem_statement_id: string;
  problem_statement_title: string;
  project_title: string;
  solution_summary: string;
  target_users: string;
  tech_stack: unknown;
  architecture: string;
  key_features: string;
  data_and_apis: string;
  ai_usage: string;
  innovation: string;
  scalability: string;
  limitations: string;
  testing_approach: string;
  team_contributions: string;
  prior_work_declaration: string;
  repository_url: string;
  demo_url: string;
  deployment_url: string;
};

export type SecondRoundEvaluation = {
  score: number;
  criteria: {
    problemUnderstanding: number;
    userAndValueFit: number;
    expectedOutcomeCoverage: number;
    clarityAndInnovation: number;
    solutionCompleteness: number;
  };
  rationale: string;
};

export type ThirdRoundEvaluation = {
  score: number;
  criteria: {
    technologyStackFit: number;
    architectureAndDataFlow: number;
    featureImplementation: number;
    integrationsAndResponsibleAI: number;
    testingScalabilityAndTeamwork: number;
  };
  rationale: string;
};

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it",
  "of", "on", "or", "that", "the", "their", "this", "to", "with", "will", "using", "use", "one",
  "two", "our", "they", "them", "can", "when", "where", "while", "through", "at", "least",
]);

function tokens(value: string) {
  return new Set(value.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((word) => word.length > 2 && !STOP_WORDS.has(word)));
}

function text(value: unknown) {
  if (Array.isArray(value)) return value.join(" ");
  return typeof value === "string" ? value : "";
}

function overlap(reference: string, answer: string) {
  const expected = tokens(reference);
  const actual = tokens(answer);
  if (!expected.size || !actual.size) return 0;
  let matches = 0;
  expected.forEach((word) => { if (actual.has(word)) matches += 1; });
  return Math.min(1, matches / Math.max(4, Math.min(12, expected.size * 0.35)));
}

function points(value: number, max: number) {
  return Math.max(0, Math.min(max, Math.round(value * max * 10) / 10));
}

export function evaluateSecondRound(statement: ProblemStatement, profile: EvaluationProfile): SecondRoundEvaluation {
  const solution = `${profile.project_title} ${profile.solution_summary} ${profile.target_users} ${profile.key_features} ${profile.innovation}`;
  const problemUnderstanding = points(overlap(`${statement.title} ${statement.brief}`, `${profile.project_title} ${profile.solution_summary}`) * 0.8 + (profile.problem_statement_title.trim() ? 0.2 : 0), 5);
  const userAndValueFit = points(overlap(`${statement.brief} ${statement.evaluationFocus.join(" ")}`, `${profile.target_users} ${profile.solution_summary} ${profile.innovation}`) * 0.8 + (profile.target_users.trim() ? 0.2 : 0), 5);
  const expectedOutcomeCoverage = points(overlap(statement.expectedOutcome, `${profile.solution_summary} ${profile.key_features}`) * 0.8 + (profile.key_features.trim() ? 0.2 : 0), 5);
  const clarityAndInnovation = points((Math.min(1, tokens(`${profile.solution_summary} ${profile.innovation}`).size / 35) * 0.55) + (profile.solution_summary.trim() ? 0.25 : 0) + (profile.innovation.trim() ? 0.2 : 0), 5);
  const solutionCompleteness = points((profile.problem_statement_title.trim() ? 0.2 : 0) + (profile.project_title.trim() ? 0.2 : 0) + (profile.solution_summary.trim() ? 0.2 : 0) + (profile.target_users.trim() ? 0.2 : 0) + (profile.key_features.trim() ? 0.1 : 0) + (profile.innovation.trim() ? 0.1 : 0), 5);
  const criteria = { problemUnderstanding, userAndValueFit, expectedOutcomeCoverage, clarityAndInnovation, solutionCompleteness };
  const score = Math.round((problemUnderstanding + userAndValueFit + expectedOutcomeCoverage + clarityAndInnovation + solutionCompleteness) * 10) / 10;
  const missing = statement.evaluationFocus.filter((focus) => overlap(focus, solution) < 0.25);
  const rationale = [
    `Problem understanding: ${problemUnderstanding}/5; user and value fit: ${userAndValueFit}/5; expected outcome coverage: ${expectedOutcomeCoverage}/5; clarity and innovation: ${clarityAndInnovation}/5; solution completeness: ${solutionCompleteness}/5.`,
    missing.length ? `The solution does not clearly demonstrate: ${missing.join(", ")}.` : "The solution addresses the listed evaluation focus areas.",
    "This second-round assessment evaluates only Section 2, Solution, using the selected problem statement as context.",
  ].join(" ");
  return { score, criteria, rationale };
}

export function evaluateThirdRound(statement: ProblemStatement, profile: EvaluationProfile): ThirdRoundEvaluation {
  const technicalContext = `${statement.title} ${statement.brief} ${statement.expectedOutcome} ${statement.evaluationFocus.join(" ")}`;
  const stack = text(profile.tech_stack);
  const architectureAndData = `${profile.architecture} ${profile.data_and_apis}`;
  const implementation = `${profile.project_title} ${profile.solution_summary} ${profile.key_features}`;
  const responsibleAI = `${profile.ai_usage} ${profile.data_and_apis} ${profile.limitations}`;
  const validation = `${profile.scalability} ${profile.testing_approach} ${profile.team_contributions}`;
  const technologyStackFit = points(overlap(technicalContext, `${stack} ${profile.solution_summary}`) * 0.7 + (stack.trim() ? 0.3 : 0), 5);
  const architectureAndDataFlow = points(overlap(`${technicalContext} architecture data flow`, architectureAndData) * 0.75 + (profile.architecture.trim() ? 0.25 : 0), 5);
  const featureImplementation = points(overlap(`${statement.expectedOutcome} ${statement.evaluationFocus.join(" ")}`, implementation) * 0.75 + (profile.key_features.trim() ? 0.25 : 0), 5);
  const integrationsAndResponsibleAI = points(overlap(`${statement.brief} ${statement.expectedOutcome}`, responsibleAI) * 0.7 + (profile.data_and_apis.trim() || profile.ai_usage.trim() ? 0.3 : 0), 5);
  const testingScalabilityAndTeamwork = points((Math.min(1, tokens(validation).size / 50) * 0.5) + (profile.testing_approach.trim() ? 0.2 : 0) + (profile.scalability.trim() ? 0.15 : 0) + (profile.team_contributions.trim() ? 0.15 : 0), 5);
  const criteria = { technologyStackFit, architectureAndDataFlow, featureImplementation, integrationsAndResponsibleAI, testingScalabilityAndTeamwork };
  const score = Math.round((technologyStackFit + architectureAndDataFlow + featureImplementation + integrationsAndResponsibleAI + testingScalabilityAndTeamwork) * 10) / 10;
  const missing = statement.evaluationFocus.filter((focus) => overlap(focus, `${profile.architecture} ${profile.key_features} ${profile.ai_usage} ${profile.testing_approach}`) < 0.25);
  const rationale = [
    `Technology stack fit: ${technologyStackFit}/5; architecture and data flow: ${architectureAndDataFlow}/5; feature implementation: ${featureImplementation}/5; integrations and responsible AI: ${integrationsAndResponsibleAI}/5; testing, scalability and teamwork: ${testingScalabilityAndTeamwork}/5.`,
    missing.length ? `The technical approach does not clearly demonstrate: ${missing.join(", ")}.` : "The technical approach addresses the listed evaluation focus areas.",
    "This third-round assessment evaluates only Section 3, Technical approach, using the selected problem statement as context.",
  ].join(" ");
  return { score, criteria, rationale };
}
