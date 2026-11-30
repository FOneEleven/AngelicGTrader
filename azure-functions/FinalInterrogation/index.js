const { app } = require('@azure/functions');

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const MODEL = process.env.OPENAI_MODEL || 'gpt-6.2-astra';
const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const NBA_ATHLETE_STATS_CACHE = new Map();
const MLB_SCHEDULE_URL = 'https://statsapi.mlb.com/api/v1/schedule';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['KEEP', 'REJECT', 'REVIEW'] },
    probabilityYes: { type: 'number' },
    baseProbabilityYes: { type: 'number' },
    motivationAdjustmentPoints: { type: 'number' },
    motivationAssessment: { type: 'string' },
    slowPaceExplanation: { type: 'string' },
    teamPercentile: { type: ['number', 'null'] },
    teamPercentileRationale: { type: 'string' },
    opponentPercentile: { type: ['number', 'null'] },
    opponentPercentileRationale: { type: 'string' },
    startingQbAvailable: { type: ['boolean', 'null'] },
    startingQbRationale: { type: 'string' },
    defensiveAssessment: { type: 'string' },
    defensiveInjuries: { type: 'array', items: { type: 'string' } },
    offensiveAvailability: { type: 'string' },
    opposingOffenseAssessment: { type: 'string' },
    opposingOffenseInjuries: { type: 'array', items: { type: 'string' } },
    opposingOffenseAvailability: { type: 'string' },
    matchupGrade: { type: 'string', enum: ['A', 'B', 'C', 'D'] },
    closingTimeAssessment: { type: 'string' },
    fantasyUpsideAssessment: { type: 'string' },
    reasoning: { type: 'array', items: { type: 'string' } },
    advantages: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' } },
    missingData: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'verdict', 'probabilityYes', 'baseProbabilityYes',
    'motivationAdjustmentPoints', 'motivationAssessment', 'slowPaceExplanation',
    'teamPercentile', 'teamPercentileRationale',
    'opponentPercentile', 'opponentPercentileRationale',
    'startingQbAvailable', 'startingQbRationale',
    'defensiveAssessment', 'defensiveInjuries', 'offensiveAvailability',
    'opposingOffenseAssessment', 'opposingOffenseInjuries', 'opposingOffenseAvailability',
    'matchupGrade', 'closingTimeAssessment', 'fantasyUpsideAssessment',
    'reasoning', 'advantages', 'risks', 'missingData',
  ],
};

function getOutputText(response) {
  for (const item of response.output || []) {
    if (item.type !== 'message') continue;
    for (const content of item.content || []) {
      if (content.type === 'refusal') throw new Error('OpenAI refused final interrogation');
      if (content.type === 'output_text') return content.text;
    }
  }
  throw new Error('OpenAI returned no final interrogation text');
}

function normalizeName(value) {
  return String(value || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
}

function namesMatch(a, b) {
  const left = normalizeName(a);
  const right = normalizeName(b);
  return !!left && !!right && (left === right || left.includes(right) || right.includes(left));
}

function utcDate(date) {
  return date.toISOString().slice(0, 10);
}

function shiftDate(dateString, days) {
  const date = new Date(dateString + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return utcDate(date);
}

function scoreboardDateRanges(eventStart) {
  const today = utcDate(new Date());
  const ranges = [{ start: shiftDate(today, -3), end: shiftDate(today, 10) }];
  const hintMs = eventStart ? Date.parse(eventStart) : NaN;
  if (Number.isFinite(hintMs)) {
    const hintDate = utcDate(new Date(hintMs));
    const daysFromNow = Math.abs(hintMs - Date.now()) / 86400000;
    // A stale timestamp from a previous scan must not expand the search back
    // indefinitely. A nearby hint can add a second broad schedule window.
    if (daysFromNow <= 14 && !ranges.some((r) => hintDate >= r.start && hintDate <= r.end)) {
      ranges.push({ start: shiftDate(hintDate, -3), end: shiftDate(hintDate, 3) });
    }
  }
  return ranges;
}

async function fetchJson(url, timeoutMs = 12000) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error('Scoreboard HTTP ' + response.status);
  return response.json();
}

function espnLeaguePath(league) {
  if (league === 'NBA') return 'basketball/nba';
  if (league === 'NFL') return 'football/nfl';
  return null;
}

function espnCompetitorNames(competitor) {
  const team = competitor?.team || {};
  return [
    team.displayName, team.shortDisplayName, team.name,
    team.abbreviation, team.location, team.nickname,
    competitor?.displayName,
  ].filter(Boolean);
}

function classifyEspnStatus(event) {
  const type = event?.status?.type || {};
  const state = String(type.state || '').toLowerCase();
  const name = String(type.name || '').toLowerCase();
  const description = String(type.description || '').toLowerCase();

  if (type.completed === true || state === 'post' || name.includes('final') || description.includes('final')) return 'FINAL';
  if (state === 'in' || name.includes('progress') || name.includes('halftime') || name.includes('live')) return 'LIVE';
  if (state === 'pre' || name.includes('scheduled') || name.includes('pre')) return 'PRE';
  return 'UNKNOWN';
}

function normalizeEspnEvent(event, league) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];
  const home = competitors.find((item) => item.homeAway === 'home') || competitors[0];
  const away = competitors.find((item) => item.homeAway === 'away') || competitors[1];
  const status = event.status || competition?.status || {};
  return {
    source: 'ESPN',
    league,
    eventId: event.id || null,
    eventName: event.name || event.shortName || '',
    eventStartTime: event.date || null,
    status: classifyEspnStatus({ ...event, status }),
    statusName: status.type?.name || status.type?.description || '',
    statusDetail: status.type?.detail || status.type?.shortDetail || '',
    period: status.period ?? null,
    clock: status.displayClock || null,
    homeTeam: espnCompetitorNames(home),
    awayTeam: espnCompetitorNames(away),
    homeScore: home?.score ?? null,
    awayScore: away?.score ?? null,
    rawStatus: status.type || {},
  };
}

async function fetchEspnScoreboard(league, ranges) {
  const path = espnLeaguePath(league);
  if (!path) throw new Error('Unsupported ESPN league: ' + league);

  // ESPN's Site scoreboard API no longer accepts date ranges; it returns HTTP 400.
  // Fetch each calendar day separately, then merge and deduplicate by event ID.
  const dates = [...new Set(ranges.flatMap(({ start, end }) => {
    const days = [];
    for (let day = start; day <= end; day = shiftDate(day, 1)) days.push(day);
    return days;
  }))];

  const results = await Promise.allSettled(dates.map(async (date) => {
    const url = new URL(ESPN_BASE + '/' + path + '/scoreboard');
    url.searchParams.set('dates', date.replace(/-/g, ''));
    url.searchParams.set('limit', '1000');
    const data = await fetchJson(url.toString());
    return (data.events || []).map((event) => normalizeEspnEvent(event, league));
  }));

  const events = [];
  const failures = [];
  for (const result of results) {
    if (result.status === 'fulfilled') events.push(...result.value);
    else failures.push(result.reason?.message || 'ESPN request failed');
  }
  const unique = new Map(events.filter((event) => event.eventId).map((event) => [event.eventId, event]));
  if (!unique.size && failures.length === results.length) {
    throw new Error('ESPN scoreboard unavailable for ' + dates.length + ' daily requests: ' + failures.join('; '));
  }
  if (!unique.size && failures.length) {
    throw new Error('ESPN scoreboard returned no events; ' + failures.length + '/' + dates.length + ' daily requests failed: ' + failures.join('; '));
  }
  return [...unique.values()];
}

