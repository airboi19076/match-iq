
const API = "https://v3.football.api-sports.io";

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}

function json(data, status = 200, origin = "*") {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...cors(origin)
    }
  });
}

async function provider(path, env) {
  if (!env.APISPORTS_KEY) {
    throw new Error("Missing APISPORTS_KEY Worker secret.");
  }

  const res = await fetch(API + path, {
    headers: { "x-apisports-key": env.APISPORTS_KEY }
  });

  const data = await res.json();

  if (!res.ok || (data.errors && Object.keys(data.errors).length)) {
    throw new Error(
      "Football provider error: " +
      JSON.stringify(data.errors || data).slice(0, 500)
    );
  }

  return data;
}

function avg(arr, key) {
  const vals = arr.map(x => Number(key(x))).filter(Number.isFinite);
  return vals.length
    ? vals.reduce((a, b) => a + b, 0) / vals.length
    : 0;
}

function poisson(k, lambda) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function roundPct(x) {
  return Math.round(x * 1000) / 10;
}

function scoreModel(lh, la) {
  let home = 0, draw = 0, away = 0;
  let o15 = 0, o25 = 0, btts = 0;

  for (let h = 0; h <= 8; h++) {
    for (let a = 0; a <= 8; a++) {
      const p = poisson(h, lh) * poisson(a, la);

      if (h > a) home += p;
      else if (h === a) draw += p;
      else away += p;

      if (h + a >= 2) o15 += p;
      if (h + a >= 3) o25 += p;
      if (h > 0 && a > 0) btts += p;
    }
  }

  return {
    homeWin: roundPct(home),
    draw: roundPct(draw),
    awayWin: roundPct(away),
    over15: roundPct(o15),
    over25: roundPct(o25),
    btts: roundPct(btts)
  };
}

async function findTeam(name, env) {
  const d = await provider(
    "/teams?search=" + encodeURIComponent(name),
    env
  );

  const team = d.response?.[0]?.team;

  if (!team) {
    throw new Error("Team not found: " + name);
  }

  return team;
}

async function recent(teamId, env) {
  const d = await provider(
    "/fixtures?team=" + teamId + "&last=10",
    env
  );

  return (d.response || []).filter(x =>
    ["FT", "AET", "PEN"].includes(x.fixture?.status?.short)
  );
}

function teamRates(fixtures, teamId) {
  const scored = [];
  const conceded = [];

  for (const f of fixtures) {
    const isHome = f.teams.home.id === teamId;
    const gf = isHome ? f.goals.home : f.goals.away;
    const ga = isHome ? f.goals.away : f.goals.home;

    if (Number.isFinite(gf) && Number.isFinite(ga)) {
      scored.push(gf);
      conceded.push(ga);
    }
  }

  return {
    gf: avg(scored, x => x),
    ga: avg(conceded, x => x),
    n: scored.length
  };
}

async function analyze(url, env, origin) {
  const homeName = url.searchParams.get("home");
  const awayName = url.searchParams.get("away");

  if (!homeName || !awayName) {
    return json(
      { error: "Provide home and away team names." },
      400,
      origin
    );
  }

  const [ht, at] = await Promise.all([
    findTeam(homeName, env),
    findTeam(awayName, env)
  ]);

  const [hf, af] = await Promise.all([
    recent(ht.id, env),
    recent(at.id, env)
  ]);

  const hr = teamRates(hf, ht.id);
  const ar = teamRates(af, at.id);

  if (hr.n < 3 || ar.n < 3) {
    throw new Error(
      "Insufficient recent completed matches for a responsible estimate."
    );
  }

  // Basic independent Poisson baseline.
  // This is not yet league-adjusted, calibrated or backtested.
  const homeLambda = Math.max(
    0.15,
    Math.min(4, ((hr.gf + ar.ga) / 2) * 1.08)
  );

  const awayLambda = Math.max(
    0.15,
    Math.min(4, ((ar.gf + hr.ga) / 2) * 0.92)
  );

  return json({
    fixture: {
      home: ht.name,
      away: at.name
    },
    sample: {
      home: hr.n,
      away: ar.n
    },
    expectedGoals: {
      home: +homeLambda.toFixed(2),
      away: +awayLambda.toFixed(2)
    },
    probabilities: scoreModel(homeLambda, awayLambda),
    model: "Independent Poisson baseline (recent 10 completed fixtures where available)",
    disclaimer:
      "Estimates are not guarantees. This baseline is not yet calibrated or backtested and excludes injuries, lineups, xG, venue-specific form and market odds."
  }, 200, origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "*";

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors(origin) });
    }

    const url = new URL(request.url);

    try {
      if (url.pathname === "/api/health") {
        return json({
          ok: true,
          service: "Match IQ API",
          provider: env.APISPORTS_KEY ? "configured" : "missing API key"
        }, 200, origin);
      }

      if (url.pathname === "/api/live") {
        const d = await provider("/fixtures?live=all", env);
        return json(d, 200, origin);
      }

      if (url.pathname === "/api/analyze") {
        return await analyze(url, env, origin);
      }

      return json({ error: "Not found" }, 404, origin);

    } catch (e) {
      return json({
        error: e.message || "Unexpected server error"
      }, 502, origin);
    }
  }
};
