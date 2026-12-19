
const PITCH_API = "https://api.pitchapi.dev/v1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

async function pitch(path, env) {
  if (!env.PITCHAPI_KEY) {
    throw new Error("PitchAPI key is not configured in Cloudflare secrets.");
  }

  const response = await fetch(`${PITCH_API}${path}`, {
    headers: { "X-API-KEY": env.PITCHAPI_KEY }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || data.error || `PitchAPI returned ${response.status}`);
  }

  return data;
}

function getArray(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.response)) return data.response;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.matches)) return data.matches;
  if (Array.isArray(data?.leagues)) return data.leagues;
  return [];
}

function getLeagueName(item) {
  return item?.name || item?.league?.name || item?.competition?.name || "";
}

function getCountry(item) {
  return item?.country?.name || item?.country || "";
}

function getTeamName(team) {
  if (typeof team === "string") return team;
  return team?.name || team?.team?.name || "";
}

function getTeam(match, side) {
  return getTeamName(
    match?.teams?.[side] ||
    match?.[side] ||
    match?.[side + "Team"] ||
    match?.participants?.[side === "home" ? 0 : 1]
  );
}

function isFinished(match) {
  const status = String(
    match?.fixture?.status?.short ||
    match?.status?.short ||
    match?.status ||
    ""
  ).toUpperCase();

  return ["FT", "AET", "PEN", "FINISHED", "COMPLETED"].includes(status);
}