function classifyMlbStatus(game) {
  const abstract = String(game.status?.abstractGameState || '').toLowerCase();
  const detailed = String(game.status?.detailedState || '').toLowerCase();
  if (abstract === 'final' || detailed.includes('final') || detailed.includes('completed')) return 'FINAL';
  if (abstract === 'live' || detailed.includes('in progress') || detailed.includes('warmup')) return 'LIVE';
  if (detailed.includes('delayed') || abstract === 'preview' || detailed.includes('scheduled') || detailed.includes('pre-game')) return 'PRE';
  return 'UNKNOWN';
}

function normalizeMlbGame(game) {
  const home = game.teams?.home || {};
  const away = game.teams?.away || {};
  const linescore = game.linescore || {};
  return {
    source: 'MLB Stats API',
    league: 'MLB',
    eventId: String(game.gamePk || ''),
    eventName: (away.team?.name || '') + ' at ' + (home.team?.name || ''),
    eventStartTime: game.gameDate || null,
    status: classifyMlbStatus(game),
    statusName: game.status?.detailedState || '',
    statusDetail: game.status?.reason || '',
    period: linescore.currentInning ?? null,
    inningState: linescore.inningState || null,
    clock: null,
    homeTeam: [home.team?.name, home.team?.clubName, home.team?.teamName, home.team?.abbreviation].filter(Boolean),
    awayTeam: [away.team?.name, away.team?.clubName, away.team?.teamName, away.team?.abbreviation].filter(Boolean),
    homeScore: home.score ?? null,
    awayScore: away.score ?? null,
    outs: linescore.outs ?? null,
    balls: linescore.balls ?? null,
    strikes: linescore.strikes ?? null,
    rawStatus: game.status || {},
  };
}

async function fetchMlbScoreboard(ranges) {
  const results = await Promise.allSettled(ranges.map(async ({ start, end }) => {
    const url = new URL(MLB_SCHEDULE_URL);
    url.searchParams.set('sportId', '1');
    url.searchParams.set('startDate', start);
    url.searchParams.set('endDate', end);
    url.searchParams.set('hydrate', 'linescore');
    const data = await fetchJson(url.toString());
    return (data.dates || []).flatMap((entry) => (entry.games || []).map(normalizeMlbGame));
  }));
  const events = [];
  const failures = [];
  for (const result of results) {
    if (result.status === 'fulfilled') events.push(...result.value);
    else failures.push(result.reason?.message || 'MLB request failed');
  }
  const unique = new Map(events.filter((event) => event.eventId).map((event) => [event.eventId, event]));
  if (!unique.size && failures.length === results.length) throw new Error('MLB scoreboard unavailable: ' + failures.join('; '));
  return [...unique.values()];
}

function canonicalTeamName(value, league) {
  const normalized = normalizeName(value);
  if (String(league || '').toUpperCase() === 'NBA') {
    // Kalshi's abbreviated display label "Los Angeles C" represents the
    // Clippers (LAC); ESPN exposes the full franchise name.
    if (normalized === 'losangelesc' || normalized === 'lac') return 'losangelesclippers';
    if (normalized === 'losangelesl' || normalized === 'lal') return 'losangeleslakers';
  }
  return normalized;
}

function leagueNamesMatch(a, b, league) {
  const left = canonicalTeamName(a, league);
  const right = canonicalTeamName(b, league);
  return !!left && !!right && (left === right || left.includes(right) || right.includes(left));
}

function eventMatchesTeams(event, team, opponent, league) {
  const homeMatches = event.homeTeam.some((name) => leagueNamesMatch(name, team, league));
  const awayMatches = event.awayTeam.some((name) => leagueNamesMatch(name, team, league));
  if (!homeMatches && !awayMatches) return false;
  if (!opponent) return false;
  return homeMatches
    ? event.awayTeam.some((name) => leagueNamesMatch(name, opponent, league))
    : event.homeTeam.some((name) => leagueNamesMatch(name, opponent, league));
}

async function verifyLiveScoreboard({ league, team, opponent, eventStart }) {
  const normalizedLeague = String(league || '').toUpperCase();
  if (!['NBA', 'NFL', 'MLB'].includes(normalizedLeague)) {
    return { verified: false, status: 'UNKNOWN', reason: 'No supported live scoreboard is configured for league ' + normalizedLeague };
  }
  if (!team || !opponent) {
    return { verified: false, status: 'UNKNOWN', reason: 'Both team and opponent are required to identify the exact event.' };
  }

  const ranges = scoreboardDateRanges(eventStart);
  let events;
  try {
    events = normalizedLeague === 'MLB'
      ? await fetchMlbScoreboard(ranges)
      : await fetchEspnScoreboard(normalizedLeague, ranges);
  } catch (error) {
    return { verified: false, status: 'UNKNOWN', reason: error.message || 'Live scoreboard could not be reached.', checkedRanges: ranges };
  }

  const matches = events.filter((event) => eventMatchesTeams(event, team, opponent, normalizedLeague));
  if (!matches.length) {
    return {
      verified: false, status: 'UNKNOWN',
      reason: 'No exact team-versus-opponent event was found in the scoreboard search window.',
      checkedRanges: ranges, scoreboardEventsFound: events.length,
    };
  }

  if (matches.length > 1) {
    return {
      verified: false, status: 'UNKNOWN',
      reason: 'More than one event matched the exact team and opponent in the search window. Refusing to choose the wrong game.',
      checkedRanges: ranges,
      matches: matches.map((event) => ({
        eventId: event.eventId, eventName: event.eventName,
        eventStartTime: event.eventStartTime, status: event.status,
        homeTeam: event.homeTeam, awayTeam: event.awayTeam,
      })),
    };
  }

  return {
    verified: true,
    status: matches[0].status,
    event: matches[0],
    checkedRanges: ranges,
    checkedAt: new Date().toISOString(),
  };
}


