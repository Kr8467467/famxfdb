// famxfb — download proxy (Vercel). The body is streamed, so large videos are fine.
// GET /api/file?u=<video cdn url>&n=<file name>
// Streams the video with a Content-Disposition header so the browser saves it as a file.
// If the video server refuses, a plain-text reason is returned (the page shows it as a message).

const HOSTS = ["fbcdn.net", "fbsbx.com", "facebook.com", "fb.com", "cdninstagram.com", "instagram.com"];
const hostOk = (h) => HOSTS.some((d) => h === d || h.endsWith("." + d));

const UA_BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
// yt-dlp downloads Facebook video files with this user agent.
const UA_FB = "facebookexternalhit/1.1";

const fail = (msg, status = 400) =>
  new Response(msg, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-famxfb-error": "1" },
  });

async function handler(req) {
  const params = new URL(req.url).searchParams;
  let target;
  try {
    target = new URL(params.get("u") || "");
  } catch {
    return fail("Invalid video link.");
  }
  if (target.protocol === "http:") target.protocol = "https:";
  if (target.protocol !== "https:" || !hostOk(target.hostname.toLowerCase())) {
    return fail(`This video host is not allowed (${target.hostname.slice(0, 60)}).`, 403);
  }

  const safeName =
    (params.get("n") || "reel").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "reel";

  const isIg = /instagram/.test(target.hostname);
  const referer = isIg ? "https://www.instagram.com/" : "https://www.facebook.com/";
  const ua = isIg ? UA_BROWSER : UA_FB;

  // The timeout covers only the wait for the video server to answer, not the whole download.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  let upstream;
  try {
    let url = target.toString();
    for (let i = 0; i < 5; i++) {
      upstream = await fetch(url, {
        redirect: "manual",
        signal: ctl.signal,
        headers: {
          "user-agent": ua,
          accept: "*/*",
          "accept-language": "en-US,en;q=0.9",
          referer,
        },
      });
      const loc = upstream.headers.get("location");
      if (upstream.status >= 300 && upstream.status < 400 && loc) {
        const next = new URL(loc, url);
        if (next.protocol !== "https:" || !hostOk(next.hostname.toLowerCase())) {
          return fail("The video server redirected somewhere that is not allowed.", 502);
        }
        url = next.toString();
        continue;
      }
      break;
    }
  } catch {
    clearTimeout(timer);
    return fail("Couldn't reach the video server. Please try again.", 502);
  }
  clearTimeout(timer);

  if (!upstream.ok || !upstream.body) {
    return fail(
      `The video server refused the download (HTTP ${upstream.status}). The link may have expired or be blocked for our server. Fetch the reel again, or try the other quality.`,
      502
    );
  }

  const type = upstream.headers.get("content-type") || "";
  if (/^text\//i.test(type) || /json|html|xml/i.test(type)) {
    return fail("The server sent a web page instead of a video. Please fetch the reel again.", 502);
  }

  const headers = new Headers({
    "content-type": /^(video|audio)\//i.test(type) ? type : "video/mp4",
    "content-disposition": `attachment; filename="famxfb-${safeName}.mp4"`,
    "cache-control": "no-store",
  });
  const len = upstream.headers.get("content-length");
  if (len) headers.set("content-length", len);

  return new Response(upstream.body, { status: 200, headers });
}

// Vercel Function: Web-standard fetch handler
export default { fetch: handler };
