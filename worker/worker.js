const API_BASE = "https://v3.football.api-sports.io";
const CACHE_SECONDS = 60;

function corsHeaders(origin, allowedOrigin) {
  const allow = !allowedOrigin || allowedOrigin === "*" ? "*" : allowedOrigin;
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff"
  };
}

function json(data, status, origin, allowedOrigin, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(origin, allowedOrigin),
      ...(extraHeaders || {})
    }
  });
}

function dhakaDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function normalizeFixture(item) {
  return {
    fixtureId: item.fixture && item.fixture.id,
    kickoff: item.fixture && item.fixture.date,
    timezone: item.fixture && item.fixture.timezone,
    venue: item.fixture && item.fixture.venue ? item.fixture.venue.name : "",
    statusShort: item.fixture && item.fixture.status ? item.fixture.status.short : "",
    statusLong: item.fixture && item.fixture.status ? item.fixture.status.long : "",
    elapsed: item.fixture && item.fixture.status ? item.fixture.status.elapsed : null,
    league: item.league ? { id: item.league.id, name: item.league.name, round: item.league.round } : null,
    home: item.teams && item.teams.home ? { id: item.teams.home.id, name: item.teams.home.name, logo: item.teams.home.logo } : null,
    away: item.teams && item.teams.away ? { id: item.teams.away.id, name: item.teams.away.name, logo: item.teams.away.logo } : null,
    goals: item.goals ? { home: item.goals.home, away: item.goals.away } : { home: null, away: null },
    score: item.score || null
  };
}

function normalizeScorer(item) {
  const statistics = Array.isArray(item.statistics) ? item.statistics[0] || {} : {};
  return {
    id: item.player && item.player.id,
    name: item.player && item.player.name,
    photo: item.player && item.player.photo,
    team: statistics.team && statistics.team.name,
    teamLogo: statistics.team && statistics.team.logo,
    goals: statistics.goals && statistics.goals.total ? statistics.goals.total : 0,
    assists: statistics.goals && statistics.goals.assists ? statistics.goals.assists : 0
  };
}

function isCompletedFixture(item) {
  const status = item && item.fixture && item.fixture.status ? String(item.fixture.status.short || "") : "";
  return ["FT", "AET", "PEN"].includes(status);
}

async function providerRequest(path, params, env) {
  const url = new URL(API_BASE + path);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url.toString(), { headers: { "x-apisports-key": env.API_FOOTBALL_KEY } });
  const payload = await response.json();
  if (!response.ok || (payload.errors && Object.keys(payload.errors).length)) {
    throw new Error("Provider rejected " + path);
  }
  return Array.isArray(payload.response) ? payload.response : [];
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowedOrigin = env.ALLOWED_ORIGIN || "*";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin, allowedOrigin) });
    }
    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405, origin, allowedOrigin);
    }
    if (!env.API_FOOTBALL_KEY) {
      return json({ error: "API_FOOTBALL_KEY secret is missing" }, 503, origin, allowedOrigin);
    }

    const cache = caches.default;
    const cacheKey = new Request("https://cache.local/world-cup-live?date=" + dhakaDate(), { method: "GET" });
    const cached = await cache.match(cacheKey);
    if (cached) {
      const response = new Response(cached.body, cached);
      Object.entries(corsHeaders(origin, allowedOrigin)).forEach(([key, value]) => response.headers.set(key, value));
      response.headers.set("X-Live-Score-Cache", "HIT");
      return response;
    }

    try {
      const common = { league: env.API_FOOTBALL_LEAGUE_ID || "1", season: env.API_FOOTBALL_SEASON || "2026" };
      const [todayResult, resultsResult, scorersResult] = await Promise.allSettled([
        providerRequest("/fixtures", { ...common, date: dhakaDate(), timezone: "Asia/Dhaka" }, env),
        providerRequest("/fixtures", { ...common, from: env.TOURNAMENT_START || "2026-06-11", to: dhakaDate(), timezone: "Asia/Dhaka" }, env),
        providerRequest("/players/topscorers", common, env)
      ]);
      const today = todayResult.status === "fulfilled" ? todayResult.value : [];
      const completed = resultsResult.status === "fulfilled" ? resultsResult.value.filter(isCompletedFixture) : [];
      const scorers = scorersResult.status === "fulfilled" ? scorersResult.value : [];

      const result = {
        provider: "API-Football",
        date: dhakaDate(),
        updatedAt: new Date().toISOString(),
        fixtures: today.map(normalizeFixture),
        results: completed.map(normalizeFixture),
        topScorers: scorers.map(normalizeScorer),
        warnings: [
          todayResult.status === "rejected" ? "today fixtures unavailable" : "",
          resultsResult.status === "rejected" ? "completed results unavailable" : "",
          scorersResult.status === "rejected" ? "top scorers unavailable" : ""
        ].filter(Boolean)
      };
      const response = json(result, 200, origin, allowedOrigin, {
        "Cache-Control": "public, max-age=" + CACHE_SECONDS,
        "X-Live-Score-Cache": "MISS"
      });
      await cache.put(cacheKey, response.clone());
      return response;
    } catch (error) {
      return json({ error: "Unable to reach live-score provider" }, 502, origin, allowedOrigin);
    }
  }
};