const NFL_VENUE_COORDS=[['Arizona Cardinals',33.5276,-112.2626],['Atlanta Falcons',33.7554,-84.4008],['Baltimore Ravens',39.278,-76.6227],['Buffalo Bills',42.7738,-78.787],['Carolina Panthers',35.2258,-80.8528],['Chicago Bears',41.8623,-87.6167],['Cincinnati Bengals',39.0954,-84.516],['Cleveland Browns',41.5061,-81.6995],['Dallas Cowboys',32.7473,-97.0945],['Denver Broncos',39.7439,-105.0201],['Detroit Lions',42.34,-83.0456],['Green Bay Packers',44.5013,-88.0622],['Houston Texans',29.6847,-95.4107],['Indianapolis Colts',39.7601,-86.1639],['Jacksonville Jaguars',30.3239,-81.6373],['Kansas City Chiefs',39.0489,-94.4839],['Las Vegas Raiders',36.0909,-115.1833],['Los Angeles Chargers',33.9535,-118.3392],['Los Angeles Rams',33.9535,-118.3392],['Miami Dolphins',25.958,-80.2389],['Minnesota Vikings',44.9738,-93.2575],['New England Patriots',42.0909,-71.2643],['New Orleans Saints',29.9511,-90.0812],['New York Giants',40.8135,-74.0745],['New York Jets',40.8135,-74.0745],['Philadelphia Eagles',39.9008,-75.1675],['Pittsburgh Steelers',40.4468,-80.0158],['San Francisco 49ers',37.403,-121.97],['Seattle Seahawks',47.5952,-122.3316],['Tampa Bay Buccaneers',27.9759,-82.5033],['Tennessee Titans',36.1665,-86.7713],['Washington Commanders',38.9077,-76.8645]];
const NFL_INDOOR_VENUES=new Set(['Arizona Cardinals','Atlanta Falcons','Dallas Cowboys','Detroit Lions','Houston Texans','Indianapolis Colts','Las Vegas Raiders','Minnesota Vikings','New Orleans Saints']);
function findNflVenue(names){const n=(names||[]).map(normalizeName);return NFL_VENUE_COORDS.find(([team])=>n.some(x=>x===normalizeName(team)||normalizeName(team).includes(x)||x.includes(normalizeName(team))))||null;}
function nearestHourlyValue(times,values,targetIso){if(!Array.isArray(times)||!Array.isArray(values)||!targetIso)return null;const target=Date.parse(targetIso);if(!Number.isFinite(target))return null;let best=-1,d=Infinity;for(let i=0;i<times.length;i++){const delta=Math.abs(Date.parse(times[i]+'Z')-target);if(Number.isFinite(delta)&&delta<d){best=i;d=delta;}}return best>=0&&d<=5400000&&values[best]!=null?Number(values[best]):null;}
async function fetchGameWeather(league,event){
 if(league!=='NFL')return {available:false,reason:'Outdoor weather adjustment is configured for NFL only.',penaltyPoints:0};
 const venue=findNflVenue(event.homeTeam);if(!venue)return {available:false,reason:'Could not resolve NFL home venue.',penaltyPoints:0};
 if(NFL_INDOOR_VENUES.has(venue[0]))return {available:true,indoor:true,venue:venue[0],reason:'Indoor/covered venue; no outdoor weather penalty.',penaltyPoints:0};
 const url=new URL('https://api.open-meteo.com/v1/forecast');url.searchParams.set('latitude',String(venue[1]));url.searchParams.set('longitude',String(venue[2]));url.searchParams.set('hourly','temperature_2m,precipitation,rain,snowfall,precipitation_probability,wind_gusts_10m,weather_code');url.searchParams.set('forecast_days','7');url.searchParams.set('past_days','1');url.searchParams.set('timezone','UTC');
 const data=await fetchJson(url.toString(),12000),h=data.hourly||{},get=k=>nearestHourlyValue(h.time,h[k],event.eventStartTime);
 const tc=get('temperature_2m'),precip=get('precipitation'),rain=get('rain'),snow=get('snowfall'),gust=get('wind_gusts_10m'),code=get('weather_code'),tf=tc==null?null:tc*9/5+32,gm=gust==null?null:gust/1.609344;
 const ice=[56,57,66,67].includes(code),freezing=tf!=null&&tf<=32&&((precip||0)>0||(snow||0)>0||ice),heavyRain=!ice&&((rain||0)>=5||(precip||0)>=7.5||[65,82].includes(code));
 const windPenalty=gm==null||gm<25?0:gm>=30?5:2,heavyRainPenalty=heavyRain?2:0,freezingPenalty=freezing?5:0,icePenalty=ice?10:0,precipitationPenalty=ice?10:freezing?5:heavyRain?2:0;
 return {available:true,indoor:false,venue:venue[0],temperatureF:tf==null?null:Math.round(tf),windGustMph:gm==null?null:Math.round(gm),precipitationMm:precip,rainMm:rain,snowfallCm:snow,weatherCode:code,heavyRain,freezing,ice,windPenaltyPoints:windPenalty,heavyRainPenaltyPoints:heavyRainPenalty,freezingPenaltyPoints:freezingPenalty,icePenaltyPoints:icePenalty,precipitationPenaltyPoints:precipitationPenalty,penaltyPoints:windPenalty+precipitationPenalty,source:'Open-Meteo',forecastFor:event.eventStartTime};
}
async function fetchStartingQbContext(event, selectedTeam, opponentTeam) {
  const summaryUrl = new URL(ESPN_BASE + '/football/nfl/summary');
  summaryUrl.searchParams.set('event', String(event.eventId));
  const injuriesUrl = new URL(ESPN_BASE + '/football/nfl/injuries');
  const [summaryResult, injuryResult] = await Promise.allSettled([
    fetchJson(summaryUrl.toString(), 12000),
    fetchJson(injuriesUrl.toString(), 12000),
  ]);
  const summary = summaryResult.status === 'fulfilled' ? summaryResult.value : null;
  const injuryFeed = injuryResult.status === 'fulfilled' ? injuryResult.value : null;
  const groups = Array.isArray(injuryFeed?.injuries) ? injuryFeed.injuries : [];
  const relevantTeams = await Promise.all(groups.filter((group) => {
    const t = group.team || {};
    const groupNames = [t.displayName, t.shortDisplayName, t.name, t.abbreviation, t.location, t.nickname].filter(Boolean);
    return groupNames.some((groupName) =>
      [selectedTeam, opponentTeam, ...(event.homeTeam || []), ...(event.awayTeam || [])]
        .filter(Boolean).some((eventName) => namesMatch(groupName, eventName))
    );
  }).map((group) => ({
    team: group.team || {},
    injuries: (group.injuries || []).map((item) => ({
      player: item.athlete?.displayName || item.athlete?.fullName || item.athlete?.shortName || 'Unknown player',
      position: item.athlete?.position?.abbreviation || item.athlete?.position?.displayName || item.position || '',
      status: item.status?.name || item.status?.description || item.status || item.fantasy?.status || item.type?.description || 'Unspecified',
      injury: item.type?.description || item.type?.name || item.details || item.detail || '',
      note: item.shortComment || item.longComment || item.comment || '',
      reportedAt: item.date || item.updatedAt || null,
    })),
  })));
  const selectedTeamReport = relevantTeams.find((entry) => {
    const names = [entry.team.displayName, entry.team.shortDisplayName, entry.team.name, entry.team.abbreviation].filter(Boolean);
    return names.some((name) => namesMatch(name, selectedTeam));
  }) || null;
  const selectedTeamQuarterbacksOut = (selectedTeamReport?.injuries || []).filter((item) =>
    /(^QB$|quarterback)/i.test(String(item.position)) && /(^out$|injured reserve|^ir$|inactive)/i.test(String(item.status))
  );
  return {
    source: 'ESPN game summary + league-wide injury report',
    summaryAvailable: !!summary,
    summaryError: summaryResult.status === 'rejected' ? (summaryResult.reason?.message || String(summaryResult.reason)) : null,
    injuries: summary?.injuries || [],
    rosters: summary?.rosters || [],
    depthCharts: summary?.depthCharts || summary?.depthcharts || [],
    gameInfo: summary?.gameInfo || {},
    leagueInjuryReport: {
      available: !!injuryFeed,
      reportedAt: injuryFeed?.timestamp || injuryFeed?.asOf || injuryFeed?.season?.year || null,
      relevantTeams,
      selectedTeamQuarterbacksOut,
      error: injuryResult.status === 'rejected' ? (injuryResult.reason?.message || String(injuryResult.reason)) : null,
    },
  };
}


function injuryStatusClass(value) {
  const status = String(value || '').toLowerCase();
  if (/out|inactive|injured reserve|\bir\b|season.?ending/.test(status)) return 'OUT';
  if (/doubtful/.test(status)) return 'DOUBTFUL';
  if (/questionable|game.?time decision|gtd/.test(status)) return 'QUESTIONABLE';
  if (/probable/.test(status)) return 'PROBABLE';
  return 'UNKNOWN';
}

function flattenEspnStats(value, output = [], depth = 0) {
  if (!value || depth > 8) return output;
  if (Array.isArray(value)) {
    for (const item of value) flattenEspnStats(item, output, depth + 1);
    return output;
  }
  if (typeof value !== 'object') return output;
  const label = String(value.abbreviation || value.name || value.displayName || '').trim();
  const numeric = Number(value.value ?? value.displayValue);
  if (label && Number.isFinite(numeric)) output.push({ label: label.toLowerCase().replace(/[^a-z0-9%]/g, ''), value: numeric });
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'athlete' && key !== 'team') flattenEspnStats(child, output, depth + 1);
  }
  return output;
}

