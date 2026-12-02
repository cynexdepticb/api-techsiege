import { createHmac, timingSafeEqual } from "node:crypto";
import { HttpError } from "./errors";
import { requirePool } from "./db";

export const PARTICIPANT_COOKIE = "techsiege_participant";
const SESSION_SECONDS = 12 * 60 * 60;

type ParticipantSession = {
  teamId: string;
  teamCode: string;
  version: number;
  exp: number;
};

function secret() {
  const value = process.env.PARTICIPANT_SESSION_SECRET;
  if (!value || value.length < 32) {
    throw new HttpError(503, "Participant login is not configured yet.");
  }
  return value;
}

function signature(payload: string) {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function createParticipantSession(teamId: string, teamCode: string, version: number) {
  const session: ParticipantSession = {
    teamId,
    teamCode,
    version,
    exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS,
  };
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return { token: `${payload}.${signature(payload)}`, maxAge: SESSION_SECONDS };
}

export function readParticipantSession(req: Request): ParticipantSession {
  const cookies = req.headers.get("cookie") ?? "";
  const token = cookies
    .split(";")
    .map((value) => value.trim().split("="))
    .find(([name]) => name === PARTICIPANT_COOKIE)?.[1];

  if (!token) throw new HttpError(401, "Please log in to continue.");
  const [payload, supplied] = token.split(".");
  if (!payload || !supplied) throw new HttpError(401, "Your session is invalid. Please log in again.");

  const expected = signature(payload);
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) {
    throw new HttpError(401, "Your session is invalid. Please log in again.");
  }

  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString()) as ParticipantSession;
    if (!session.teamId || !session.teamCode || !Number.isInteger(session.version) || session.exp <= Math.floor(Date.now() / 1000)) {
      throw new Error("expired");
    }
    return session;
  } catch {
    throw new HttpError(401, "Your session has expired. Please log in again.");
  }
}

export async function requireCurrentParticipantSession(req: Request): Promise<ParticipantSession> {
  const session = readParticipantSession(req);
  const { rows } = await requirePool().query(
    `SELECT participant_session_version
       FROM public.teams
      WHERE id = $1
        AND event_slug = 'hackathon'
        AND registration_status = 'CONFIRMED'
        AND payment_status = 'VERIFIED'
      LIMIT 1`,
    [session.teamId],
  );
  if (!rows[0] || rows[0].participant_session_version !== session.version) {
    throw new HttpError(401, "Your session is no longer valid. Please log in again.");
  }
  return session;
}