function getGoals(match, side) {
  const value = match?.goals?.[side] ??
    match?.score?.fullTime?.[side] ??
    match?.score?.[side] ??
    match?.[side + "Score"];

  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function average(values) {
  return values.length ? values.reduce((a,b) => a+b,0) / values.length : 0;
}

function poisson(lambda, goals) {
  let factorial = 1;
  for (let i = 2; i <= goals; i++) factorial *= i;
  return Math.exp(-lambda) * Math.pow(lambda, goals) / factorial;
}

function roundPct(value) {
  return Math.round(value * 1000) / 10;
}

function scoreModel(homeLambda, awayLambda) {
  let home = 0, draw = 0, away = 0, over25 = 0, btts = 0;

  for (let h = 0; h <= 8; h++) {
    for (let a = 0; a <= 8; a++) {
      const probability = poisson(homeLambda,h) * poisson(awayLambda,a);

      if (h > a) home += probability;
      else if (h === a) draw += probability;
      else away += probability;

      if (h + a > 2) over25 += probability;
      if (h > 0 && a > 0) btts += probability;
    }
  }

  return {
    homeWin: roundPct(home),
    draw: roundPct(draw),
    awayWin: roundPct(away),
    over25: roundPct(over25),
    under25: roundPct(1 - over25),
    bothTeamsToScore: roundPct(btts),
    homeExpectedGoals: Math.round(homeLambda * 100) / 100,
    awayExpectedGoals: Math.round(awayLambda * 100) / 100
  };
}

async function findLeague(name, country, env) {
  const data = await pitch("/leagues", env);
  const leagues = getArray(data);
  const wanted = name.toLowerCase();
  const wantedCountry = country.toLowerCase();

  let matches = leagues.filter(item =>
    getLeagueName(item).toLowerCase() === wanted
  );

  if (wantedCountry) {
    matches = matches.filter(item =>
      getCountry(item).toLowerCase() === wantedCountry
    );
  }

  return matches[0] || null;
}

async function getLeagueMatches(league, season, env) {
  const id = league?.id || league?.league?.id;
  if (!id) throw new Error("The selected league did not include a usable league ID.");

  let path = `/leagues/${encodeURIComponent(id)}/matches?status=played`;
  if (season) path += `&season=${encodeURIComponent(season)}`;

  const data = await pitch(path, env);
  return getArray(data);
}

function teamRates(matches, teamName) {
  const name = teamName.toLowerCase();
  const relevant = matches.filter(match => {
    const home = getTeam(match,"home").toLowerCase();
    const away = getTeam(match,"away").toLowerCase();
    return home === name || away === name;
  }).filter(match => isFinished(match));

  const recent = relevant.slice(-10);
  const scored = [], conceded = [];

  for (const match of recent) {
    const home = getTeam(match,"home").toLowerCase();
    const isHome = home === name;
    const own = getGoals(match,isHome ? "home" : "away");
    const opponent = getGoals(match,isHome ? "away" : "home");

    if (own !== null && opponent !== null) {
      scored.push(own);
      conceded.push(opponent);
    }
  }

  return {
    games: scored.length,
    scored: average(scored),
    conceded: average(conceded)
  };
}

async function analyzeRealFootball(url, env) {
  const home = (url.searchParams.get("home") || "").trim();
  const away = (url.searchParams.get("away") || "").trim();
  const leagueName = (url.searchParams.get("league") || "").trim();
  const country = (url.searchParams.get("country") || "").trim();
  const season = (url.searchParams.get("season") || "").trim();

  if (!home || !away || !leagueName) {
    return json({ error: "Home team, away team and league are required." },400);
  }

  const league = await findLeague(leagueName,country,env);
  if (!league) {
    return json({
      error: "The requested league could not be matched. Check the league name and country."
    },404);
  }

  const matches = await getLeagueMatches(league,season,env);
  const homeRates = teamRates(matches,home);
  const awayRates = teamRates(matches,away);

  if (homeRates.games < 3 || awayRates.games < 3) {
    return json({
      error: "There is not enough completed match data for both teams. At least three usable matches per team are required."
    },422);
  }

  const leagueHomeAverage = average(matches.filter(isFinished)
    .map(m => getGoals(m,"home")).filter(v => v !== null));
  const leagueAwayAverage = average(matches.filter(isFinished)
    .map(m => getGoals(m,"away")).filter(v => v !== null));

  const baseHome = leagueHomeAverage || 1.35;
  const baseAway = leagueAwayAverage || 1.10;

  const homeAttack = homeRates.scored / baseHome;
  const homeDefence = homeRates.conceded / baseAway;
  const awayAttack = awayRates.scored / baseAway;
  const awayDefence = awayRates.conceded / baseHome;

  const homeLambda = Math.max(0.15,Math.min(4,baseHome * homeAttack * awayDefence));
  const awayLambda = Math.max(0.15,Math.min(4,baseAway * awayAttack * homeDefence));

  return json({
    success:true,
    message:"A statistical estimate was calculated from available completed league matches.",
    fixture:`${home} vs ${away}`,
    league:getLeagueName(league),
    country:getCountry(league),
    dataProvider:"PitchAPI",
    sample:{
      homeTeamMatches:homeRates.games,
      awayTeamMatches:awayRates.games
    },
    predictions:scoreModel(homeLambda,awayLambda),
    disclaimer:"These are statistical estimates, not guaranteed outcomes. Team availability, lineups, injuries and other factors may not be included."
  });
}

function validOdds(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 1 ? n : null;
}

async function virtualReview(request) {
  let body;
  try { body = await request.json(); }
  catch { return json({error:"Invalid JSON body."},400); }

  const home = String(body.home || "").trim();
  const away = String(body.away || "").trim();
  const provider = String(body.provider || "Other / unknown").trim();

  if (!home || !away) return json({error:"Both participants are required."},400);

  const odds = {
    Home:validOdds(body.odds?.home),
    Draw:validOdds(body.odds?.draw),
    Away:validOdds(body.odds?.away)
  };

  const available = Object.entries(odds).filter(([,v]) => v !== null);
  let impliedProbabilities = null;

  if (available.length) {
    const raw = available.map(([name,value]) => [name,1/value]);
    const total = raw.reduce((sum,item) => sum + item[1],0);
    impliedProbabilities = Object.fromEntries(
      raw.map(([name,value]) => [name,Math.round(value/total*1000)/10])
    );
  }

  return json({
    success:true,
    fixture:`${home} vs ${away}`,
    provider,
    impliedProbabilities,
    message:available.length
      ? "These percentages are normalised implied probabilities from the odds you supplied. They are not an independent prediction or proof of a provider connection."
      : "No valid odds were supplied. There is not enough verified evidence to rank an outcome.",
    disclaimer:"Virtual football may use random-number generation. Past results and participant names do not reliably predict future results. No live bookmaker feed was queried."
  });
}

async function handleApi(request, env, url) {
  if (url.pathname === "/api/health" && request.method === "GET") {
    return json({
      service:"Match IQ API",
      status:"running",
      pitchApi:env.PITCHAPI_KEY ? "configured" : "missing secret",
      database: "not connected by this Worker version",
      predictionEngine:"Poisson statistical baseline",
      endpoints:[
        "/api/health",
        "/api/leagues",
        "/api/analyze?home=Arsenal&away=Chelsea&league=Premier%20League&country=England",
        "/api/virtual/review"
      ]
    });
  }

  if (url.pathname === "/api/leagues" && request.method === "GET") {
    const data = await pitch("/leagues",env);
    const search = (url.searchParams.get("search") || "").toLowerCase();
    let leagues = getArray(data);

    if (search) {
      leagues = leagues.filter(item =>
        `${getLeagueName(item)} ${getCountry(item)}`.toLowerCase().includes(search)
      );
    }

    return json({success:true,leagues});
  }

  if (url.pathname === "/api/analyze" && request.method === "GET") {
    return analyzeRealFootball(url,env);
  }

  if (url.pathname === "/api/virtual/review" && request.method === "POST") {
    return virtualReview(request);
  }

  if (url.pathname === "/api/live") {
    return json({
      error:"Live scores are not enabled. A live-score provider must be connected first."
    },501);
  }

  return json({error:"API endpoint not found."},404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null,{status:204,headers:corsHeaders});
    }

    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request,env,url);
      } catch (error) {
        return json({error:error.message || "Internal server error."},500);
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return json({error:"Website assets binding is unavailable."},500);
  }
};
