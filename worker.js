const ALLOWED_DOMAIN_ROOTS = ["kinobaza.vip", "bazaa.workers.dev"];
const UPSTREAM_HOST = "cdn2.cgctv.cgc.ge";

function isAllowedHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\\.$/, "");
  return ALLOWED_DOMAIN_ROOTS.some(
    (root) => host === root || host.endsWith("." + root)
  );
}

function getAllowedCaller(request) {
  const originHeader = request.headers.get("Origin");
  const refererHeader = request.headers.get("Referer");
  let caller = null;

  if (originHeader) {
    try {
      caller = new URL(originHeader);
      if (caller.protocol !== "https:" || !isAllowedHost(caller.hostname)) return null;
    } catch {
      return null;
    }
  }

  if (refererHeader) {
    try {
      const referer = new URL(refererHeader);
      if (referer.protocol !== "https:" || !isAllowedHost(referer.hostname)) return null;
      if (caller && caller.origin !== referer.origin) {
        // Both must independently belong to an allowed first-party domain.
        // Different allowed subdomains are fine.
      }
      if (!caller) caller = referer;
    } catch {
      return null;
    }
  }

  return caller;
}

function corsHeaders(caller) {
  return {
    "Access-Control-Allow-Origin": caller.origin,
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, Content-Type",
    "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range",
    "Vary": "Origin, Referer",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": "no-store"
  };
}

function isSafeUpstream(url, baseUrl, baseDirectory) {
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.hostname === UPSTREAM_HOST &&
    url.port === "" &&
    url.pathname.startsWith(baseDirectory) &&
    url.username === "" &&
    url.password === ""
  );
}

function makeProxyUrl(requestUrl, channelId, upstreamUrl) {
  const proxy = new URL("/stream/" + encodeURIComponent(channelId), requestUrl);
  proxy.searchParams.set("resource", upstreamUrl);
  return proxy.toString();
}

function rewritePlaylist(text, baseUrl, baseDirectory, requestUrl, channelId) {
  const rewrite = (rawUri) => {
    const target = new URL(rawUri, baseUrl);
    if (!isSafeUpstream(target, baseUrl, baseDirectory)) {
      throw new Error("Playlist referenced a URL outside the channel stream directory.");
    }
    return makeProxyUrl(requestUrl, channelId, target.toString());
  };

  return text.split(/\\r?\\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;

    if (trimmed.startsWith("#")) {
      return line.replace(/URI="([^"]+)"/g, (match, uri) => {
        if (!/^https?:\\/\\//i.test(uri) && !uri.startsWith("/")) return match;
        return 'URI="' + rewrite(uri) + '"';
      });
    }

    return rewrite(trimmed);
  }).join("\\n");
}

async function getChannels(env, requestUrl) {
  const assetUrl = new URL("/channels.json", requestUrl.origin);
  const assetResponse = await env.ASSETS.fetch(new Request(assetUrl, {
    headers: { "Accept": "application/json", "Cache-Control": "no-cache" }
  }));
  if (!assetResponse.ok) throw new Error("Unable to load the channel list.");
  const payload = await assetResponse.json();
  return Array.isArray(payload.channels) ? payload.channels : [];
}

async function handleStream(request, env, url, channelId) {
  if (!isAllowedHost(url.hostname)) {
    return new Response("Forbidden: this stream endpoint is not enabled on this host.", { status: 403 });
  }

  const caller = getAllowedCaller(request);
  if (!caller) {
    return new Response("Forbidden: stream requests are only accepted from Kinobaza/Bazaa domains.", {
      status: 403,
      headers: { "Cache-Control": "no-store" }
    });
  }

  const cors = corsHeaders(caller);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed.", { status: 405, headers: cors });
  }
  if (!/^\\d+$/.test(channelId)) {
    return new Response("Unknown channel.", { status: 404, headers: cors });
  }

  let channels;
  try {
    channels = await getChannels(env, url);
  } catch {
    return new Response("Channel list unavailable.", { status: 503, headers: cors });
  }

  // media_content_code is the primary ID. This makes /stream/22 Setanta Sports 1
  // even though that channel's display number is 23.
  const channel = channels.find((item) => String(item.media_content_code) === channelId)
    || channels.find((item) => String(item.number) === channelId);

  if (!channel) return new Response("Unknown channel.", { status: 404, headers: cors });

  const baseRaw = channel.url || channel.stream_url;
  if (!baseRaw) return new Response("This channel has no active stream.", { status: 404, headers: cors });

  let baseUrl;
  try {
    baseUrl = new URL(baseRaw);
  } catch {
    return new Response("Invalid stream URL.", { status: 502, headers: cors });
  }

  const baseDirectory = baseUrl.pathname.slice(0, baseUrl.pathname.lastIndexOf("/") + 1);
  if (baseUrl.hostname !== UPSTREAM_HOST ||
      (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") ||
      !baseUrl.pathname.startsWith("/secure/")) {
    return new Response("This channel's source is not supported by the stream proxy.", {
      status: 502, headers: cors
    });
  }

  const resourceParam = url.searchParams.get("resource");
  let upstreamUrl = baseUrl;
  if (resourceParam) {
    try {
      upstreamUrl = new URL(resourceParam);
    } catch {
      return new Response("Invalid stream resource.", { status: 400, headers: cors });
    }
    if (!isSafeUpstream(upstreamUrl, baseUrl, baseDirectory)) {
      return new Response("Forbidden stream resource.", { status: 403, headers: cors });
    }
  }

  const upstreamHeaders = new Headers({
    "Accept": request.headers.get("Accept") || "*/*",
    "User-Agent": "Mozilla/5.0 (compatible; CGCStreamProxy/1.0)"
  });
  const range = request.headers.get("Range");
  if (range) upstreamHeaders.set("Range", range);

  let upstream;
  try {
    upstream = await fetch(upstreamUrl.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      redirect: "follow"
    });
  } catch {
    return new Response("Upstream stream is unavailable.", { status: 502, headers: cors });
  }

  let finalUrl;
  try {
    finalUrl = new URL(upstream.url || upstreamUrl.toString());
  } catch {
    return new Response("Invalid upstream response.", { status: 502, headers: cors });
  }
  if (!isSafeUpstream(finalUrl, baseUrl, baseDirectory)) {
    return new Response("Upstream redirected outside the approved stream directory.", {
      status: 502, headers: cors
    });
  }

  const contentType = upstream.headers.get("Content-Type") || "";
  const isPlaylist = /\\.m3u8(?:$|\\?)/i.test(finalUrl.pathname) ||
    /mpegurl/i.test(contentType);

  if (isPlaylist && request.method !== "HEAD") {
    const body = await upstream.text();
    let rewritten;
    try {
      rewritten = rewritePlaylist(body, finalUrl, baseDirectory, url, channelId);
    } catch {
      return new Response("The upstream playlist contains an unsupported resource URL.", {
        status: 502, headers: cors
      });
    }
    return new Response(rewritten, {
      status: upstream.status,
      headers: {
        ...cors,
        "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  const headers = new Headers(cors);
  for (const name of ["Content-Type", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (isPlaylist) headers.set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\\/stream\\/(\\d+)\\/?$/);
    if (match) return handleStream(request, env, url, match[1]);
    return env.ASSETS.fetch(request);
  }
};
