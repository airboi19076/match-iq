const PITCH_API = "https://api.pitchapi.dev/v1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json"
    }
  });
}

async function pitch(path, env) {
  if (!env.PITCHAPI_KEY) {
    throw new Error("PitchAPI key is not configured in Cloudflare secrets.");
  }

  const response = await fetch(`${PITCH_API}${path}`, {
    headers: {
      "X-API-KEY": env.PITCHAPI_KEY
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.message ||
      data.error ||
      `PitchAPI returned ${response.status}`
    );
  }

  return data;
}

function getArray(data) {
  if (Array.isArray(data)) return data;

  for (const key of ["response", "data", "matches", "leagues"]) {
    if (Array.isArray(data?.[key])) return data[key];
  }

  return [];
}

function leagueName(item) {
  return item?.name ||
    item?.league?.name ||
    item?.competition?.name ||
    "";
}

function countryName(item) {
  return item?.country?.name ||
    item?.country ||
    "";
}

function teamName(team) {
  if (typeof team === "string") return team;

  return team?.name ||
    team?.team?.name ||
    "";
}

function team(match, side) {
  return teamName(
    match?.teams?.[side] ||
    match?.[side] ||
    match?.[side + "Team"] ||
    match?.participants?.[side === "home" ? 0 : 1]
  );
}

function finished(match) {
  const status = String(
    match?.fixture?.status?.short ||
    match?.status?.short ||
    match?.status ||
    ""
  ).toUpperCase();

  return [
    "FT",
    "AET",
    "PEN",
    "FINISHED",
    "COMPLETED"
  ].includes(status);
}

function goals(match, side) {
  const value =
    match?.goals?.[side] ??
    match?.score?.fullTime?.[side] ??
    match?.score?.[side] ??
    match?.[side + "Score"];

  const number = Number(value);

  return Number.isFinite(number)
    ? number
    : null;
}

function average(values) {
  return values.length
    ? values.reduce((a, b) => a + b, 0) / values.length
    : 0;
}

function poisson(lambda, goals) {
  let factorial = 1;

  for (let i = 2; i <= goals; i++) {
    factorial *= i;
  }

  return Math.exp(-lambda) *
    Math.pow(lambda, goals) /
    factorial;
}

function percentage(value) {
  return Math.round(value * 1000) / 10;
}

async function findLeague(name, country, env) {
  const leagues = getArray(
    await pitch("/leagues", env)
  );

  const wantedName = name.toLowerCase();
  const wantedCountry = country.toLowerCase();

  let found = leagues.filter(item =>
    leagueName(item).toLowerCase() === wantedName
  );

  if (wantedCountry) {
    found = found.filter(item =>
      countryName(item).toLowerCase() === wantedCountry
    );
  }

  if (!found.length && name) {
    found = leagues.filter(item =>
      leagueName(item).toLowerCase().includes(wantedName)
    );

    if (wantedCountry) {
      found = found.filter(item =>
        countryName(item).toLowerCase().includes(wantedCountry)
      );
    }
  }

  return found[0] || null;
}

async function getLeagueMatches(league, season, env) {
  const id = league?.id ||
    league?.league?.id;

  if (!id) {
    throw new Error(
      "Competition did not include a usable league ID."
    );
  }

  let path =
    `/leagues/${encodeURIComponent(id)}/matches?status=played`;

  if (season) {
    path += `&season=${encodeURIComponent(season)}`;
  }

  return getArray(await pitch(path, env));
}

function teamRates(matches, teamNameValue) {
  const target = teamNameValue.toLowerCase();

  const relevant = matches.filter(match => {
    const home = team(match, "home").toLowerCase();
    const away = team(match, "away").toLowerCase();

    return finished(match) &&
      (home === target || away === target);
  }).slice(-10);

  const scored = [];
  const conceded = [];

  for (const match of relevant) {
    const isHome =
      team(match, "home").toLowerCase() === target;

    const ownGoals = goals(
      match,
      isHome ? "home" : "away"
    );

    const opponentGoals = goals(
      match,
      isHome ? "away" : "home"
    );

    if (ownGoals !== null && opponentGoals !== null) {
      scored.push(ownGoals);
      conceded.push(opponentGoals);
    }
  }

  return {
    games: scored.length,
    scored: average(scored),
    conceded: average(conceded)
  };
}

/*
 * Statistical market calculations.
 * These are model estimates from historical match data.
 * They are NOT live bookmaker odds.
 */

function calculateMarkets(homeLambda, awayLambda) {
  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let btts = 0;

  const totals = {};

  const goalLines = [
    0.5,
    1.5,
    2.5,
    3.5,
    4.5
  ];

  for (let h = 0; h <= 10; h++) {
    for (let a = 0; a <= 10; a++) {
      const probability =
        poisson(homeLambda, h) *
        poisson(awayLambda, a);

      if (h > a) {
        homeWin += probability;
      } else if (h === a) {
        draw += probability;
      } else {
        awayWin += probability;
      }

      if (h > 0 && a > 0) {
        btts += probability;
      }

      for (const line of goalLines) {
        totals[line] = totals[line] || 0;

        if (h + a > line) {
          totals[line] += probability;
        }
      }
    }
  }

  const markets = [
    {
      market: "Home win",
      probability: percentage(homeWin)
    },
    {
      market: "Draw",
      probability: percentage(draw)
    },
    {
      market: "Away win",
      probability: percentage(awayWin)
    },
    {
      market: "Double chance: Home or Draw",
      probability: percentage(homeWin + draw)
    },
    {
      market: "Double chance: Away or Draw",
      probability: percentage(awayWin + draw)
    },
    {
      market: "Double chance: Home or Away",
      probability: percentage(homeWin + awayWin)
    },
    {
      market: "Both teams to score — Yes",
      probability: percentage(btts)
    },
    {
      market: "Both teams to score — No",
      probability: percentage(1 - btts)
    }
  ];

  for (const line of goalLines) {
    markets.push({
      market: `Over ${line} goals`,
      probability: percentage(totals[line])
    });

    markets.push({
      market: `Under ${line} goals`,
      probability: percentage(1 - totals[line])
    });
  }

  return markets.sort(
    (a, b) => b.probability - a.probability
  );
}

async function analyseFixture(fixture, options, env) {
  const home = String(fixture.home || "").trim();
  const away = String(fixture.away || "").trim();

  if (!home || !away) {
    return {
      fixture: `${home} vs ${away}`,
      error: "Fixture is missing a home or away team.",
      bestMarket: null,
      markets: []
    };
  }

  if (!options.league) {
    return {
      home,
      away,
      fixture: `${home} vs ${away}`,
      error: "Competition is not known. Enter the competition above to analyse this fixture.",
      bestMarket: null,
      markets: []
    };
  }

  const league = await findLeague(
    options.league,
    options.country,
    env
  );

  if (!league) {
    return {
      home,
      away,
      fixture: `${home} vs ${away}`,
      error: `Could not match competition: ${options.league}`,
      bestMarket: null,
      markets: []
    };
  }

  const matches = await getLeagueMatches(
    league,
    options.season,
    env
  );

  const homeRates = teamRates(matches, home);
  const awayRates = teamRates(matches, away);

  if (homeRates.games < 3 || awayRates.games < 3) {
    return {
      home,
      away,
      fixture: `${home} vs ${away}`,
      error: "Insufficient completed match history. At least three usable matches per team are required.",
      bestMarket: null,
      markets: []
    };
  }

  const played = matches.filter(finished);

  const leagueHomeAverage =
    average(
      played
        .map(match => goals(match, "home"))
        .filter(value => value !== null)
    ) || 1.35;

  const leagueAwayAverage =
    average(
      played
        .map(match => goals(match, "away"))
        .filter(value => value !== null)
    ) || 1.10;

  const homeAttack =
    homeRates.scored / leagueHomeAverage;

  const homeDefence =
    homeRates.conceded / leagueAwayAverage;

  const awayAttack =
    awayRates.scored / leagueAwayAverage;

  const awayDefence =
    awayRates.conceded / leagueHomeAverage;

  const homeLambda = Math.max(
    0.15,
    Math.min(
      4,
      leagueHomeAverage *
      homeAttack *
      awayDefence
    )
  );

  const awayLambda = Math.max(
    0.15,
    Math.min(
      4,
      leagueAwayAverage *
      awayAttack *
      homeDefence
    )
  );

  const markets = calculateMarkets(
    homeLambda,
    awayLambda
  );

  const candidate = markets[0];

  /*
   * A market is displayed as a selection only if
   * the model estimates at least 65%.
   * This does not mean it is guaranteed.
   */

  const bestMarket =
    candidate && candidate.probability >= 65
      ? candidate
      : null;

  return {
    home,
    away,
    fixture: `${home} vs ${away}`,
    league: leagueName(league),

    sample: {
      home: homeRates.games,
      away: awayRates.games
    },

    expectedGoals: {
      home: Number(homeLambda.toFixed(2)),
      away: Number(awayLambda.toFixed(2))
    },

    markets,
    bestMarket,

    message: bestMarket
      ? "Highest-probability model market based on available league results."
      : "No market met Match IQ's 65% confidence display threshold."
  };
}

/*
 * Batch endpoint:
 * Receives only the fixtures extracted from the screenshot.
 * It does not search for or add unrelated fixtures.
 */

async function batchAnalysis(request, env) {
  let body;

  try {
    body = await request.json();
  } catch {
    return json({
      error: "Invalid JSON body."
    }, 400);
  }

  const fixtures = Array.isArray(body.fixtures)
    ? body.fixtures
    : [];

  if (!fixtures.length) {
    return json({
      error: "No screenshot fixtures were supplied."
    }, 400);
  }

  if (fixtures.length > 30) {
    return json({
      error: "A maximum of 30 fixtures can be analysed per screenshot."
    }, 400);
  }

  const options = {
    league: String(body.league || "").trim(),
    country: String(body.country || "").trim(),
    season: String(body.season || "").trim()
  };

  const results = [];

  for (const fixture of fixtures) {
    try {
      const result = await analyseFixture(
        fixture,
        options,
        env
      );

      results.push(result);
    } catch (error) {
      results.push({
        home: fixture.home,
        away: fixture.away,
        fixture: `${fixture.home} vs ${fixture.away}`,
        error: error.message,
        bestMarket: null,
        markets: []
      });
    }
  }

  return json({
    success: true,
    count: results.length,
    results,

    oddsProvider: "Not connected",

    disclaimer:
      "Markets shown are statistical probability estimates derived from PitchAPI historical match results. No bookmaker odds feed is connected, and no outcome is guaranteed."
  });
}

async function singleAnalysis(url, env) {
  const fixture = {
    home: url.searchParams.get("home"),
    away: url.searchParams.get("away")
  };

  const options = {
    league: url.searchParams.get("league") || "",
    country: url.searchParams.get("country") || "",
    season: url.searchParams.get("season") || ""
  };

  const result = await analyseFixture(
    fixture,
    options,
    env
  );

  if (result.error) {
    return json({
      error: result.error
    }, 422);
  }

  return json({
    success: true,
    ...result,

    dataProvider: "PitchAPI",

    predictions: Object.fromEntries(
      result.markets.map(item => [
        item.market,
        item.probability
      ])
    ),

    disclaimer:
      "Statistical estimates only; not guaranteed outcomes."
  });
}

function validOdds(value) {
  const number = Number(value);

  return Number.isFinite(number) && number > 1
    ? number
    : null;
}

async function virtualReview(request) {
  let body;

  try {
    body = await request.json();
  } catch {
    return json({
      error: "Invalid JSON body."
    }, 400);
  }

  const home = String(body.home || "").trim();
  const away = String(body.away || "").trim();

  if (!home || !away) {
    return json({
      error: "Both participants are required."
    }, 400);
  }

  const values = {
    Home: validOdds(body.odds?.home),
    Draw: validOdds(body.odds?.draw),
    Away: validOdds(body.odds?.away)
  };

  const rows = Object.entries(values)
    .filter(([, value]) => value !== null);

  const total = rows.reduce(
    (sum, [, value]) => sum + 1 / value,
    0
  );

  const impliedProbabilities = rows.length
    ? Object.fromEntries(
        rows.map(([name, value]) => [
          name,
          percentage((1 / value) / total)
        ])
      )
    : null;

  return json({
    success: true,
    fixture: `${home} vs ${away}`,
    provider: String(body.provider || "Other"),
    impliedProbabilities,

    message: rows.length
      ? "Normalised implied probabilities calculated from the odds you entered."
      : "No valid odds supplied.",

    disclaimer:
      "This is not a live provider connection or an independent prediction."
  });
}

async function handle(request, env, url) {
  if (
    url.pathname === "/api/health" &&
    request.method === "GET"
  ) {
    return json({
      service: "Match IQ API",
      status: "running",

      pitchApi: env.PITCHAPI_KEY
        ? "configured"
        : "missing secret",

      oddsProvider:
        "Not connected — PitchAPI does not provide bookmaker odds",

      predictionEngine:
        "Poisson model using PitchAPI historical match results",

      endpoints: [
        "/api/health",
        "/api/leagues",
        "/api/analyze",
        "/api/analyze/batch",
        "/api/virtual/review"
      ]
    });
  }

  if (
    url.pathname === "/api/leagues" &&
    request.method === "GET"
  ) {
    const data = getArray(
      await pitch("/leagues", env)
    );

    const search = (
      url.searchParams.get("search") || ""
    ).toLowerCase();

    const leagues = search
      ? data.filter(item =>
          `${leagueName(item)} ${countryName(item)}`
            .toLowerCase()
            .includes(search)
        )
      : data;

    return json({
      success: true,
      leagues
    });
  }

  if (
    url.pathname === "/api/analyze" &&
    request.method === "GET"
  ) {
    return singleAnalysis(url, env);
  }

  if (
    url.pathname === "/api/analyze/batch" &&
    request.method === "POST"
  ) {
    return batchAnalysis(request, env);
  }

  if (
    url.pathname === "/api/virtual/review" &&
    request.method === "POST"
  ) {
    return virtualReview(request);
  }

  if (url.pathname === "/api/live") {
    return json({
      error:
        "Live scores are not enabled. A live-score provider must be connected first."
    }, 501);
  }

  return json({
    error: "API endpoint not found."
  }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders
      });
    }

    if (url.pathname.startsWith("/api/")) {
      try {
        return await handle(request, env, url);
      } catch (error) {
        return json({
          error:
            error.message ||
            "Internal server error."
        }, 500);
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return json({
      error: "Website assets binding is unavailable."
    }, 500);
  }
};
