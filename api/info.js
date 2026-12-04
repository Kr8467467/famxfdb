// famxfb — reel lookup function (Vercel)
// GET /api/info?url=<facebook or instagram reel link>
// Reads a PUBLIC reel and returns its title, thumbnail and direct MP4 URLs.
//
// Method (modelled on how yt-dlp reads Facebook):
//   1. open the shared link, follow redirects, learn the numeric video id
//   2. try the reel page, then m.facebook.com/watch/?v=<id>, facebook.com/video/video.php?v=<id>,
//      the embed player and the mobile page
//   3. accept ONLY real video files (CDN hosts or *.mp4) — never an HTML page such as /video/embed

const ALLOWED = ["facebook.com", "fb.watch", "fb.com", "fb.me", "instagram.com", "instagr.am"];

const UA_DESKTOP =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const UA_MOBILE =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const UA_BOT = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const hostAllowed = (host) => ALLOWED.some((d) => host === d || host.endsWith("." + d));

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

// Redirects are followed manually so every hop stays on an allowed host (SSRF safe).
async function fetchPage(startUrl, ua) {
  let url = startUrl;
  for (let i = 0; i < 6; i++) {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: {
        "user-agent": ua,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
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

const unescapeJs = (s) => {
  try {
    return JSON.parse(`"${s}"`);
  } catch {
    return s
      .replace(/\\\//g, "/")
      .replace(/\\u0025/g, "%")
      .replace(/\\u0026/g, "&")
      .replace(/\\u003C/gi, "<")
      .replace(/\\u003E/gi, ">");
  }
};

// Collapse repeated escaping (\\\\/ -> \\/) and decode, so double-escaped JSON works too.
const cleanUrl = (s) => {
  let prev;
  s = s.replace(/\\+$/, "");
  do {
    prev = s;
    s = s.replace(/\\\\/g, "\\");
  } while (s !== prev);
  return unescapeJs(s);
};

const decodeEntities = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try {
        return String.fromCodePoint(parseInt(h, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try {
        return String.fromCodePoint(Number(d));
      } catch {
        return "";
      }
    })
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

// A real video file: lives on a media CDN, or the path itself ends in .mp4.
// This rejects pages such as https://www.facebook.com/video/embed?video_id=...
const CDN_HOSTS = ["fbcdn.net", "fbsbx.com", "cdninstagram.com"];
function isVideoUrl(u) {
  try {
    const x = new URL(u);
    const h = x.hostname.toLowerCase();
    if (CDN_HOSTS.some((d) => h === d || h.endsWith("." + d))) {
      return !/\.(html?|php|jpe?g|png|webp|gif|json|js|css)$/i.test(x.pathname);
    }
    return /\.(mp4|m4v|mov)$/i.test(x.pathname) && /(facebook|fb|instagram)\.com$/.test(h);
  } catch {
    return false;
  }
}
const https = (u) => u.replace(/^http:/i, "https:");

// First VIDEO url for any of the keys: "key":"value"  (also inside escaped JSON: \"key\":\"value\")
function pick(html, keys) {
  for (const k of keys) {
    const re = new RegExp(`\\\\*"${k}\\\\*"\\s*:\\s*\\\\*"(https?:[^"]+)`, "g");
    for (const m of html.matchAll(re)) {
      const u = cleanUrl(m[1]);
      if (isVideoUrl(u)) return https(u);
    }
  }
  return null;
}

// Older embed style: hd_src:"https://..."
function pickLoose(html, keys) {
  for (const k of keys) {
    const re = new RegExp(`${k}\\s*[:=]\\s*["'](https?:[^"']+)["']`, "g");
    for (const m of html.matchAll(re)) {
      const u = cleanUrl(m[1]);
      if (isVideoUrl(u)) return https(u);
    }
  }
  return null;
}

function meta(html, prop) {
  const a = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, "i"));
  const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, "i"));
  const m = a || b;
  return m ? decodeEntities(m[1]) : null;
}

function extract(html) {
  const hd =
    pick(html, ["browser_native_hd_url", "playable_url_quality_hd", "hd_src_no_ratelimit", "hd_src", "hd_url"]) ||
    pickLoose(html, ["hd_src_no_ratelimit", "hd_src"]);
  let sd =
    pick(html, ["browser_native_sd_url", "playable_url", "sd_src_no_ratelimit", "sd_src", "sd_url", "progressive_url", "video_url"]) ||
    pickLoose(html, ["sd_src_no_ratelimit", "sd_src"]);

  if (!hd && !sd) {
    const vv = html.match(/"video_versions"\s*:\s*\[\s*\{[^}]*?"url"\s*:\s*"(https?:[^"]+)"/);
    if (vv) {
      const u = cleanUrl(vv[1]);
      if (isVideoUrl(u)) sd = https(u);
    }
  }
  if (!hd && !sd) {
    for (const p of ["og:video:secure_url", "og:video:url", "og:video"]) {
      const og = meta(html, p);
      if (og && isVideoUrl(og)) {
        sd = https(og);
        break;
      }
    }
  }

  const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = meta(html, "og:title") || (titleTag ? decodeEntities(titleTag[1]) : null);

  let thumbnail = meta(html, "og:image");
  if (!thumbnail) {
    const t = html.match(/"preferred_thumbnail"\s*:\s*\{\s*"image"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/);
    if (t) thumbnail = cleanUrl(t[1]);
  }
  return { hd, sd, title, thumbnail };
}

// Numeric Facebook video id from a canonical URL or from the page itself.
function findId(url, html) {
  for (const r of [/\/reel\/(\d{6,})/, /\/videos\/(?:[^/?]+\/)?(\d{6,})/, /[?&]v=(\d{6,})/, /\/watch\/?\?[^#]*?v=(\d{6,})/]) {
    const m = url.match(r);
    if (m) return m[1];
  }
  if (html) {
    const ogUrl = meta(html, "og:url") || (html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) || [])[1];
    if (ogUrl) {
      for (const r of [/\/reel\/(\d{6,})/, /\/videos\/(?:[^/?]+\/)?(\d{6,})/, /[?&]v=(\d{6,})/]) {
        const m = decodeEntities(ogUrl).match(r);
        if (m) return m[1];
      }
    }
    for (const r of [/"video_id"\s*:\s*"(\d{6,})"/, /"videoId"\s*:\s*"(\d{6,})"/, /video_id=(\d{6,})/]) {
      const m = html.match(r);
      if (m) return m[1];
    }
  }
  return null;
}

function flags(html) {
  if (/captcha|temporarily blocked|rate.?limit/i.test(html) && html.length < 20000) return "blocked";
  if (/id="login_form"|name="login"|Log in to Facebook|You must log in|login\/\?next|accounts\/login|LoginAndSignupPage/i.test(html)) return "login";
  if (html.length < 2000) return "tiny";
  return "novideo";
}

async function handler(req) {
  const raw = new URL(req.url).searchParams.get("url") || "";
  const target = parseFbUrl(raw);
  if (!target) return json({ error: "Please paste a valid Facebook or Instagram link." }, 400);

  const diag = [];
  let data = null;
  let canonical = target.toString();
  let vid = null;
  let sawNotFound = false;

  const isIg = /(^|\.)(instagram\.com|instagr\.am)$/.test(target.hostname.toLowerCase());
  const igId = target.pathname.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
  const igPath = igId ? `${igId[1] === "reels" ? "reel" : igId[1]}/${igId[2]}` : null;

  const attempts = isIg
    ? [
        { name: "bot", url: () => target.toString(), ua: UA_BOT },
        { name: "web", url: () => target.toString(), ua: UA_DESKTOP },
        { name: "embed", url: () => (igPath ? `https://www.instagram.com/${igPath}/embed/captioned/` : null), ua: UA_DESKTOP },
        { name: "mobile", url: () => (igPath ? `https://www.instagram.com/${igPath}/` : null), ua: UA_MOBILE },
      ]
    : [
        { name: "bot", url: () => target.toString(), ua: UA_BOT },
        { name: "web", url: () => target.toString(), ua: UA_DESKTOP },
        { name: "watch", url: () => (vid ? `https://m.facebook.com/watch/?v=${vid}&_rdr` : null), ua: UA_DESKTOP },
        { name: "video", url: () => (vid ? `https://www.facebook.com/video/video.php?v=${vid}` : null), ua: UA_DESKTOP },
        {
          name: "embed",
          url: () =>
            `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(
              vid ? `https://www.facebook.com/watch/?v=${vid}` : canonical
            )}&show_text=false&width=560`,
          ua: UA_DESKTOP,
        },
        {
          name: "mobile",
          url: () => {
            const u = new URL(canonical);
            u.hostname = "m.facebook.com";
            return u.toString();
          },
          ua: UA_MOBILE,
        },
      ];

  for (const a of attempts) {
    const url = a.url();
    if (!url) {
      diag.push(`${a.name}:skip`);
      continue;
    }
    try {
      const r = await fetchPage(url, a.ua);
      if (r.status === 404) sawNotFound = true;
      if (!isIg) vid = vid || findId(r.finalUrl, r.html);
      if (a.name === "bot" || a.name === "web") {
        try {
          const f = new URL(r.finalUrl);
          if (/(facebook|instagram)\.com$/.test(f.hostname) && !/login/.test(f.pathname)) canonical = f.origin + f.pathname + f.search;
        } catch {}
      }
      const d = extract(r.html);
      if (d.hd || d.sd) {
        data = { ...d, title: (data && data.title) || d.title, thumbnail: (data && data.thumbnail) || d.thumbnail };
        diag.push(`${a.name}:${r.status}:ok`);
        break;
      }
      if (!data) data = { title: d.title, thumbnail: d.thumbnail };
      else {
        data.title = data.title || d.title;
        data.thumbnail = data.thumbnail || d.thumbnail;
      }
      diag.push(`${a.name}:${r.status}:${flags(r.html)}`);
    } catch (e) {
      diag.push(`${a.name}:${e?.name === "TimeoutError" ? "timeout" : "err"}`);
    }
  }

  if (!data || (!data.hd && !data.sd)) {
    const login = diag.some((d) => d.endsWith(":login") || d.endsWith(":blocked"));
    const msg = sawNotFound
      ? "Reel not found. Check the link and try again."
      : login
      ? "The platform asked for a login, so this reel couldn't be read. It may be private, or it is limiting requests from our server."
      : "Couldn't find a video at this link. Make sure the reel is public and the link is complete.";
    return json({ error: `${msg} [${diag.join(" ")}${isIg ? "" : " id:" + (vid ? "y" : "n")}]` }, 422);
  }

  const formats = [];
  if (data.hd) formats.push({ label: "HD", note: "Best quality", url: data.hd });
  if (data.sd && data.sd !== data.hd) formats.push({ label: "SD", note: "Smaller file", url: data.sd });

  return json({
    title: (data.title || "Reel").slice(0, 140),
    thumbnail: data.thumbnail || null,
    formats,
  });
}

// Vercel Function: Web-standard fetch handler
export default { fetch: handler };
