
const PITCH_API = "https://api.pitchapi.dev/v1";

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

async function pitch(path, env) {
  if (!env.PITCHAPI_KEY) {
    throw new Error("Missing PITCHAPI_KEY Worker secret.");
  }

  const response = await fetch(PITCH_API + path, {
    headers: {
      "X-API-KEY": env.PITCHAPI_KEY,
      "Accept": "application/json"
    }
  });

  let body;

  try {
    body = await response.json();
  } catch {
    throw new Error("PitchAPI returned an invalid JSON response.");
  }

  if (!response.ok || body.error) {
    const message =
      body.error?.message ||
      body.error?.code ||
      JSON.stringify(body.error || body).slice(0, 400);

    throw new Error("PitchAPI error: " + message);
  }

  return body.data;
}

function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function getArray(data, keys) {
  if (Array.isArray(data)) return data;

  for (const key of keys) {
    if (Array.isArray(data?.[key])) {
      return data[key];
    }
  }

  return [];
}

function getTeam(match, side) {
  return match?.[side + "_team"] ||
    match?.teams?.[side] ||
    match?.[side] ||
    null;
}

function getTeamName(match, side) {
  const team = getTeam(match, side);

  if (typeof team === "string") return team;

  return team?.name || team?.team_name || "";
}

function isFinished(match) {
  const status = String(
    match?.status?.short ||
    match?.status?.type ||
    match?.status ||
    ""
  ).toLowerCase();

  return [
    "finished",
    "played",
    "ft",
    "aet",
    "pen",
    "after_extra_time",
    "after_penalties"
  ].includes(status);
}

function getGoals(match, side) {
  const value = side === "home"
    ? match?.score_home ?? match?.goals?.home
    : match?.score_away ?? match?.goals?.away;

  return value === null || value === undefined
    ? NaN
    : Number(value);
}

function average(values) {
  const valid = values.filter(Number.isFinite);

  return valid.length
    ? valid.reduce((a, b) => a + b, 0) / valid.length
    : 0;
}

function poisson(k, lambda) {
  let probability = Math.exp(-lambda);

  for (let i = 1; i <= k; i++) {
    probability *= lambda / i;
  }

  return probability;
}

function roundPct(value) {
  return Math.round(value * 1000) / 10;
}

function scoreModel(homeLambda, awayLambda) {
  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over15 = 0;
  let over25 = 0;
  let over35 = 0;
  let under25 = 0;
  let btts = 0;

  for (let home = 0; home <= 10; home++) {
    for (let away = 0; away <= 10; away++) {
      const probability =
        poisson(home, homeLambda) *
        poisson(away, awayLambda);

      if (home > away) homeWin += probability;
      else if (home === away) draw += probability;
      else awayWin += probability;

      if (home + away >= 2) over15 += probability;
      if (home + away >= 3) over25 += probability;
      if (home + away >= 4) over35 += probability;
      if (home + away < 3) under25 += probability;

      if (home > 0 && away > 0) btts += probability;
    }
  }

  return {
    homeWin: roundPct(homeWin),
    draw: roundPct(draw),
    awayWin: roundPct(awayWin),
    over15: roundPct(over15),
    over25: roundPct(over25),
    over35: roundPct(over35),
    under25: roundPct(under25),
    btts: roundPct(btts)
  };
}

async function getLeagues(env) {
  const data = await pitch("/leagues", env);
  return getArray(data, ["leagues"]);
}

async function findLeague(name, country, env) {
  const leagues = await getLeagues(env);
  const wanted = normalize(name);
  const wantedCountry = normalize(country);

  let matches = leagues.filter(league =>
    normalize(league.name) === wanted
  );

  if (wantedCountry) {
    matches = matches.filter(league =>
      normalize(league.country) === wantedCountry
    );
  }

  if (!matches.length) {
    throw new Error(
      "League not found. Check the league name and available competitions using /api/leagues."
    );
  }

  if (matches.length > 1) {
    throw new Error(
      "More than one league has that name. Add the country parameter to identify the correct competition."
    );
  }

  return matches[0];
}

async function getLeagueMatches(league, season, env) {
  let path =
    "/leagues/" + encodeURIComponent(league.id) + "/matches";

  const params = new URLSearchParams();
  params.set("status", "played");

  if (season) {
    params.set("season", season);
  }

  path += "?" + params.toString();

  const data = await pitch(path, env);
  return getArray(data, ["matches"]);
}

function teamRates(matches, teamName) {
  const wanted = normalize(teamName);

  const appearances = matches.filter(match => {
    const home = normalize(getTeamName(match, "home"));
    const away = normalize(getTeamName(match, "away"));

    return home === wanted || away === wanted;
  });

  const completed = appearances
    .filter(match => {
      const homeGoals = getGoals(match, "home");
      const awayGoals = getGoals(match, "away");

      return isFinished(match) &&
        Number.isFinite(homeGoals) &&
        Number.isFinite(awayGoals);
    })
    .sort((a, b) => {
      const dateA = Date.parse(
        a.time_utc || a.date || a.kickoff || ""
      ) || 0;

      const dateB = Date.parse(
        b.time_utc || b.date || b.kickoff || ""
      ) || 0;

      return dateB - dateA;
    })
    .slice(0, 10);

  const scored = [];
  const conceded = [];

  for (const match of completed) {
    const isHome =
      normalize(getTeamName(match, "home")) === wanted;

    const goalsFor = getGoals(match, isHome ? "home" : "away");
    const goalsAgainst = getGoals(match, isHome ? "away" : "home");

    scored.push(goalsFor);
    conceded.push(goalsAgainst);
  }

  return {
    gf: average(scored),
    ga: average(conceded),
    n: completed.length
  };
}

