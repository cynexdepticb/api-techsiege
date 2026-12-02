import { ok, route } from "@/lib/server/http";
import { PARTICIPANT_COOKIE } from "@/lib/server/participant-session";

export const POST = route(async () => {
  const response = ok({ loggedOut: true });
  response.cookies.set(PARTICIPANT_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
});