function pickEspnStat(entries, patterns) {
  const found = entries.find((entry) => patterns.some((pattern) => pattern.test(entry.label)));
  return found ? found.value : null;
}

async function fetchNbaAthleteStats(athleteId) {
  if (!athleteId) return {};
  const key = String(athleteId);
  const cached = NBA_ATHLETE_STATS_CACHE.get(key);
  if (cached && Date.now() - cached.at < 2 * 60 * 60 * 1000) return cached.value;
  const url = new URL(ESPN_BASE + '/basketball/nba/athletes/' + encodeURIComponent(key) + '/statistics');
  try {
    const data = await fetchJson(url.toString(), 8000);
    const entries = flattenEspnStats(data);
    const value = {
      pointsPerGame: pickEspnStat(entries, [/^ppg$/, /avgpoints/, /pointspergame/, /scoringaverage/]),
      usageRate: pickEspnStat(entries, [/^usg%?$/, /usagerate/, /usagepercentage/]),
      fantasyPoints: pickEspnStat(entries, [/^fpts$/, /fantasypointspergame/, /avgfantasypoints/]),
      minutesPerGame: pickEspnStat(entries, [/^mpg$/, /minutespergame/, /avgminutes/]),
    };
    NBA_ATHLETE_STATS_CACHE.set(key, { at: Date.now(), value });
    return value;
  } catch {
    return {};
  }
}

