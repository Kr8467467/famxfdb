// famxfb — download proxy (Vercel). The body is streamed, so large videos are fine.
// GET /api/file?u=<video cdn url>&n=<file name>
// Streams the video with a Content-Disposition header so the browser saves it as a file.

const hostOk = (h) =>
  h.endsWith(".fbcdn.net") || h === "fbcdn.net" ||
  h.endsWith(".facebook.com") || h === "facebook.com" ||
  h.endsWith(".cdninstagram.com") || h === "cdninstagram.com";

const fail = (msg, status = 400) =>
  new Response(msg, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

async function handler(req) {
  const params = new URL(req.url).searchParams;
  let target;
  try {
    target = new URL(params.get("u") || "");
  } catch {
    return fail("Invalid link.");
  }
  if (target.protocol !== "https:" || !hostOk(target.hostname.toLowerCase())) {
    return fail("This host is not allowed.", 403);
  }

  const safeName =
    (params.get("n") || "reel").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "reel";

  let upstream;
  try {
    upstream = await fetch(target.toString(), {
      redirect: "error",
      signal: AbortSignal.timeout(25000),
      headers: {
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      },
    });
  } catch {
    return fail("Couldn't reach the video server.", 502);
  }
  if (!upstream.ok || !upstream.body) return fail("The video link has expired. Please fetch the reel again.", 410);

  const headers = new Headers({
    "content-type": upstream.headers.get("content-type") || "video/mp4",
    "content-disposition": `attachment; filename="famxfb-${safeName}.mp4"`,
    "cache-control": "no-store",
  });
  const len = upstream.headers.get("content-length");
  if (len) headers.set("content-length", len);

  return new Response(upstream.body, { status: 200, headers });
}

// Vercel Function: Web-standard fetch handler
export default { fetch: handler };
