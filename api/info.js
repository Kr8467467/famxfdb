// famxfb — reel lookup function (Vercel)
// GET /api/info?url=<facebook reel link>
// Reads the public page of a reel and returns its title, thumbnail and direct video URLs.

const ALLOWED = ["facebook.com", "fb.watch", "fb.com", "fb.me"];
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const hostAllowed = (host) =>
  ALLOWED.some((d) => host === d || host.endsWith("." + d));

function parseFbUrl(raw) {
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!hostAllowed(u.hostname.toLowerCase())) return null;
  u.protocol = "https:";
  return u;
}

// Follow redirects manually so every hop is checked against the allow-list (SSRF safe).
async function fetchPage(startUrl) {
  let url = startUrl;
  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(9000),
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      const next = new URL(res.headers.get("location"), url);
      if (!hostAllowed(next.hostname.toLowerCase())) throw new Error("redirect-blocked");
      url = next.toString();
      continue;
    }
    return { html: await res.text(), status: res.status, finalUrl: url };
  }
  throw new Error("too-many-redirects");
}

const decodeJsonString = (s) => {
  try {
    return JSON.parse(`"${s}"`);
  } catch {
    return s.replace(/\\\//g, "/").replace(/\\u0025/g, "%").replace(/\\u0026/g, "&");
  }
};

const decodeEntities = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

function pick(html, keys) {
  for (const k of keys) {
    const m = html.match(new RegExp(`"${k}":"([^"]+)"`));
    if (m) return decodeJsonString(m[1]);
  }
  return null;
}

function meta(html, prop) {
  const re1 = new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${prop}["']`, "i");
  const m = html.match(re1) || html.match(re2);
  return m ? decodeEntities(m[1]) : null;
}

function extract(html) {
  let hd = pick(html, ["browser_native_hd_url", "playable_url_quality_hd", "hd_src_no_ratelimit", "hd_src"]);
  let sd = pick(html, ["browser_native_sd_url", "playable_url", "sd_src_no_ratelimit", "sd_src"]);
  if (!sd && !hd) {
    const og = meta(html, "og:video:secure_url") || meta(html, "og:video");
    if (og) sd = og;
  }
  const title =
    meta(html, "og:title") ||
    (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ? decodeEntities(html.match(/<title[^>]*>([^<]*)<\/title>/i)[1]) : null);
  let thumbnail = meta(html, "og:image");
  if (!thumbnail) {
    const t = html.match(/"preferred_thumbnail":\{"image":\{"uri":"([^"]+)"/);
    if (t) thumbnail = decodeJsonString(t[1]);
  }
  return { hd, sd, title, thumbnail };
}

async function handler(req) {
  const raw = new URL(req.url).searchParams.get("url") || "";
  const target = parseFbUrl(raw);
  if (!target) {
    return json({ error: "Please paste a valid Facebook or fb.watch link." }, 400);
  }

  try {
    let { html, status, finalUrl } = await fetchPage(target.toString());
    let data = extract(html);

    // Fallback: the mobile site sometimes exposes the media when the desktop page doesn't.
    if (!data.hd && !data.sd) {
      const f = new URL(finalUrl);
      if (f.hostname !== "m.facebook.com" && f.hostname.endsWith("facebook.com")) {
        f.hostname = "m.facebook.com";
        try {
          const second = await fetchPage(f.toString());
          const d2 = extract(second.html);
          if (d2.hd || d2.sd) data = { ...data, ...d2 };
          else html = second.html;
        } catch {
          /* ignore */
        }
      }
    }

    if (!data.hd && !data.sd) {
      const loginWall = /login|log in to facebook|You must log in/i.test(html) && status !== 404;
      return json(
        {
          error: loginWall
            ? "This reel looks private or requires login. famxfb only works with public reels."
            : status === 404
            ? "Reel not found. Check the link and try again."
            : "Couldn't find a video at this link. Make sure the reel is public and the link is complete.",
        },
        422
      );
    }

    const formats = [];
    if (data.hd) formats.push({ label: "HD", note: "Best quality", url: data.hd });
    if (data.sd && data.sd !== data.hd) formats.push({ label: "SD", note: "Smaller file", url: data.sd });

    return json({
      title: (data.title || "Facebook Reel").slice(0, 140),
      thumbnail: data.thumbnail || null,
      formats,
    });
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return json(
      { error: timeout ? "Facebook took too long to respond. Please try again." : "Something went wrong while reading this reel. Please try again." },
      502
    );
  }
}

// Vercel Function: Web-standard fetch handler
export default { fetch: handler };
