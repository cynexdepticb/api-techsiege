import { randomUUID } from "node:crypto";
import { UNIQUE_VIOLATION, requirePool } from "@/lib/server/db";
import { HttpError } from "@/lib/server/errors";
import { fail, ok, readJson, route } from "@/lib/server/http";
import { rateLimit } from "@/lib/server/rateLimit";
import { forwardRegistration } from "@/lib/server/ops";
import { registerSchema } from "@/lib/server/validation";
import { newTeamCode } from "@/lib/server/codes";
import { deletePaymentScreenshot, storePaymentScreenshot } from "@/lib/server/paymentFiles";
import { acknowledgementEmail, sendMail } from "@/lib/server/mail";

/** Only these public event forms may create new registrations. Keep the
 * frontend event status and this server-side allowlist aligned so a stale or
 * hand-crafted form cannot bypass a closed event. */
const OPEN_REGISTRATION_EVENTS = new Set(["e-sports"]);

/**
 * POST /api/register — register a team of 2–4 with payment proof.
 *
 * Accepts multipart/form-data (form fields + `screenshot` file) from the
 * registration page. The screenshot is REQUIRED: without it there is nothing
 * for Ops to verify.
 *
 * Stored state: payment_status=PENDING, registration_status=PAYMENT_PENDING.
 * The leader gets an acknowledgement email (best-effort); a mail failure never
 * rolls back the stored registration. Payment verification is handled in Ops.
 */
export const POST = route(async (req) => {
  await rateLimit({ windowMs: 60_000, max: 30, scope: "registration" })(req);

  const contentType = req.headers.get("content-type") ?? "";
  let raw: Record<string, unknown>;
  let screenshot: File | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const eventSlug = String(form.get("eventSlug") ?? "hackathon");
    if (!OPEN_REGISTRATION_EVENTS.has(eventSlug)) {
      return fail(403, "Registration is closed for this TechSiege event.");
    }
    const file = form.get("screenshot");
    if (!(file instanceof File) || file.size === 0) {
      return fail(400, "Payment screenshot is required. Pay via the QR code, then upload the receipt.");
    }
    screenshot = file;
    let members: unknown = [];
    try {
      members = JSON.parse(String(form.get("members") ?? "[]"));
    } catch {
      return fail(400, "Invalid members data.");
    }
    raw = {
      teamName: String(form.get("teamName") ?? ""),
      eventSlug,
      institution: String(form.get("institution") ?? ""),
      city: String(form.get("city") ?? ""),
      trackId: String(form.get("trackId") ?? ""),
      projectIdea: String(form.get("projectIdea") ?? ""),
      paymentReference: String(form.get("paymentReference") ?? ""),
      members,
      agreeRules: form.get("agreeRules") === "true" || form.get("agreeRules") === "on",
    };
  } else {
    // Legacy JSON path (no file possible) — point callers at the form.
    const body = await readJson(req);
    void body;
    return fail(
      400,
      "Payment screenshot is required. Please register through the /register form and upload your payment receipt.",
    );
  }

  const data = registerSchema.parse(raw);
  const pool = requirePool();

  // Team id is minted here so the screenshot path is known before the insert.
  const teamId = randomUUID();
  const stored = await storePaymentScreenshot(teamId, screenshot).catch((e: unknown) => {
    throw new HttpError(400, e instanceof Error ? e.message : "Invalid payment screenshot.");
  });

  // Unique human-facing reference, e.g. TSG-7KQZ. Retry on collision.
  let teamCode = "";
  for (let i = 0; i < 5 && !teamCode; i++) {
    const candidate = newTeamCode();
    const clash = await pool.query("SELECT 1 FROM public.teams WHERE team_code = $1", [candidate]);
    if (clash.rows.length === 0) teamCode = candidate;
  }
  if (!teamCode) {
    await deletePaymentScreenshot(stored.relativePath).catch(() => {});
    throw new HttpError(503, "Could not issue a reference ID. Please try again.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO public.teams
         (id, team_code, event_slug, team_name, institution, city, track_id, project_idea,
          payment_reference, payment_screenshot_path, payment_screenshot_mime,
          payment_screenshot_size, registration_status, payment_status, submitted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'PAYMENT_PENDING','PENDING',now())`,
      [
        teamId, teamCode, data.eventSlug, data.teamName, data.institution,
        data.city, data.trackId, data.projectIdea, data.paymentReference,
        stored.relativePath, stored.mime, stored.size,
      ],
    );

    for (let i = 0; i < data.members.length; i += 1) {
      const m = data.members[i]!;
      await client.query(
        `INSERT INTO public.members (team_id, is_lead, full_name, email, phone, branch_year)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [teamId, i === 0, m.fullName, m.email, m.phone, m.branchYear],
      );
    }
    await client.query("COMMIT");
  } catch (e: unknown) {
    await client.query("ROLLBACK");
    await deletePaymentScreenshot(stored.relativePath).catch(() => {});
    if (typeof e === "object" && e !== null && (e as { code?: string }).code === UNIQUE_VIOLATION) {
      return fail(409, "One of these emails is already registered with another team.");
    }
    throw e;
  } finally {
    client.release();
  }

  /* Acknowledgement email to the TEAM LEADER only (spec step 9). Best-effort:
     a mail outage must not roll back a stored registration. The outcome is
     recorded so /admin can show it and the leader sees an honest message. */
  const lead = data.members[0]!;
  const firstName = lead.fullName.trim().split(/\s+/)[0] || "there";
  const ack = acknowledgementEmail({ teamName: data.teamName, teamCode, leaderName: firstName });
  const acked = await sendMail({ to: lead.email, subject: ack.subject, html: ack.html });
  await pool
    .query("UPDATE public.teams SET confirmation_email_status = $1 WHERE id = $2", [
      acked.status === "SENT" ? "ACK_SENT" : "ACK_FAILED",
      teamId,
    ])
    .catch((e) => console.error("[register] ack status update failed", e));

  // Best-effort Ops forwarding; the local row remains the payment source of truth.
  const forwarded = await forwardRegistration(teamId, data);
  if (!forwarded.ok) {
    console.error(`[register] team ${teamId} stored but not forwarded to ops: ${forwarded.reason}`);
  }

  return ok(
    {
      teamId,
      teamCode,
      eventSlug: data.eventSlug,
      teamName: data.teamName,
      registrationStatus: "PAYMENT_PENDING",
      paymentStatus: "PENDING",
      acknowledged: acked.status === "SENT" || (forwarded.ok && (forwarded.emailed ?? 0) > 0),
      ackEmailed: acked.status === "SENT" || (forwarded.ok && (forwarded.emailed ?? 0) > 0),
      emailNotice:
        acked.status === "SENT" || (forwarded.ok && (forwarded.emailed ?? 0) > 0)
          ? null
          : "Registration saved. The acknowledgement email could not be sent — the Ops team will still verify your payment.",
    },
    201,
  );
});
