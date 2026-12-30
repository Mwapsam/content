import { hasPassword } from "@/lib/auth";

/** With SITE_PASSWORD set, every page, file and API route asks for it. */
export function proxy(request: Request) {
  if (hasPassword(request.headers)) return;
  return new Response("Password required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Studio", charset="UTF-8"', "Cache-Control": "no-store" },
  });
}