function injuryFantasyPoints(item) {
  const values = [
    item?.fantasy?.projectedPoints, item?.fantasy?.points,
    item?.fantasy?.seasonAverage, item?.athlete?.fantasy?.projectedPoints,
    item?.athlete?.fantasy?.points, item?.stats?.fantasyPoints,
  ];
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function injuryImpactForPlayer(item) {
  const status = injuryStatusClass(item.status);
  const base = { OUT: 2.25, DOUBTFUL: 1.5, QUESTIONABLE: 0.9, PROBABLE: 0.25, UNKNOWN: 0 }[status];
  const fantasyPoints = item.fantasyPoints;
  const pointsPerGame = Number(item.pointsPerGame);
  const usageRate = Number(item.usageRate);
  const multiplier = fantasyPoints >= 35 || pointsPerGame >= 25 || usageRate >= 28 ? 1.5
    : fantasyPoints >= 25 || pointsPerGame >= 20 || usageRate >= 24 ? 1.3
    : fantasyPoints >= 18 || pointsPerGame >= 15 ? 1.15 : 1;
  return { statusClass: status, fantasyPoints, pointsPerGame: Number.isFinite(pointsPerGame) ? pointsPerGame : null, usageRate: Number.isFinite(usageRate) ? usageRate : null, minutesPerGame: item.minutesPerGame ?? null, impactPoints: Math.round(base * multiplier * 100) / 100, impactTier: multiplier > 1 ? 'high-fantasy-impact' : 'standard-or-unverified-role' };
}

async function fetchNbaInjuryContext(event, selectedTeam, opponentTeam) {
  const injuriesUrl = new URL(ESPN_BASE + '/basketball/nba/injuries');
  const result = await Promise.allSettled([fetchJson(injuriesUrl.toString(), 12000)]);
  const feed = result[0].status === 'fulfilled' ? result[0].value : null;
  const groups = Array.isArray(feed?.injuries) ? feed.injuries : Array.isArray(feed?.teams) ? feed.teams : [];
  const eventNames = [selectedTeam, opponentTeam, ...(event.homeTeam || []), ...(event.awayTeam || [])].filter(Boolean);
  const relevantTeams = await Promise.all(groups.filter((group) => {
    const t = group.team || group;
    const names = [t.displayName, t.shortDisplayName, t.name, t.abbreviation, t.location, t.nickname].filter(Boolean);
    return names.some((name) => eventNames.some((eventName) => namesMatch(name, eventName)));
  }).map(async (group) => {
    const t = group.team || group;
    const injuryItems = Array.isArray(group.injuries) ? group.injuries : Array.isArray(group.items) ? group.items : [];
    const players = await Promise.all(injuryItems.map(async (item) => {
      const athleteStats = await fetchNbaAthleteStats(item.athlete?.id || item.player?.id);
      const player = {
        player: item.athlete?.displayName || item.athlete?.fullName || item.athlete?.shortName || item.player?.displayName || item.player?.name || 'Unknown player',
        athleteId: item.athlete?.id || item.player?.id || null,
        position: item.athlete?.position?.abbreviation || item.athlete?.position?.displayName || item.position || '',
        status: item.status?.name || item.status?.description || item.status || item.fantasy?.status || item.type?.description || 'Unspecified',
        injury: item.type?.description || item.type?.name || item.details || item.detail || '',
        note: item.shortComment || item.longComment || item.comment || '',
        reportedAt: item.date || item.updatedAt || null,
        fantasyPoints: injuryFantasyPoints(item) ?? athleteStats.fantasyPoints,
        fantasyStatus: item.fantasy?.status || null,
        pointsPerGame: athleteStats.pointsPerGame,
        usageRate: athleteStats.usageRate,
        minutesPerGame: athleteStats.minutesPerGame,
      };
      return { ...player, ...injuryImpactForPlayer(player) };
    }));
    const weightedImpactPoints = Math.min(12, players.reduce((sum, player) => sum + player.impactPoints, 0));
    return {
      team: t.displayName || t.shortDisplayName || t.name || t.abbreviation || 'Unknown team',
      players,
      listedPlayerCount: players.length,
      unavailableCount: players.filter((p) => ['OUT', 'DOUBTFUL', 'QUESTIONABLE'].includes(p.statusClass)).length,
      confirmedOutCount: players.filter((p) => p.statusClass === 'OUT').length,
      weightedImpactPoints: Math.round(weightedImpactPoints * 100) / 100,
    };
  }));
  const findTeam = (name) => relevantTeams.find((entry) => namesMatch(entry.team, name)) || null;
  return {
    available: !!feed,
    source: 'ESPN NBA league injury report',
    reportedAt: feed?.timestamp || feed?.asOf || null,
    selectedTeam: findTeam(selectedTeam),
    opponentTeam: findTeam(opponentTeam),
    relevantTeams,
    error: result[0].status === 'rejected' ? (result[0].reason?.message || String(result[0].reason)) : null,
  };
}

function eligibilityResult(verdict, reason, market, scoreboard) {
  const event = scoreboard?.event || {};
  return {
    verdict,
    interrogation: {
      verdict,
      probabilityYes: null,
      baseProbabilityYes: null,
      probabilityEvaluated: false,
      motivationAdjustmentPoints: 0,
      motivationAssessment: '0 pp — not evaluated because event eligibility was not established.',
      slowPaceExplanation: 'Live pace data unavailable',
      teamPercentile: null,
      teamPercentileRationale: 'Not evaluated.',
      opponentPercentile: null,
      opponentPercentileRationale: 'Not evaluated.',
      matchupGrade: 'D',
      closingTimeAssessment: reason,
      fantasyUpsideAssessment: 'Not evaluated.',
      reasoning: [reason],
      advantages: [],
      // The first risk is surfaced as the dashboard's verdict reason. Keep it
      // tied to the actual eligibility failure; game-start state is not a rejection.
      risks: [reason],
      missingData: verdict === 'REVIEW' ? [reason] : [],
    },
    scoreboard: scoreboard || null,
    audit: {
      eventStartTime: event.eventStartTime || market?.occurrenceTime || market?.gameTime || null,
      scoreboardStatus: scoreboard?.status || 'UNKNOWN',
      scoreboardVerified: scoreboard?.verified === true,
      checkedRanges: scoreboard?.checkedRanges || [],
      rejectedBeforeOpenAI: verdict === 'REJECT',
    },
  };
}

function marketIsClosed(market, allowLiveMonitor = false) {
  if (market.isClosed === true) return true;
  const status = String(market.marketStatus || market.status || '').toLowerCase();
  if (['open', 'active'].includes(status)) return false;
  const closeTime = market.closeTime ? Date.parse(market.closeTime) : NaN;
  if (Number.isFinite(closeTime) && closeTime <= Date.now()) return true;
  // Unknown/missing status is not proof of closure. Only explicit terminal states reject.
  return ['closed', 'settled', 'final', 'inactive', 'suspended', 'cancelled', 'canceled'].includes(status);
}

async function historicalScoringEvidence(teamStats, line, side) {
  const games = Array.isArray(teamStats?.recentGames) ? teamStats.recentGames : [];
  const scoreOf = (game) => {
    for (const key of ['pointsScored', 'pointsFor', 'teamScore', 'scoreFor', 'runsScored', 'runsFor']) {
      const value = Number(game?.[key]);
      if (Number.isFinite(value)) return value;
    }
    return null;
  };
  const scored = games.map((game) => ({ game, score: scoreOf(game) })).filter((item) => item.score != null);
  const scores = scored.map((item) => item.score);
  const threshold = Number(line);
  if (!Number.isFinite(threshold) || !scores.length) {
    return { available: false, sampleSize: scores.length, minimum: scores.length ? Math.min(...scores) : null, maximum: scores.length ? Math.max(...scores) : null, selectedSide: side, losingOutcomeObserved: null, losingOutcomeCount: null, losingOutcomeRate: null, reason: 'No verified historical team scoring sample with usable point totals.' };
  }
  // YES loses at or below the threshold; NO loses above it.
  const losing = side === 'NO' ? scores.filter((score) => score > threshold) : scores.filter((score) => score <= threshold);
  return {
    available: true, sampleSize: scores.length, minimum: Math.min(...scores), maximum: Math.max(...scores),
    selectedSide: side, threshold, losingOutcomeObserved: losing.length > 0,
    losingOutcomeCount: losing.length, losingOutcomeRate: losing.length / scores.length,
    gameDates: scored.filter((item) => side === 'NO' ? item.score > threshold : item.score <= threshold)
      .map((item) => item.game?.date || item.game?.gameDate || item.game?.startDate || null).filter(Boolean).slice(0, 10),
  };
}

async function finalInterrogate(body) {
  const market = body.market || {};
  const candidate = body.candidate || {};
  const teamStats = body.teamStats || {};
  const opponentStats = body.opponentStats || {};
  const league = String(market.league || candidate.league || teamStats.league || '').toUpperCase();
  const team = market.team || candidate.team || teamStats.name || '';
  const opponent = market.opponent || candidate.opponent || opponentStats.name || '';
  const eventStartHint = market.occurrenceTime || market.gameTime || null;

  // Do not use Kalshi occurrenceTime to decide whether the game has started.
  // It is only a secondary schedule-search hint. The scoreboard is authoritative.
  // Verify the underlying event before evaluating contract tradability so every
  // candidate has an auditable game identity and scoreboard status.
  const scoreboard = await verifyLiveScoreboard({ league, team, opponent, eventStart: eventStartHint });
  if (!scoreboard.verified) {
    return eligibilityResult(
      'REVIEW',
      'Could not independently verify the exact event against the live scoreboard: ' + scoreboard.reason,
      market,
      scoreboard,
    );
  }

  const liveEvent = scoreboard.event;
  const pacingMonitor = String(body.pieceInstruction || '').includes('BUYOUT ALERT PACE CHECK');
  if (scoreboard.status === 'FINAL') {
    return eligibilityResult(
      'REJECT',
      'Live scoreboard confirms this exact game is FINAL. The market payout or ask cannot make a decided game eligible.',
      market,
      scoreboard,
    );
  }
  if (scoreboard.status !== 'PRE' && scoreboard.status !== 'LIVE') {
    return eligibilityResult(
      'REVIEW',
      'The exact event was found, but the scoreboard status is not a verifiable PRE or LIVE state. Status: ' + scoreboard.status,
      market,
      scoreboard,
    );
  }

  if (marketIsClosed(market, pacingMonitor)) {
    return eligibilityResult('REJECT', 'The exact event is verified, but the Kalshi contract is explicitly closed or no longer tradable.', market, scoreboard);
  }

  const scoreboardStartMs = liveEvent.eventStartTime ? Date.parse(liveEvent.eventStartTime) : NaN;
  const delayed = liveEvent.status === 'PRE' && Number.isFinite(scoreboardStartMs) && scoreboardStartMs <= Date.now();
  const weather = liveEvent.status === 'LIVE' || pacingMonitor
    ? { available: false, reason: 'Event is live or this is a payout-triggered monitor review; pregame weather adjustment not applied.', penaltyPoints: 0 }
    : await fetchGameWeather(league, liveEvent).catch(e => ({available:false,reason:e.message||String(e),penaltyPoints:0}));
  const startingQbContext = league === 'NFL' ? await fetchStartingQbContext(liveEvent, team, opponent) : null;
  const nbaInjuryContext = league === 'NBA' ? await fetchNbaInjuryContext(liveEvent, team, opponent) : null;

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured');

  const currentAsk = Number(candidate.ask);
  const currentPayout = Number(candidate.payoutMultiple);
  const input = {
    asOf: new Date().toISOString(),
    contest: {
      league, team, opponent,
      scoreboardSource: liveEvent.source,
      scoreboardVerified: true,
      scoreboardStatus: liveEvent.status,
      scoreboardStatusName: liveEvent.statusName,
      scoreboardStatusDetail: liveEvent.statusDetail,
      scoreboardEventId: liveEvent.eventId,
      scoreboardEventName: liveEvent.eventName,
      authoritativeEventStartTime: liveEvent.eventStartTime,
      hoursUntilScheduledStart: Number.isFinite(scoreboardStartMs) ? (scoreboardStartMs - Date.now()) / 3600000 : null,
      delayedPregame: delayed,
      period: liveEvent.period,
      clock: liveEvent.clock,
      inningState: liveEvent.inningState || null,
      homeTeam: liveEvent.homeTeam,
      awayTeam: liveEvent.awayTeam,
      homeScore: liveEvent.homeScore,
      awayScore: liveEvent.awayScore,
      outs: liveEvent.outs ?? null,
      balls: liveEvent.balls ?? null,
      strikes: liveEvent.strikes ?? null,
      kalshiOccurrenceTimeHint: eventStartHint,
      weather,
      startingQbContext,
      nbaInjuryContext,
      kalshiMarketCloseTime: market.closeTime || null,
      expectedExpiration: market.expectedExpiration || null,
      marketStatus: market.marketStatus || market.status || 'not supplied',
    },
    contract: {
      ticker: market.ticker || candidate.ticker || '',
      title: market.title || '',
      marketType: market.marketType || (/^KX(NFL|NBA|MLB)GAME-/.test(String(market.ticker || candidate.ticker || '')) ? 'moneyline' : 'team-total'),
      line: market.line ?? candidate.line ?? null,
      selectedSide: candidate.side || '',
      selectedAsk: Number.isFinite(currentAsk) ? currentAsk : null,
      currentYesAsk: market.yesAsk ?? null,
      currentNoAsk: market.noAsk ?? null,
      displayedPayoutMultiple: Number.isFinite(currentPayout) ? currentPayout : null,
    },
    candidateBaseline: body.baselinePrediction || {},
    candidate: {
      probability: candidate.probability ?? null,
      edge: candidate.edge ?? null,
      strategy: candidate.strategy || '',
      risk: candidate.risk || '',
    },
    teamStatistics: teamStats,
    historicalScoringEvidence: historicalScoringEvidence(teamStats, market.line ?? candidate.line, String(candidate.side || 'YES').toUpperCase()),
    opponentStatistics: opponentStats,
    season: body.season || null,
    pieceInstruction: String(body.pieceInstruction || '').slice(0, 2000),
    policy: {
      opponentStrengthMotivation: 'If BOTH team percentiles are >=78, apply -3 pp. If BOTH are <=64, apply +3 pp. Otherwise 0; unknown percentile means 0.',
      weatherMotivation: 'NFL ONLY. Weather is never a factor in NBA and must contribute exactly 0 pp for NBA. For NFL, use supplied game-time Open-Meteo data. Gusts 25–29 mph: 2 pp; 30 mph or higher: 5 pp of defensive-friendly adjustment. Precipitation severity is exclusive: heavy rain 2 pp, freezing precipitation 5 pp, ice/freezing rain 10 pp of defensive-friendly adjustment (use only the most severe applicable category). Stack precipitation with wind. Indoor stadium: 0 pp. Missing forecast: 0 and disclose unknown. These are positive adjustments to the NO side; when represented as probabilityYes, subtract them from YES probability, so NO receives the exact inverse positive benefit.',
      startingQuarterbackMotivation: 'Use supplied ESPN game summary, roster/depth-chart evidence, and the structured league-wide ESPN injury report. Identify the selected team’s established starting QB by name. If that QB is listed Out, Injured Reserve, or inactive, set startingQbAvailable=false and apply -12 pp. Explicitly identify the backup expected to start and assess the offense using the backup’s experience and performance. If the starter cannot be identified or his current status is unverified, use null and 0 pp. Never infer availability from active-roster membership alone.',
      objective: 'Serious, competitive contests with strong fantasy upside.',
    },
  };

  const instructions = `
You are AngelicGTrader's FINAL INTERROGATOR.

SCOREBOARD VERIFICATION IS MANDATORY:
- The exact event was matched using both teams and the opponent on the live league scoreboard.
- The scoreboard's event ID, scheduled start, and status are authoritative.
- Kalshi occurrenceTime is only a search hint. Never use it to override the scoreboard.
- FINAL events are rejected before this model is called. PRE and LIVE events may be evaluated; include current scores, period, and clock for LIVE events.
- If the scoreboard says PRE but its scheduled start is in the past, treat it as delayed pregame and explicitly say so. If status is LIVE, evaluate the current in-progress state rather than rejecting solely because play has started.
- Never assume a game is pregame because a Kalshi market is active.

MARKET LIQUIDATION:
- A high payout multiple can occur because the underlying bet is already losing or decided and holders are selling to salvage residual value.
- That is liquidation pressure, not evidence of safety, value, or probability.
- Never boost probability because of ask, payout multiple, market price, or a sudden payout increase.

CONTRACT-TYPE INTERROGATION:
- Read input.contract.marketType before evaluating the proposition.
- For marketType="moneyline", evaluate whether the named team wins the game. YES means that team wins; NO means it does not win. Do not interpret the contract as a team scoring total, do not apply a points/runs threshold, and do not use a missing line as a defect.
- For moneylines, challenge the team-win probability using the selected team's and opponent's overall strength, recent performance, matchup, availability, venue/home-away context when verified, and scoreboard evidence. Explicitly address overtime and the sport's tie/settlement rules where applicable.
- Keep probabilityYes as the probability the named team wins, independent of Kalshi ask or payout. The caller converts this to the selected YES/NO side probability.
- For marketType="team-total", preserve the exact threshold and inspect historicalScoringEvidence before assigning probability.
- Interpret historicalScoringEvidence.selectedSide and losingOutcomeObserved literally: YES loses on a historical team score at or below the line; NO loses on a historical team score above the line.
- Compare the exact line with historical minimum and maximum, sample size, count and frequency of games that would have lost this exact side. Use this evidence to adjust probability in the direction supported by the observed frequency; do not ignore a historical loss example and do not invent one.
- If the historical sample is unavailable or has no usable exact scores, mark historical scoring as unverified in missingData and do not return KEEP for automatic selection. If no historical game in the sample would have lost the selected side, explicitly say that no historical loss outcome was observed; do not treat that as proof of impossibility or claim certainty.
- Include the historical minimum, maximum, sample size, losing-game count, and resulting probability adjustment in reasoning.

MOTIVATION ADJUSTMENTS — PRESERVE THESE EXISTING RULES:
- Start with candidateBaseline.probabilityYes as the base probability and independently challenge it.
- Compare the selected team's teamPercentile with the opponentPercentile. Percentiles are league-relative: 0 = weakest, 100 = strongest.
- If BOTH teams are at or above the 78th percentile (top 22%), apply -3 percentage points to motivation.
- If BOTH teams are at or below the 64th percentile (bottom 64%), apply +3 percentage points to motivation.
- If the teams fall outside those matching bands, apply 0 points.
- If either team's percentile is unknown, apply 0 points.
- These percentile bands affect motivation only. They MUST NOT determine or alter KEEP, REJECT, or REVIEW.
- Do not add missing percentile information to missingData; missing percentile alone is not a critical fact and MUST NOT cause REVIEW.
- Do not invent standings, playoff status, injuries, or motivation.
- motivationAssessment MUST explicitly record the conclusion, evidence, and exact adjustment, including "0 pp" and why when no adjustment applies. Do not leave it blank or merely say "motivation considered".
- Return baseProbabilityYes, motivationAdjustmentPoints, and adjusted probabilityYes.
- probabilityYes must equal clamp(baseProbabilityYes + adjustmentPoints / 100, 0, 1).

OPPONENT QUALITY AND MOTIVATION:
- Estimate BOTH selected-team teamPercentile and opponentPercentile from supplied league standings, record, efficiency, and season/recent statistics. 0 = weakest, 100 = strongest.
- Do not fabricate either percentile. If evidence is insufficient, use null and explain which percentile could not be established.
- If BOTH percentiles are >=78, motivationAdjustmentPoints must be -3.
- If BOTH percentiles are <=64, motivationAdjustmentPoints must be +3.
- Otherwise, or if either percentile is unknown, motivationAdjustmentPoints must be 0.
- Percentile bands affect motivation only. They are never a matchup eligibility gate and must never independently change the verdict.
- Missing percentile alone is not a critical missing fact, must not be listed in missingData, and MUST NOT cause REVIEW.

MATCHUP AND VERDICT:
- Assess normal rotation, competitive intensity, pace, scoring environment, usage/volume, recent form, and fantasy upside from supplied evidence.
- If pieceInstruction contains "BUYOUT ALERT PACE CHECK", explicitly decide whether the current game is unlikely to meet the selected expectation because of slow pacing. Return slowPaceExplanation as a concise explanation of no more than five words. If slow pacing is not a material concern, return "No slow-pace concern". Do not invent live clock, score, possession, or pace data; if live pacing evidence is unavailable, return "Live pace data unavailable".
- For this pacing-monitor request, if contest.scoreboardStatus is LIVE, evaluate the current period, clock, score, and supplied recent-game pace evidence. Do not reject the pacing assessment merely because the event is already in progress; this is a risk review of an existing position, not permission to place a new pregame order.
- For all other requests, set slowPaceExplanation to "Not assessed".
- Do not invent player projections, injuries, standings, or rotation news.
- Evaluate startingQbAvailable from the ESPN summary AND league-wide injury report. Return false if the team's established starting QB is listed Out, Injured Reserve, or inactive; true if confirmed available; null if the starting QB cannot be identified or his status is unverified. Explicitly cite the player's name, position, status, and injury from the structured report in startingQbRationale. If an injured starter is replaced by a backup, evaluate scoring expectations using the backup's actual role and experience.
- NBA INJURY AND AVAILABILITY REVIEW: Use contest.nbaInjuryContext as the structured ESPN league injury report. Explicitly list every reported player for both teams with status, injury, fantasy projection, points per game, usage rate, and minutes per game when supplied. Distinguish OUT, DOUBTFUL, QUESTIONABLE, PROBABLE, and unknown; do not treat an unverified player as available. Assess role and fantasy impact using supplied fantasy projections and ESPN athlete statistics; identify high-usage/high-scoring players as high-impact only when the supplied numbers support it, and do not invent star status. Multiple unavailable rotation players and high-fantasy-impact players must materially lower the affected team's outlook. For a team-total contract, injuries to the selected team's own offense directly reduce its YES scoring probability; for a game-winner moneyline, weigh injuries on both teams. The deterministic availability adjustment is applied after your base probability, so do NOT pre-apply the numeric weighted injury adjustment in baseProbabilityYes. Explain the full rotation impact in offensiveAvailability, opposingOffenseAvailability, risks, and reasoning. If the injury feed is unavailable, explicitly disclose that limitation and do not assume a healthy roster.
- MATCHUP NOTES MUST SUPPORT BOTH SIDES because one matchup review is shared across every YES/NO contract in the ladder cache. Populate BOTH perspectives in every response: defensiveAssessment and defensiveInjuries for the opposing defense, plus offensiveAvailability for the selected team's offense; AND opposingOffenseAssessment, opposingOffenseInjuries, and opposingOffenseAvailability for the opponent's offense. Prediction History will display the relevant perspective for the contract side: YES shows the defensive review; NO shows the opposing-offense review. Never substitute a defense review for the NO-side opposing-offense review. Use only supplied team/opponent statistics, ESPN game-summary evidence, and the structured league-wide ESPN injury report; if a fact is not verified by those sources, say so and leave injury arrays empty. Never infer an injury or availability status.
- Explicitly account for structured weather data only in NFL. NBA weather must have no effect on motivation or probability. In NFL, inclement weather is defensive-friendly: it increases NO probability and decreases YES probability by the same percentage points. Unavailable weather is unknown, not clear weather.
- KEEP when the matchup is acceptable, motivation/rotation is credible, fantasy upside is acceptable, grade is A or B, and no material missing fact undermines the decision. Opponent percentile is not a KEEP requirement.
- REJECT for material rotation/motivation risk or a poor matchup, not for opponent percentile alone.
- REVIEW when genuinely critical facts about the event or matchup cannot be verified.
- The scoreboard is the source of truth for event status. Market close and expiration are contract timestamps, not game-start evidence.
- Return only the requested structured object.
`.trim();

  const response = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      instructions,
      input: JSON.stringify(input),
      text: { format: { type: 'json_schema', name: 'angelic_final_interrogation', strict: true, schema } },
      max_output_tokens: 4000,
    }),
    signal: AbortSignal.timeout(90000),
  });

  const data = await response.json();
  if (!response.ok) throw new Error('OpenAI HTTP ' + response.status + ': ' + (data.error?.message || JSON.stringify(data)));
  if (data.status !== 'completed') {
    throw new Error('OpenAI response incomplete: ' + data.status + '; reason=' + (data.incomplete_details?.reason || 'unknown'));
  }

  const result = JSON.parse(getOutputText(data));
  let verdict = result.verdict;
  const baseProbabilityYes = Number(result.baseProbabilityYes);
  if (!Number.isFinite(baseProbabilityYes) || baseProbabilityYes < 0 || baseProbabilityYes > 1) {
    throw new Error('Final interrogation returned an invalid base probability.');
  }

  result.baseProbabilityYes = baseProbabilityYes;
  const historicalEvidence = input.historicalScoringEvidence;
  let historicalAdjustedProbabilityYes = baseProbabilityYes;
  let historicalAdjustmentPoints = 0;
  if (historicalEvidence?.available && Number(historicalEvidence.sampleSize) > 0) {
    const selectedSide = String(candidate.side || 'YES').toUpperCase();
    const modelSideProbability = selectedSide === 'NO' ? 1 - baseProbabilityYes : baseProbabilityYes;
    const historicalWinRate = 1 - Number(historicalEvidence.losingOutcomeRate || 0);
    const evidenceWeight = Math.min(0.35, Number(historicalEvidence.sampleSize) / (Number(historicalEvidence.sampleSize) + 10) * 0.35);
    const adjustedSideProbability = Math.max(0, Math.min(1, modelSideProbability * (1 - evidenceWeight) + historicalWinRate * evidenceWeight));
    historicalAdjustmentPoints = (adjustedSideProbability - modelSideProbability) * 100;
    historicalAdjustedProbabilityYes = selectedSide === 'NO' ? 1 - adjustedSideProbability : adjustedSideProbability;
  }
  result.historicalScoringEvidence = historicalEvidence;
  result.historicalAdjustedProbabilityYes = historicalAdjustedProbabilityYes;
  result.historicalAdjustmentPoints = historicalAdjustmentPoints;
  result.slowPaceExplanation = String(result.slowPaceExplanation || 'Live pace data unavailable').trim().split(/\s+/).slice(0, 5).join(' ');
  result.teamPercentile = result.teamPercentile != null && Number.isFinite(Number(result.teamPercentile)) && Number(result.teamPercentile) >= 0 && Number(result.teamPercentile) <= 100
    ? Number(result.teamPercentile) : null;
  result.opponentPercentile = result.opponentPercentile != null && Number.isFinite(Number(result.opponentPercentile)) && Number(result.opponentPercentile) >= 0 && Number(result.opponentPercentile) <= 100
    ? Number(result.opponentPercentile) : null;
  const teamRank = result.teamPercentile;
  const opponentRank = result.opponentPercentile;
  const percentileAdjustment = teamRank == null || opponentRank == null ? 0
    : teamRank >= 78 && opponentRank >= 78 ? -3
    : teamRank <= 64 && opponentRank <= 64 ? 3 : 0;
  result.startingQbAvailable = result.startingQbAvailable === true ? true : result.startingQbAvailable === false ? false : null;
  const quarterbackPenalty = league === 'NFL' && result.startingQbAvailable === false ? 12 : 0;
  const weatherPenalty = league === 'NFL' ? (Number(weather?.penaltyPoints) || 0) : 0;
  const expectedMotivationAdjustment = percentileAdjustment - weatherPenalty - quarterbackPenalty;
  result.motivationAdjustmentPoints = expectedMotivationAdjustment;
  const nbaSelectedInjuryImpact = league === 'NBA' ? Number(nbaInjuryContext?.selectedTeam?.weightedImpactPoints || 0) : 0;
  const nbaOpponentInjuryImpact = league === 'NBA' ? Number(nbaInjuryContext?.opponentTeam?.weightedImpactPoints || 0) : 0;
  const isMoneylineContract = /moneyline/i.test(String(input.contract.marketType || ''));
  // Injury adjustment is deterministic and auditable. For team totals, only
  // the selected team's own availability reduces its YES scoring probability.
  // For moneylines, opponent absences help and selected-team absences hurt.
  const nbaInjuryAdjustmentPoints = league !== 'NBA' || !nbaInjuryContext?.available ? 0
    : Math.max(-12, Math.min(12, isMoneylineContract
      ? nbaOpponentInjuryImpact - nbaSelectedInjuryImpact
      : -nbaSelectedInjuryImpact));
  const preInjuryProbabilityYes = Math.max(0, Math.min(1, historicalAdjustedProbabilityYes + expectedMotivationAdjustment / 100));
  result.injuryAvailabilityAssessment = league === 'NBA'
    ? 'Selected team: ' + (nbaInjuryContext?.selectedTeam?.listedPlayerCount ?? 'unknown') + ' listed; ' + (nbaInjuryContext?.selectedTeam?.confirmedOutCount ?? 'unknown') + ' confirmed OUT; weighted impact ' + nbaSelectedInjuryImpact.toFixed(2) + ' pp. Opponent: ' + (nbaInjuryContext?.opponentTeam?.listedPlayerCount ?? 'unknown') + ' listed; ' + (nbaInjuryContext?.opponentTeam?.confirmedOutCount ?? 'unknown') + ' confirmed OUT; weighted impact ' + nbaOpponentInjuryImpact.toFixed(2) + ' pp. Adjustment=' + (nbaInjuryAdjustmentPoints > 0 ? '+' : '') + nbaInjuryAdjustmentPoints.toFixed(2) + ' pp.'
    : 'NBA injury adjustment not applicable.';
  result.nbaInjuryAdjustmentPoints = nbaInjuryAdjustmentPoints;
  result.preInjuryProbabilityYes = preInjuryProbabilityYes;
  result.probabilityYes = Math.max(0, Math.min(1, preInjuryProbabilityYes + nbaInjuryAdjustmentPoints / 100));
  const percentileSummary = 'Selected team=' + (teamRank == null ? 'unknown' : teamRank) + 'th percentile; opponent=' + (opponentRank == null ? 'unknown' : opponentRank) + 'th percentile.';
  const weatherSummary = weather?.available ? (weather.indoor ? ' Indoor venue; no weather penalty.' : ' Gusts=' + (weather.windGustMph ?? 'unknown') + ' mph; heavy rain=' + !!weather.heavyRain + '; freezing=' + !!weather.freezing + '; ice=' + !!weather.ice + ' (−' + weatherPenalty + ' pp).') : ' Weather unavailable (' + (weather?.reason || 'no forecast') + '); no weather deduction applied.';
  const qbSummary = quarterbackPenalty ? ' Starting QB unavailable (−12 pp): ' + (result.startingQbRationale || 'ESPN summary evidence') + '.' : result.startingQbAvailable === true ? ' Starting QB confirmed available.' : ' Starting QB availability unverified; no QB deduction applied.';
  result.motivationAssessment = (percentileAdjustment > 0 ? '+' : '') + percentileAdjustment + ' pp percentile adjustment; ' + percentileSummary + weatherSummary + qbSummary + ' Total motivation adjustment=' + (expectedMotivationAdjustment > 0 ? '+' : '') + expectedMotivationAdjustment + ' pp.';

  // Percentile data is used only to calculate the motivation adjustment.
  // It is explicitly excluded from verdict and missing-data enforcement.
  result.missingData = (result.missingData || []).filter((item) =>
    !/percentile/i.test(String(item))
  );
  if (league === 'NBA') {
    if (!nbaInjuryContext?.available) {
      result.missingData.push('The ESPN NBA league injury report could not be retrieved; player availability is unverified.');
    } else if (!nbaInjuryContext?.selectedTeam) {
      result.missingData.push('The ESPN NBA injury report did not contain a verifiable injury group for the selected team.');
    } else if (isMoneylineContract && !nbaInjuryContext?.opponentTeam) {
      result.missingData.push('The ESPN NBA injury report did not contain a verifiable injury group for the opponent.');
    }
  }
  if (!historicalEvidence?.available && !/moneyline/.test(String(input.contract.marketType || ''))) {
    result.missingData.push('Verified historical team scoring results are unavailable for the exact selected threshold and side.');
  }
  if (!['A', 'B'].includes(result.matchupGrade) && verdict === 'KEEP') verdict = 'REJECT';
  if (result.missingData.length && verdict === 'KEEP') verdict = 'REVIEW';

  return {
    verdict,
    interrogation: { ...result, verdict },
    scoreboard: {
      verified: true,
      source: liveEvent.source,
      status: liveEvent.status,
      eventId: liveEvent.eventId,
      eventName: liveEvent.eventName,
      eventStartTime: liveEvent.eventStartTime,
      delayedPregame: delayed,
      statusName: liveEvent.statusName,
      statusDetail: liveEvent.statusDetail,
      period: liveEvent.period,
      clock: liveEvent.clock,
      inningState: liveEvent.inningState || null,
      homeTeam: liveEvent.homeTeam,
      awayTeam: liveEvent.awayTeam,
      homeScore: liveEvent.homeScore,
      awayScore: liveEvent.awayScore,
      checkedRanges: scoreboard.checkedRanges,
      checkedAt: scoreboard.checkedAt,
    },
    audit: {
      model: MODEL,
      responseId: data.id,
      scoreboardSource: liveEvent.source,
      scoreboardStatus: liveEvent.status,
      scoreboardEventId: liveEvent.eventId,
      scoreboardEventName: liveEvent.eventName,
      scoreboardStartTime: liveEvent.eventStartTime,
      scoreboardCheckedRanges: scoreboard.checkedRanges,
      delayedPregame: delayed,
      kalshiOccurrenceTimeHint: eventStartHint,
      marketCloseTime: market.closeTime || null,
      currentAsk,
      currentPayoutMultiple: Number.isFinite(currentPayout) ? currentPayout : null,
      teamPercentileMotivationBands: { top22Threshold: 78, bottom64Threshold: 64 },
      weather, weatherPenaltyPoints: weatherPenalty,
      nbaInjuryContext, nbaInjuryAdjustmentPoints, nbaSelectedInjuryImpact, nbaOpponentInjuryImpact,
      startingQbAvailable: result.startingQbAvailable, startingQbRationale: result.startingQbRationale, startingQbContextSource: startingQbContext?.source || null, selectedTeamQuarterbacksOut: startingQbContext?.leagueInjuryReport?.selectedTeamQuarterbacksOut || [], relevantInjuryTeams: startingQbContext?.leagueInjuryReport?.relevantTeams || [], injuryReportAvailable: startingQbContext?.leagueInjuryReport?.available === true, injuryReportError: startingQbContext?.leagueInjuryReport?.error || null,
      startingQbPenaltyPoints: quarterbackPenalty, percentileAdjustmentPoints: percentileAdjustment,
      teamPercentile: result.teamPercentile,
      opponentPercentile: result.opponentPercentile,
      motivationAdjustmentPoints: expectedMotivationAdjustment,
      historicalScoringEvidence: input.historicalScoringEvidence,
      motivationAssessment: result.motivationAssessment,
      baseProbabilityYes,
      historicalScoringEvidence: historicalEvidence,
      historicalAdjustedProbabilityYes,
      historicalAdjustmentPoints,
      finalProbabilityYes: result.probabilityYes,
      motivationAdjustments: { bothTop22Points: -3, bothBottom64Points: 3, otherwisePoints: 0 },
    },
  };
}

app.http('FinalInterrogation', {
  methods: ['POST', 'OPTIONS'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    if (request.method === 'OPTIONS') return { status: 204, headers: CORS };
    try {
      const body = await request.json();
      if (!body.market || !body.candidate || !body.teamStats || !body.opponentStats) {
        return { status: 400, headers: CORS, jsonBody: { error: 'candidate, market, teamStats, and opponentStats are required' } };
      }
      const result = await finalInterrogate(body);
      return { status: 200, headers: CORS, jsonBody: result };
    } catch (error) {
      context.error('FinalInterrogation failed: ' + error.message);
      return { status: 502, headers: CORS, jsonBody: { error: error.message } };
    }
  },
});