async function analyze(url, env, origin) {
  const homeName = url.searchParams.get("home")?.trim();
  const awayName = url.searchParams.get("away")?.trim();
  const leagueName = url.searchParams.get("league")?.trim();
  const country = url.searchParams.get("country")?.trim() || "";
  const season = url.searchParams.get("season")?.trim() || "";

  if (!homeName || !awayName || !leagueName) {
    return json({
      error: "Provide home, away and league parameters.",
      example:
        "/api/analyze?home=Arsenal&away=Chelsea&league=Premier%20League&country=England"
    }, 400, origin);
  }

  if (normalize(homeName) === normalize(awayName)) {
    return json({
      error: "Home and away teams must be different."
    }, 400, origin);
  }

  const league = await findLeague(leagueName, country, env);
  const matches = await getLeagueMatches(league, season, env);

  if (!matches.length) {
    throw new Error(
      "No completed matches were returned for this league and season."
    );
  }

  const homeExists = matches.some(match =>
    normalize(getTeamName(match, "home")) === normalize(homeName) ||
    normalize(getTeamName(match, "away")) === normalize(homeName)
  );

  const awayExists = matches.some(match =>
    normalize(getTeamName(match, "home")) === normalize(awayName) ||
    normalize(getTeamName(match, "away")) === normalize(awayName)
  );

  if (!homeExists || !awayExists) {
    throw new Error(
      "One or both teams were not found in this league's available match data. Check the team names and league."
    );
  }

  const homeRates = teamRates(matches, homeName);
  const awayRates = teamRates(matches, awayName);

  if (homeRates.n < 3 || awayRates.n < 3) {
    throw new Error(
      "Insufficient completed league matches. At least 3 recent matches per team are required."
    );
  }

  const homeLambda = Math.max(
    0.15,
    Math.min(4,
      ((homeRates.gf + awayRates.ga) / 2) * 1.08
    )
  );

  const awayLambda = Math.max(
    0.15,
    Math.min(4,
      ((awayRates.gf + homeRates.ga) / 2) * 0.92
    )
  );

  return json({
    fixture: {
      home: homeName,
      away: awayName,
      league: league.name,
      country: league.country || null
    },
    sample: {
      home: homeRates.n,
      away: awayRates.n
    },
    teamRates: {
      home: {
        averageGoalsScored: +homeRates.gf.toFixed(2),
        averageGoalsConceded: +homeRates.ga.toFixed(2)
      },
      away: {
        averageGoalsScored: +awayRates.gf.toFixed(2),
        averageGoalsConceded: +awayRates.ga.toFixed(2)
      }
    },
    expectedGoals: {
      home: +homeLambda.toFixed(2),
      away: +awayLambda.toFixed(2)
    },
    probabilities: scoreModel(homeLambda, awayLambda),
    model: "Match IQ Poisson baseline using up to 10 recent completed matches per team in the selected league",
    dataProvider: "PitchAPI",
    disclaimer:
      "These are statistical estimates, not guarantees. This initial model is not yet calibrated or backtested. It uses league-specific goal averages and does not yet account for injuries, confirmed lineups, venue-specific form, xG trends or betting odds."
  }, 200, origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "*";

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: cors(origin)
      });
    }

    const url = new URL(request.url);

    // Serve the real Match IQ website and its static files.
    // Cloudflare serves the root index.html through this binding.
    if (!url.pathname.startsWith("/api/")) {
      if (!env.ASSETS) {
        return json({
          error: "Website assets are not configured.",
          instruction: "Check the [assets] configuration in wrangler.toml."
        }, 500, origin);
      }

      return env.ASSETS.fetch(request);
    }

    if (request.method !== "GET") {
      return json({
        error: "Only GET requests are supported."
      }, 405, origin);
    }

    try {
      if (url.pathname === "/api/health") {
        return json({
          ok: true,
          service: "Match IQ API",
          provider: env.PITCHAPI_KEY
            ? "PitchAPI configured"
            : "Missing PITCHAPI_KEY",
          predictionEngine: "Poisson baseline",
          website: "Static assets enabled"
        }, 200, origin);
      }

      if (url.pathname === "/api/leagues") {
        const leagues = await getLeagues(env);
        const search = normalize(
          url.searchParams.get("search") || ""
        );

        const filtered = search
          ? leagues.filter(league =>
              normalize(league.name).includes(search) ||
              normalize(league.country).includes(search)
            )
          : leagues;

        return json({
          count: filtered.length,
          leagues: filtered.map(league => ({
            id: league.id,
            name: league.name,
            country: league.country,
            seasons: league.seasons || []
          }))
        }, 200, origin);
      }

      if (url.pathname === "/api/analyze") {
        return await analyze(url, env, origin);
      }

      if (url.pathname === "/api/live") {
        return json({
          error: "Live scores are temporarily disabled while Match IQ prediction development is in progress."
        }, 501, origin);
      }

      return json({
        error: "API endpoint not found."
      }, 404, origin);

    } catch (error) {
      return json({
        error: error.message || "Unexpected server error"
      }, 502, origin);
    }
  }
};
