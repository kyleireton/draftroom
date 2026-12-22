// ── App navigation ──
const ALL_SCREENS = ['landing-screen','upload-screen','board-screen','leagues-screen','league-detail-screen','league-summary-screen','weekly-summary-screen'];
function showScreen(name) {
  ALL_SCREENS.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const isTarget = id === name + '-screen' || id === name;
    el.style.display = isTarget ? (id === 'board-screen' || id === 'league-detail-screen' ? 'flex' : '') : 'none';
    if (isTarget && (id === 'league-summary-screen' || id === 'weekly-summary-screen')) el.style.display = 'flex';
  });
}
let boardIsActive = false; // true once a draft board has been successfully loaded

function goToDraft() { showScreen('upload'); }
function goToDraftFromLeague() {
  if (boardIsActive) {
    showScreen('board');
  } else {
    showScreen('upload');
  }
}
function goToLeagues() {
  if (!currentUser) { openSignIn(); _pendingAfterSignIn = 'leagues'; return; }
  showScreen('leagues');
  initLeaguesScreen();
}
let _pendingAfterSignIn = null;

// ── State ──
let csvPlayers    = [];
let sleeperByName = {};   // normName  -> { adp, team, id }
let sleeperById   = {};   // player_id -> normName
let draftedPicks  = new Map();  // normName -> actual pick_no (overall)
let draftMeta     = {};
let teamCount     = 12;
let scoringFormat = 'half_ppr';  // 'half_ppr' | 'ppr' | 'std'
let isSuperflex   = false;       // detected from draft settings
let is3RR         = false;       // Third Round Reversal draft format
let draftId       = '';
let platform      = 'sleeper';   // 'sleeper' | 'espn' | 'yahoo'
let espnLeagueId  = '';
const espnCache   = new Map();   // ESPN playerId → normName (persists across polls)
let lastSync       = null;   // Date of last pick sync
let autoTimer      = null;   // setInterval handle
let clockTimer     = null;   // setInterval for clock display
let syncIntervalMs = 30000;  // user-selected polling cadence
let teamWeek17     = {};     // team abbr -> { opp, isHome } for week 17
let adpFieldName   = null;   // detected ADP field name (for header)
let adpRankedCount = 0;      // players with valid ADP
// Draft-only ADP store — never touches sleeperByName so league data stays clean
let draftAdpByNorm    = {};   // normName → { adp, adpRank }
let _sleeperRawPlayers = null; // cached raw /v1/players/nfl response — shared between draft + league
let rawCsvText     = '';     // raw CSV text — persisted to Supabase for session restore

// ── Strength of schedule (ROS / Next 4) ──
// These columns are a property of (NFL team + position), not of the individual player:
// every Jacksonville WR shares one value. Keying by team+pos avoids name matching entirely.
let sosByTeamPos = {};   // "DET|RB" -> { ros, n4 }
function buildSosIndex(players) {
  const idx = {};
  (players || []).forEach(p => {
    if (p.ros == null && p.n4 == null) return;
    const team = p.team ? toSleeperAbbr(p.team.toUpperCase()) : null;
    if (!team || !p.pos) return;
    idx[`${team}|${p.pos}`] = { ros: p.ros ?? null, n4: p.n4 ?? null };
  });
  if (Object.keys(idx).length) {
    sosByTeamPos = idx;
    console.log(`[SOS] indexed ${Object.keys(idx).length} team+position groups`);
  }
}
function lookupSos(team, pos) {
  if (!team || !pos) return null;
  return sosByTeamPos[`${toSleeperAbbr(String(team).toUpperCase())}|${pos}`] || null;
}
// Reuse the weekly matchup thresholds so schedule difficulty reads the same everywhere.
function sosColor(v) { return v == null ? '#374151' : v <= 10 ? '#22c55e' : v <= 21 ? '#eab308' : '#ef4444'; }
function buildSosChips(p) {
  const s = lookupSos(p.team, p.pos);
  const chip = (lbl, v) => v == null
    ? `<span class="sos-chip na"><i>${lbl}</i><b>—</b></span>`
    : `<span class="sos-chip"><i>${lbl}</i><b style="color:${sosColor(v)}">${v}</b></span>`;
  if (!s) return '';
  return `<div class="sos-chips" title="Strength of schedule — 1 = easiest. ROS: rest of season. N4: next four games.">${chip('ROS', s.ros)}${chip('N4', s.n4)}</div>`;
}

// ── Hardcoded 2026 NFL schedule data ──
const NFL_2026 = {
  bye: {
    ARI: 14, ATL: 11, BAL: 13, BUF: 7,  CAR: 5,  CHI: 10,
    CIN: 6,  CLE: 11, DAL: 14, DEN: 10, DET: 6,  GB:  11,
    HOU: 8,  IND: 13, JAX: 7,  KC:  5,  LAC: 7,  LAR: 11,
    LV:  13, MIA: 6,  MIN: 6,  NE:  11, NO:  8,  NYG: 8,
    NYJ: 13, PHI: 10, PIT: 9,  SEA: 11, SF:  8,  TB:  10,
    TEN: 9,  WAS: 7,
  },
  week17: {
    BAL: { opp:'CIN',  isHome:false }, CIN: { opp:'BAL',  isHome:true  },
    NO:  { opp:'ATL',  isHome:false }, ATL: { opp:'NO',   isHome:true  },
    IND: { opp:'CLE',  isHome:false }, CLE: { opp:'IND',  isHome:true  },
    NYG: { opp:'DAL',  isHome:false }, DAL: { opp:'NYG',  isHome:true  },
    PIT: { opp:'TEN',  isHome:false }, TEN: { opp:'PIT',  isHome:true  },
    BUF: { opp:'MIA',  isHome:false }, MIA: { opp:'BUF',  isHome:true  },
    MIN: { opp:'NYJ',  isHome:false }, NYJ: { opp:'MIN',  isHome:true  },
    SEA: { opp:'CAR',  isHome:false }, CAR: { opp:'SEA',  isHome:true  },
    LV:  { opp:'ARI',  isHome:false }, ARI: { opp:'LV',   isHome:true  },
    DET: { opp:'CHI',  isHome:false }, CHI: { opp:'DET',  isHome:true  },
    PHI: { opp:'SF',   isHome:false }, SF:  { opp:'PHI',  isHome:true  },
    HOU: { opp:'GB',   isHome:false }, GB:  { opp:'HOU',  isHome:true  },
    DEN: { opp:'NE',   isHome:false }, NE:  { opp:'DEN',  isHome:true  },
    KC:  { opp:'LAC',  isHome:false }, LAC: { opp:'KC',   isHome:true  },
    LAR: { opp:'TB',   isHome:false }, TB:  { opp:'LAR',  isHome:true  },
    WAS: { opp:'JAX',  isHome:false }, JAX: { opp:'WAS',  isHome:true  },
  },
};

// ── Name normalisation ──
function normName(n) {
  return (n || '').toLowerCase()
    .replace(/[''`]/g, "'")
    .replace(/\s+(jr\.?|sr\.?|ii|iii|iv)$/i, '')
    .replace(/[^a-z0-9' ]/g, '')
    // strip apostrophe at end-of-word before a space or string end
    // e.g. "Tre' Harris" → "tre harris" but "D'Andre" stays "d'andre"
    .replace(/'\s+/g, ' ')
    .replace(/'$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Common nickname aliases — add more as needed
const NAME_ALIASES = {
  'kenneth gainwell':  'kenny gainwell',
  'kenny gainwell':    'kenneth gainwell',
  'gabriel davis':     'gabe davis',
  'gabe davis':        'gabriel davis',
  'robbie chosen':     'odell beckham',
  'marquez valdez-scantling': 'mvs',
  'nicholas singleton': 'nick singleton',
  'nick singleton':    'nicholas singleton',
  'andres borregales': 'andy borregales',
  'andy borregales':   'andres borregales',
  'zonovan knight':    'bam knight',
  'bam knight':        'zonovan knight',
};

// Display name overrides: internal key (normName) → preferred display string
// Use this to show a nickname while keeping the full name for DB matching
const DISPLAY_NAMES = {
  'kenneth gainwell': 'Kenny Gainwell',
  'kenny gainwell':   'Kenny Gainwell',
};

function displayName(csvName) {
  return DISPLAY_NAMES[normName(csvName)] || csvName;
}

function tierHsl(t) {
  // Golden angle (137.508°) maximises perceptual distance between adjacent tiers
  const hue = Math.round(((t - 1) * 137.508) % 360);
  return `hsla(${hue},55%,36%,0.92)`;
}

function lookupSleeper(csvName) {
  const key = normName(csvName);
  if (sleeperByName[key]) return sleeperByName[key];
  // Try known alias
  const aliasKey = NAME_ALIASES[key];
  if (aliasKey && sleeperByName[aliasKey]) return sleeperByName[aliasKey];
  // Try first-two-word prefix
  const prefix = key.split(' ').slice(0, 2).join(' ');
  const found  = Object.entries(sleeperByName).find(([k]) => k.startsWith(prefix));
  return found ? found[1] : null;
}

// Resolve pick number for a CSV player name, checking all name variants
function resolvePickNo(csvName) {
  const key1 = normName(csvName);
  // 1. Direct key
  let pn = draftedPicks.get(key1);
  if (pn !== undefined) return pn;
  // 2. Alias key
  const aliasKey = NAME_ALIASES[key1];
  if (aliasKey) { pn = draftedPicks.get(aliasKey); if (pn !== undefined) return pn; }
  // 3. Sleeper player-ID key (most reliable once the draft starts)
  const sInfo = lookupSleeper(csvName);
  const altKey = sInfo?.id ? sleeperById[sInfo.id] : null;
  if (altKey) { pn = draftedPicks.get(altKey); if (pn !== undefined) return pn; }
  return undefined;
}

function parseDraftId(url) {
  const m = (url || '').match(/\/draft\/[^/]+\/(\d{10,})/);
  if (m) return m[1];
  const digits = (url || '').replace(/[^0-9]/g, '');
  return digits.length >= 10 ? digits.slice(-18) : '';
}

function posClass(pos) {
  return ['QB','RB','WR','TE','K','DEF'].includes(pos) ? `bg-${pos}` : 'bg-UNK';
}

function escHtml(s) {
  return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── CSV ──
document.getElementById('csv-input').addEventListener('change', e => {
  if (e.target.files[0]) loadCSV(e.target.files[0]);
});
const csvDrop = document.getElementById('csv-drop');
csvDrop.addEventListener('dragover', e => { e.preventDefault(); csvDrop.classList.add('drag-over'); });
csvDrop.addEventListener('dragleave', () => csvDrop.classList.remove('drag-over'));
csvDrop.addEventListener('drop', e => {
  e.preventDefault(); csvDrop.classList.remove('drag-over');
  if (e.dataTransfer.files[0]) loadCSV(e.dataTransfer.files[0]);
});

function loadCSV(file) {
  const reader = new FileReader();
  reader.onload = e => { rawCsvText = e.target.result; };
  reader.readAsText(file);
  Papa.parse(file, {
    header: true, skipEmptyLines: true,
    complete: result => {
      const rows = result.data;
      const get = (r, ...names) => {
        const keys = Object.keys(r);
        for (const n of names) {
          const k = keys.find(k => k.replace(/^\uFEFF/, '').trim().toLowerCase() === n.toLowerCase());
          if (k !== undefined) return (r[k] || '').trim();
        }
        return '';
      };

      // Parse all rows; ov may be 0 if no rank column — we'll fix that below
      let parsed = rows.map((r, i) => ({
        ov:   parseInt(get(r,'Overall','overall','Rank','rank') || '0'),
        name: get(r,'Player','player','Name','name'),
        pos:  get(r,'Position','position','Pos','pos').toUpperCase(),
        pr:   parseInt(get(r,'Pos Rank','pos rank','posrank','pos_rank','PosRank','Positional Rank','positional rank') || '0'),
        tier: parseInt(get(r,'Tier','tier') || '0'),
        team: get(r,'Team','team','NFL Team','nfl_team').toUpperCase() || null,
        bye:  parseInt(get(r,'Bye','bye','Bye Week','bye_week') || '0') || null,
        ros:  parseInt(get(r,'ROS','ros','Rest of Season') || '0') || null,
        n4:   parseInt(get(r,'Next 4','next 4','next4','Next4') || '0') || null,
        ppg:  (v => isNaN(v) ? null : v)(parseFloat(get(r,'PPG','ppg','Pts/G'))),
        _row: i,   // preserve original row order for rank fallback
      })).filter(p => p.name);

      // If no rank column found, assign sequential rank from original row order
      const hasRank = parsed.some(p => p.ov > 0);
      if (!hasRank) parsed.forEach((p, i) => { p.ov = i + 1; });

      parsed = parsed.filter(p => p.ov > 0).sort((a, b) => a.ov - b.ov);

      // Auto-compute tiers in buckets of teamCount if no Tier column
      const hasTier = parsed.some(p => p.tier > 0);
      if (!hasTier) parsed.forEach((p, i) => { p.tier = Math.ceil((i + 1) / (teamCount || 12)); });

      buildSosIndex(parsed);
      csvPlayers = parsed;
      document.getElementById('csv-done-msg').textContent = `✓ ${csvPlayers.length} players loaded`;
      csvDrop.classList.add('done');
      checkReady();
    }
  });
}

// Reparse from raw text (used when restoring a saved session)
// leagueMode=true → calls onComplete(parsedArray) instead of setting global csvPlayers
function parseCSVText(text, onComplete, leagueMode = false) {
  Papa.parse(text, {
    header: true, skipEmptyLines: true,
    complete: result => {
      const rows = result.data;
      const get = (r, ...names) => {
        const keys = Object.keys(r);
        for (const n of names) {
          const k = keys.find(k => k.replace(/^\uFEFF/, '').trim().toLowerCase() === n.toLowerCase());
          if (k !== undefined) return (r[k] || '').trim();
        }
        return '';
      };
      let parsed = rows.map((r, i) => ({
        ov:   parseInt(get(r,'Overall','overall','Rank','rank') || '0'),
        name: get(r,'Player','player','Name','name'),
        pos:  get(r,'Position','position','Pos','pos').toUpperCase(),
        pr:   parseInt(get(r,'Pos Rank','pos rank','posrank','pos_rank','PosRank','Positional Rank','positional rank') || '0'),
        tier: parseInt(get(r,'Tier','tier') || '0'),
        team: get(r,'Team','team','NFL Team','nfl_team').toUpperCase() || null,
        bye:  parseInt(get(r,'Bye','bye','Bye Week','bye_week') || '0') || null,
        ros:  parseInt(get(r,'ROS','ros','Rest of Season') || '0') || null,
        n4:   parseInt(get(r,'Next 4','next 4','next4','Next4') || '0') || null,
        ppg:  (v => isNaN(v) ? null : v)(parseFloat(get(r,'PPG','ppg','Pts/G'))),
        _row: i,
      })).filter(p => p.name);
      const hasRank = parsed.some(p => p.ov > 0);
      if (!hasRank) parsed.forEach((p, i) => { p.ov = i + 1; });
      parsed = parsed.filter(p => p.ov > 0).sort((a, b) => a.ov - b.ov);
      const hasTier = parsed.some(p => p.tier > 0);
      if (!hasTier) parsed.forEach((p, i) => { p.tier = Math.ceil((i + 1) / (teamCount || 12)); });
      buildSosIndex(parsed);
      if (leagueMode) {
        if (onComplete) onComplete(parsed);
        return;
      }
      csvPlayers = parsed;
      document.getElementById('csv-done-msg').textContent = `✓ ${csvPlayers.length} players loaded`;
      csvDrop.classList.add('done');
      checkReady();
      if (onComplete) onComplete();
    }
  });
}

// ── Platform detection ──
function detectPlatform(url) {
  if (!url) return null;
  if (/sleeper\.(app|com)/.test(url) || /^\d{15,}$/.test(url.replace(/\s/g,''))) return 'sleeper';
  if (/espn\.com/.test(url)) return 'espn';
  if (/yahoo\.com/.test(url)) return 'yahoo';
  // Bare number that looks like an ESPN league ID (4-10 digits)
  if (/^\d{4,10}$/.test(url.replace(/\s/g,''))) return 'espn';
  return null;
}

function parseESPNLeagueId(url) {
  const m = url.match(/[?&]leagueId=(\d+)/i) || url.match(/\/leagues?\/(\d+)/i);
  if (m) return m[1];
  const digits = url.replace(/\D/g,'');
  return digits.length >= 4 && digits.length <= 12 ? digits : '';
}

// ── URL ──
function onUrlInput() {
  const val  = document.getElementById('draft-url').value.trim();
  const card = document.getElementById('url-card');
  const badge = document.getElementById('platform-badge');
  const detected = detectPlatform(val);

  platform = detected || 'sleeper';

  let resolved = false;
  if (platform === 'espn') {
    espnLeagueId = parseESPNLeagueId(val);
    if (espnLeagueId) {
      draftId = 'ESPN_' + espnLeagueId;  // sentinel so checkReady passes
      document.getElementById('draft-id-display').textContent = `ESPN league ${espnLeagueId}`;
      badge.textContent = 'ESPN'; badge.style.display = ''; badge.style.color = '#e8534a'; badge.style.background = '#2a1419';
      document.getElementById('url-done-msg').style.display = 'block';
      card.classList.add('done');
      resolved = true;
    }
  } else {
    const id = parseDraftId(val);
    if (id) {
      draftId = id; platform = 'sleeper';
      document.getElementById('draft-id-display').textContent = `Sleeper ${id}`;
      badge.textContent = 'SLEEPER'; badge.style.display = ''; badge.style.color = '#a78bfa'; badge.style.background = '#1a1030';
      document.getElementById('url-done-msg').style.display = 'block';
      card.classList.add('done');
      resolved = true;
    }
  }

  if (!resolved) {
    draftId = ''; espnLeagueId = '';
    badge.style.display = 'none';
    document.getElementById('url-done-msg').style.display = 'none';
    card.classList.remove('done');
  }
  checkReady();
}

function checkReady() {
  const hasId = platform === 'espn' ? espnLeagueId.length >= 4 : draftId.length >= 10;
  document.getElementById('gen-btn').classList.toggle('ready', csvPlayers.length > 0 && hasId);
}

// ── League toggle ──
function setTeams(n) {
  teamCount = n;
  document.querySelectorAll('#upload-team-toggle .team-btn').forEach(b =>
    b.classList.toggle('active', parseInt(b.dataset.teams) === n));
}
function setTeamsBoard(n) {
  teamCount = n;
  document.querySelectorAll('#board-team-toggle .team-btn').forEach(b =>
    b.classList.toggle('active', parseInt(b.dataset.teams) === n));
  renderBoard();
}
function setScoring(fmt) {
  scoringFormat = fmt;
  document.querySelectorAll('#upload-scoring-toggle .team-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.scoring === fmt));
}
function setScoringBoard(fmt) {
  scoringFormat = fmt;
  document.querySelectorAll('#board-scoring-toggle .team-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.scoring === fmt));
  renderBoard();
}
function toggle3RR() {
  is3RR = !is3RR;
  document.getElementById('btn-3rr').classList.toggle('active', is3RR);
  renderBoard();
}

function goBack() {
  stopAutoSync();
  boardIsActive = false;
  showScreen('upload');
  document.getElementById('gen-btn').style.display = '';
  document.getElementById('loading').style.display = 'none';
  document.getElementById('error-msg').style.display = 'none';
}

// ── Generate (full load) ──
async function generateBoard() {
  const ready = platform === 'espn' ? espnLeagueId.length >= 4 : draftId.length >= 10;
  if (!csvPlayers.length || !ready) return;
  document.getElementById('gen-btn').style.display = 'none';
  document.getElementById('error-msg').style.display = 'none';
  document.getElementById('loading').style.display = 'flex';

  try {
    await loadSleeperFull();
    showScreen('board');
    boardIsActive = true;
    renderBoard();
    startAutoSync();
    setTimeout(() => { applyBoardZoom(); showSavePrompt(); }, 120);
    // ADP fetches in background — board is already live
    fetchAdpBackground();
  } catch (err) {
    console.error(err);
    document.getElementById('loading').style.display = 'none';
    document.getElementById('gen-btn').style.display = '';
    document.getElementById('error-msg').textContent = '⚠ ' + err.message;
    document.getElementById('error-msg').style.display = 'block';
  }
}

// Multi-proxy fetcher: direct → allorigins/raw → allorigins/get
async function corsGet(url) {
  const tries = [
    () => fetch(url),
    () => fetch(`https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`),
    () => fetch(`https://api.allorigins.win/get?url=${encodeURIComponent(url)}`).then(async r => {
            const w = await r.json(); return new Response(w.contents, { status: 200 }); }),
  ];
  for (let i = 0; i < tries.length; i++) {
    try {
      const r = await tries[i]();
      if (r && r.ok) { console.log(`[ADP] strategy ${i} ok: ${url.split('?')[0]}`); return r; }
    } catch(e) { console.warn(`[ADP] strategy ${i} failed:`, e.message); }
  }
  throw new Error('all CORS strategies exhausted');
}

// ADP background fetch — runs after board is already visible
async function fetchAdpBackground() {
  const statusEl  = document.getElementById('adp-status');
  const spinnerEl = document.getElementById('adp-spinner');
  const lblEl     = document.getElementById('adp-status-lbl');
  if (statusEl) statusEl.style.display = '';

  try {
    const ffcFormat = scoringFormat === 'ppr' ? 'ppr' : scoringFormat === 'std' ? 'standard' : 'half-ppr';
    const fcPpr     = scoringFormat === 'ppr' ? 1 : scoringFormat === 'std' ? 0 : 0.5;
    const ffcUrl    = `https://fantasyfootballcalculator.com/api/v1/adp/${ffcFormat}?teams=${teamCount}&year=2026`;
    const fcUrl     = `https://api.fantasycalc.com/values/current?isDynasty=false&numQbs=1&ppr=${fcPpr}&numTeams=${teamCount}`;

    // Fetch both in parallel; failures are non-fatal
    const [ffcResult, fcResult] = await Promise.allSettled([
      corsGet(ffcUrl).then(r => r.json()),
      corsGet(fcUrl).then(r => r.json()),
    ]);

    // Build lookup maps: normName → adp value
    const ffcMap = new Map();
    const fcMap  = new Map();

    if (ffcResult.status === 'fulfilled') {
      const d = ffcResult.value;
      const players = Array.isArray(d) ? d : (d.players || []);
      console.log(`[ADP] FFC: ${players.length} players. Sample:`, players[0]);
      players.forEach(fp => {
        if (!fp.name || fp.adp == null) return;
        ffcMap.set(normName(fp.name), Number(fp.adp));
      });
    } else { console.warn('[ADP] FFC failed:', ffcResult.reason?.message); }

    if (fcResult.status === 'fulfilled') {
      const players = Array.isArray(fcResult.value) ? fcResult.value : [];
      console.log(`[ADP] FC: ${players.length} players. Sample:`, players[0]);
      players.forEach((fp, i) => {
        const name = fp.player?.name || fp.name;
        if (!name) return;
        const rank = fp.overallRank ?? fp.redraftRank ?? (i + 1);
        fcMap.set(normName(name), rank);
      });
    } else { console.warn('[ADP] FantasyCalc failed:', fcResult.reason?.message); }

    // Merge FFC + FC into draftAdpByNorm — never touch sleeperByName
    draftAdpByNorm = {};

    ffcMap.forEach((adp, key) => { draftAdpByNorm[key] = { adp, adpRank: null }; });

    const maxFfcAdp = ffcMap.size > 0 ? Math.max(...ffcMap.values()) + 1 : 300;
    fcMap.forEach((rank, key) => {
      if (!draftAdpByNorm[key] || draftAdpByNorm[key].adp == null) {
        draftAdpByNorm[key] = { adp: maxFfcAdp + rank, adpRank: null };
      }
    });

    const allRanked = Object.values(draftAdpByNorm)
      .filter(v => v.adp != null).sort((a, b) => a.adp - b.adp);
    allRanked.forEach((e, i) => { e.adpRank = i + 1; });
    adpFieldName   = ffcMap.size > 0 ? `FFC ${ffcFormat}` + (fcMap.size > 0 ? '+FC' : '') : (fcMap.size > 0 ? 'FantasyCalc' : 'unavailable');
    adpRankedCount = allRanked.length;
    console.log(`[ADP] Merged: ${ffcMap.size} FFC + ${fcMap.size} FC players → ${allRanked.length} ranked total`);

    // Re-render board with real ADP data now available
    renderBoard();
  } catch (err) {
    console.warn('[ADP] background fetch error:', err.message);
  } finally {
    if (statusEl) statusEl.style.display = 'none';
  }
}

// Full load: draft meta + all players + picks (ADP fetched separately in background)
async function loadSleeperFull() {
  const setMsg = m => document.getElementById('loading-msg').textContent = m;

  // 1. Draft metadata — branches by platform
  if (platform === 'espn') {
    await loadESPNMeta(setMsg);
  } else {
    setMsg('Fetching draft info…');
    const dRes = await fetch(`https://api.sleeper.app/v1/draft/${draftId}`);
    if (!dRes.ok) throw new Error(`Draft not found (ID: ${draftId}). Check the URL and make sure the draft is public.`);
    draftMeta   = await dRes.json();
    isSuperflex = (draftMeta.settings?.slots_super_flex ?? 0) > 0;
    console.log(`[Sleeper] Format: ${isSuperflex ? 'superflex' : '1QB'}, scoring: ${draftMeta.metadata?.scoring_type}`);
  }

  // 2. Shared player DB — reuse ensureSleeperDb (one fetch, never wipes sleeperByName)
  setMsg('Downloading Sleeper player database (may take a moment)…');
  await ensureSleeperDb(); // no-op if already loaded; populates _sleeperRawPlayers
  const allPlayers = _sleeperRawPlayers || {};

  // Detect ADP field and build draftAdpByNorm — draft-only, never touches sleeperByName
  draftAdpByNorm = {};
  const adpCandidates = scoringFormat === 'ppr' ? ['adp_ppr','adp','adp_half','adp_std']
                      : scoringFormat === 'std' ? ['adp_std','adp','adp_half','adp_ppr']
                      :                           ['adp_half','adp','adp_ppr','adp_std'];
  let detectedAdpField = null;

  for (const [, p] of Object.entries(allPlayers)) {
    if (!p.full_name) continue;
    if (!detectedAdpField && ['QB','RB','WR','TE'].includes(p.position)) {
      for (const f of adpCandidates) {
        const v = Number(p[f]);
        if (p[f] != null && !isNaN(v) && v > 0 && v < 9999) {
          detectedAdpField = f;
          console.log(`[Sleeper] ADP field detected: "${f}" (value=${v}).`);
          break;
        }
      }
    }
    const rawVal = detectedAdpField ? p[detectedAdpField] : null;
    const adpRaw = (rawVal != null && Number(rawVal) < 9999) ? Number(rawVal) : null;
    if (adpRaw != null) draftAdpByNorm[normName(p.full_name)] = { adp: adpRaw, adpRank: null };
  }

  const ranked = Object.entries(draftAdpByNorm)
    .filter(([, v]) => v.adp != null)
    .sort(([, a], [, b]) => a.adp - b.adp);
  ranked.forEach(([key], i) => { draftAdpByNorm[key].adpRank = i + 1; });
  adpFieldName   = detectedAdpField || 'sleeper';
  adpRankedCount = ranked.length;
  console.log(`[Sleeper] ${Object.keys(sleeperByName).length} players indexed. ${ranked.length} with ADP via "${detectedAdpField}".`);

  // 3. Week 17 schedule — hardcoded 2026 data
  teamWeek17 = NFL_2026.week17;
  console.log(`[Sleeper] Week 17: ${Object.keys(teamWeek17).length} teams from hardcoded 2026 LUT`);

  // 4. Initial picks
  setMsg('Fetching draft picks…');
  await fetchPicks();
}

// Lightweight pick refresh (no player DB reload)
async function fetchPicks() {
  if (platform === 'espn') { await fetchPicksESPN(); return; }

  // Sleeper
  const res = await fetch(`https://api.sleeper.app/v1/draft/${draftId}/picks`);
  if (!res.ok) return;
  const picks = await res.json();
  draftedPicks = new Map();
  picks.forEach(pk => {
    const norm = sleeperById[pk.player_id];
    if (norm) draftedPicks.set(norm, pk.pick_no);
  });
  lastSync = new Date();
  updateSyncUI(false);
}

// ── ESPN meta load ──
async function loadESPNMeta(setMsg) {
  setMsg = setMsg || (m => document.getElementById('loading-msg').textContent = m);
  setMsg('Fetching ESPN league info…');
  const url = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/2026/segments/0/leagues/${espnLeagueId}?view=mSettings`;
  const r = await corsGet(url);
  const data = await r.json();
  const s = data.settings || {};
  teamCount   = s.size || teamCount;
  const recPts = s.scoringSettings?.receptionPoints ?? 0.5;
  scoringFormat = recPts >= 1 ? 'ppr' : recPts > 0 ? 'half_ppr' : 'std';
  isSuperflex = (s.rosterSettings?.lineupSlotCounts?.['17'] ?? 0) > 0; // slot 17 = superflex
  draftMeta   = { metadata: { name: s.name || `ESPN League ${espnLeagueId}`, scoring_type: scoringFormat } };
  console.log(`[ESPN] Meta: "${s.name}", ${teamCount} teams, scoring: ${scoringFormat}, superflex: ${isSuperflex}`);
}

// ── ESPN picks fetch ──
async function fetchPicksESPN() {
  try {
    updateSyncUI(true);
    const url = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/2026/segments/0/leagues/${espnLeagueId}?view=mDraftDetail&view=mRoster`;
    const r = await corsGet(url);
    const data = await r.json();

    // Build/update player name cache from rosters (covers all drafted players)
    (data.teams || []).forEach(team => {
      (team.roster?.entries || []).forEach(entry => {
        const pool = entry.playerPoolEntry || {};
        const pi   = pool.playerInfo || pool.player || {};
        const id   = pi.id ?? pi.playerId ?? entry.playerId;
        const full = pi.fullName ?? pi.name ?? `${pi.firstName||''} ${pi.lastName||''}`.trim();
        if (id && full) espnCache.set(id, normName(full));
      });
    });

    // Build draftedPicks; resolve any uncached IDs via public ESPN athlete API
    const picks = data.draftDetail?.picks || [];
    draftedPicks = new Map();
    const uncached = [];
    picks.forEach(pk => {
      const key = espnCache.get(pk.playerId);
      if (key) draftedPicks.set(key, pk.overallPickNumber);
      else uncached.push(pk);
    });

    // Resolve uncached player IDs (batched, fire-and-forget for speed)
    if (uncached.length) {
      await Promise.allSettled(uncached.map(async pk => {
        try {
          const ar = await fetch(`https://site.api.espn.com/apis/common/v3/sports/football/nfl/athletes/${pk.playerId}`);
          if (!ar.ok) return;
          const ad = await ar.json();
          const fullName = ad.athlete?.displayName ?? ad.displayName ?? ad.fullName;
          if (fullName) {
            const key = normName(fullName);
            espnCache.set(pk.playerId, key);
            draftedPicks.set(key, pk.overallPickNumber);
          }
        } catch(e) { /* ignore */ }
      }));
    }

    console.log(`[ESPN] ${picks.length} picks · ${draftedPicks.size} resolved · ${uncached.length} needed athlete lookup`);
    lastSync = new Date();
    updateSyncUI(false);
  } catch(e) {
    console.warn('[ESPN] fetchPicks failed:', e.message);
    updateSyncUI(false);
  }
}

// ── Sync UI ──
function updateSyncUI(syncing) {
  const dot     = document.getElementById('sync-dot');
  const spinner = document.getElementById('sync-spinner');
  const clock   = document.getElementById('sync-clock');
  const btn     = document.getElementById('sync-btn');

  if (syncing) {
    dot.style.display = 'none';
    spinner.style.display = 'block';
    btn.disabled = true;
    btn.style.opacity = '0.4';
  } else {
    spinner.style.display = 'none';
    dot.style.display = 'block';
    btn.disabled = false;
    btn.style.opacity = '1';
  }

  if (lastSync) {
    clock.textContent = lastSync.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', second:'2-digit'});
    // Dot colour: green if <40s, amber if stale
    const age = (Date.now() - lastSync.getTime()) / 1000;
    dot.className = 'sync-dot' + (age > (syncIntervalMs / 1000) * 1.5 ? ' stale' : '');
  }
}

function setSyncInterval(ms) {
  syncIntervalMs = ms;
  // Update active pill
  document.querySelectorAll('#sync-interval-group button').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.ms) === ms);
  });
  // Restart timer with new cadence if already running
  if (autoTimer) startAutoSync();
}

function startAutoSync() {
  stopAutoSync();
  // Tick clock display every 5s (just for freshness dot)
  clockTimer = setInterval(() => updateSyncUI(false), 5000);
  // Full pick refresh at user-selected cadence
  autoTimer = setInterval(async () => {
    updateSyncUI(true);
    await fetchPicks();
    renderBoard();
  }, syncIntervalMs);
}

function stopAutoSync() {
  if (autoTimer)  { clearInterval(autoTimer);  autoTimer  = null; }
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
}

async function manualSync() {
  updateSyncUI(true);
  await fetchPicks();
  renderBoard();
}

// ── Sidebar collapse ──
function toggleSidebar() {
  document.getElementById('board-sidebar').classList.toggle('collapsed');
}

// ── Sidebar ──
function renderSidebar() {
  // Top 10 undrafted players by CSV rank
  const available = csvPlayers.filter(p => resolvePickNo(p.name) === undefined).slice(0, 12);

  if (!available.length) {
    document.getElementById('sidebar-list').innerHTML =
      '<div class="sb-empty">All players drafted</div>';
    return;
  }

  let html = '';
  available.forEach((p, i) => {
    const sInfo   = lookupSleeper(p.name);
    const team    = p.team || sInfo?.team || '';  // CSV team takes priority (more current than Sleeper)
    const bye     = p.bye ?? (team ? (NFL_2026.bye[team] ?? null) : null);  // CSV bye > LUT
    const adpRank = draftAdpByNorm[normName(p.name)]?.adpRank ?? null;
    const wk17data = team ? teamWeek17[team] : null;
    const wk17str  = wk17data
      ? (wk17data.isHome ? 'vs ' : '@ ') + wk17data.opp
      : '—';

    const tierBg = tierHsl(p.tier).replace('0.92)', '0.18)');  // same hue, much lower alpha
    html += `
      <div class="sidebar-player" style="background:${tierBg}">
        <div class="sb-rank">${i + 1}</div>
        <div class="sb-info">
          <div class="sb-name">${escHtml(displayName(p.name))}</div>
          <div class="sb-pos-row">
            <span class="pos-badge">${p.pos}</span>
            ${team ? `<span class="sb-nfl-team">${team}</span>` : ''}
          </div>
          <div class="sb-stats">
            <span class="sb-stat">Rk <b>#${p.ov}</b></span>
            <span class="sb-stat">ADP <b>${adpRank ?? '—'}</b></span>
            <span class="sb-stat">Tier <b>${p.tier}</b></span>
          </div>
          <div class="sb-stats" style="margin-top:2px">
            <span class="sb-stat">Bye <b>${bye ?? '—'}</b></span>
            <span class="sb-stat">Wk17 <b>${wk17str}</b></span>
          </div>
        </div>
      </div>`;
  });

  document.getElementById('sidebar-list').innerHTML = html;
}

// Returns true if round r (0-indexed) flows left→right.
// Normal snake: even r = forward, odd r = backward.
// 3RR: round 3 (r=2) also goes backward, resuming normal snake from round 4.
function getRoundIsForward(r) {
  if (is3RR && r === 2) return false;
  return r % 2 === 0;
}

// ── Render ──
function renderBoard() {
  const tc     = teamCount;
  const rounds = parseInt(document.getElementById('rounds-select').value);
  const total  = tc * rounds;
  const players = csvPlayers.slice(0, total);

  // Header meta
  const draftName   = draftMeta.metadata?.name || `Draft ${draftId}`;
  const scoringType = draftMeta.metadata?.scoring_type || draftMeta.settings?.type || 'half_ppr';
  document.getElementById('board-title').textContent = draftName;
  const adpNote = adpRankedCount > 0
    ? ` · ADP: ${adpFieldName} (${adpRankedCount} players)`
    : ' · ⚠ ADP unavailable';
  document.getElementById('board-meta').textContent =
    `ID: ${draftId}  ·  ${tc}-Team  ·  ${scoringType.replace(/_/g,' ')}  ·  ${rounds} Rounds${adpNote}`;

  // Sync board toggles
  document.querySelectorAll('#board-team-toggle .team-btn').forEach(b =>
    b.classList.toggle('active', parseInt(b.dataset.teams) === tc));

  // Build grid[round][col] — snake order
  const grid = Array.from({length: rounds}, () => Array(tc).fill(null));
  players.forEach((p, idx) => {
    const rank        = idx + 1;
    const round       = Math.ceil(rank / tc) - 1;        // 0-indexed
    const posInRound  = rank - round * tc;                // 1 → tc
    const col         = getRoundIsForward(round)
                          ? posInRound - 1
                          : tc - posInRound;              // 0-indexed
    if (round < rounds) {
      grid[round][col] = { ...p, round: round + 1, pick: posInRound };
    }
  });

  const rowLabelW = 28;
  const gapPx     = 4;
  const minGridW  = rowLabelW + tc * 108 + (tc + 1) * gapPx;
  const colCss    = `${rowLabelW}px repeat(${tc},1fr)`;

  let html = `<div style="min-width:${minGridW}px">`;

  // Column headers
  html += `<div style="display:grid;grid-template-columns:${colCss};gap:${gapPx}px;margin-bottom:4px">`;
  html += `<div></div>`;
  for (let c = 1; c <= tc; c++) {
    html += `<div class="col-header">Team ${c}</div>`;
  }
  html += `</div>`;

  // Find the next unfilled pick slot — scanning by pick_no so keepers (pre-filled slots)
  // don't shift the on-the-clock highlight forward.
  const filledPickNos = new Set(draftedPicks.values());
  let currentPickNo = 1;
  const maxPick = rounds * tc;
  while (filledPickNos.has(currentPickNo) && currentPickNo <= maxPick) currentPickNo++;
  if (currentPickNo > maxPick) currentPickNo = maxPick; // draft complete

  // Rounds
  for (let r = 0; r < rounds; r++) {
    html += `<div style="display:grid;grid-template-columns:${colCss};gap:${gapPx}px;margin-bottom:${gapPx}px">`;
    html += `<div class="round-label-cell">Rd ${r + 1}</div>`;

    const roundIsForward = getRoundIsForward(r);
    const isLastRound    = r === rounds - 1;

    for (let c = 0; c < tc; c++) {
      const p = grid[r][c];
      if (!p) { html += `<div class="pick-card empty"></div>`; continue; }

      // Arrow direction for this card
      const isTurnCard = !isLastRound && (roundIsForward ? c === tc - 1 : c === 0);
      const arrowChar  = isTurnCard ? '↓' : (roundIsForward ? '→' : '←');
      const arrowCls   = isTurnCard ? 'card-arrow arrow-turn' : 'card-arrow';

      // Sleeper match via helper (handles aliases + prefix fallback)
      const key1 = normName(p.name);
      const sInfo = lookupSleeper(p.name);

      const _draftAdp = draftAdpByNorm[normName(p.name)];
      const adp      = _draftAdp?.adp ?? null;
      const adpRank  = _draftAdp?.adpRank ?? null;  // ordinal rank (mirrors Sleeper "RK" column)
      const nflTeam  = p.team || sInfo?.team || '';
      const pickStr  = `${p.round}.${String(p.pick).padStart(2,'0')}`;
      const overallPick = (p.round - 1) * tc + p.pick;
      const bg       = posClass(p.pos);
      // Drafted? check direct name, alias, and Sleeper player ID
      const pickNo    = resolvePickNo(p.name);
      const isDrafted = pickNo !== undefined;

      // Delta (undrafted only): currentPickNo − csvRank
      // +ve = pick clock is past your rank → still available, value
      // −ve = pick clock is before your rank → reaching to take now
      // Delta: only shown on undrafted players once draft is underway
      let deltaHtml = '';
      if (!isDrafted && draftedPicks.size > 0) {
        const diff    = currentPickNo - p.ov;
        const diffStr = diff > 0 ? `+${diff}` : `${diff}`;
        const cls     = diff > 0 ? 'adp-diff-pos' : diff < 0 ? 'adp-diff-neg' : '';
        if (diff !== 0) deltaHtml = `<span class="${cls}">${diffStr}</span>`;
      }

      const adpDisplay = adpRank != null ? `<span class="card-adp-val">${adpRank}</span>` : `<span class="card-adp-na">—</span>`;

      const isOnClock = overallPick === currentPickNo;

      html += `
        <div class="pick-card ${bg}${isDrafted ? ' drafted' : ''}${isOnClock ? ' card-onclock' : ''}">
          <div class="tier-strip" style="background:${tierHsl(p.tier)}">${p.tier}</div>
          <div class="card-body">
            ${(() => { const dn = displayName(p.name); const sp = dn.indexOf(' ');
              const fn = sp >= 0 ? dn.slice(0, sp) : dn;
              const ln = sp >= 0 ? dn.slice(sp + 1) : '';
              return `<div class="card-name"><div class="card-fname">${escHtml(fn)}</div>${ln ? `<div class="card-lname">${escHtml(ln)}</div>` : ''}</div>`; })()}
            <div class="card-pos-team">
              <span class="pos-badge">${p.pos}</span>
              ${nflTeam ? `<span class="card-nfl-team">${nflTeam}</span>` : ''}
            </div>
            <div class="card-ranks">
              <div class="card-ranks-left">
                <span class="rank-val">#${p.ov}</span>
                ${deltaHtml ? `<span class="rank-sep">·</span>${deltaHtml}` : ''}
              </div>
              <span class="card-slot">${pickStr}</span>
            </div>
            <div class="card-adp-row">
              <span class="card-adp-lbl">ADP</span>
              ${adpDisplay}
            </div>
          </div>
          <span class="${arrowCls}">${arrowChar}</span>
        </div>`;
    }
    html += `</div>`;
  }

  html += `</div>`;
  document.getElementById('board-grid').innerHTML = html;
  renderSidebar();
}

// ── Board zoom ──
function applyBoardZoom() {
  const grid = document.getElementById('board-grid');
  if (!grid || !grid.children.length) return;

  // Reset to natural size first so we can measure accurately
  grid.style.zoom = 1;

  requestAnimationFrame(() => {
    const sidebar  = document.getElementById('board-sidebar');
    const headerEl = document.querySelector('.board-header');
    const sidebarW = sidebar ? sidebar.offsetWidth : 0;
    const headerH  = headerEl ? headerEl.offsetHeight : 50;
    const availW   = window.innerWidth  - sidebarW - 24;
    const availH   = window.innerHeight - headerH  - 40;
    const gridW    = grid.scrollWidth;
    const gridH    = grid.scrollHeight;
    if (!gridW || !gridH) return;

    if (window.innerWidth <= 700) {
      // Mobile: start zoomed out enough to see the full board width; user can pinch from there.
      const mobileZoom = Math.max(0.25, Math.min(availW / gridW, 1));
      grid.style.zoom = mobileZoom;
      const slider = document.getElementById('zoom-slider');
      if (slider) slider.value = Math.round(mobileZoom * 100);
      const pct = document.getElementById('zoom-pct');
      if (pct) pct.textContent = Math.round(mobileZoom * 100) + '%';
      return;
    }

    // Desktop: fit the entire board in the viewport, min 0.65 so cards stay readable
    const zoom = Math.max(0.65, Math.min(availW / gridW, availH / gridH, 1));
    grid.style.zoom = zoom;
    const slider = document.getElementById('zoom-slider');
    const pct    = document.getElementById('zoom-pct');
    if (slider) slider.value = Math.round(zoom * 100);
    if (pct)    pct.textContent = Math.round(zoom * 100) + '%';
  });
}

function setManualZoom(val) {
  const grid = document.getElementById('board-grid');
  if (grid) grid.style.zoom = val / 100;
  const pct = document.getElementById('zoom-pct');
  if (pct) pct.textContent = val + '%';
}

// Re-fit on window resize (debounced)
let _zoomResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(_zoomResizeTimer);
  _zoomResizeTimer = setTimeout(applyBoardZoom, 150);
});

// ── Supabase ──
const SUPABASE_URL = 'https://vebpvmerzpoimlgaibtp.supabase.co';
const SUPABASE_KEY = 'sb_publishable_mB128xPNpyaj6xYoUNut8A_QU9I9qx9';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
});
let currentUser      = null;
let currentSessionId = null;

// Initialize auth after DOM is fully ready — avoids timing bug where IIFE
// runs before auth bar elements exist in the document
window.addEventListener('load', async () => {
  const { data: { session } } = await sb.auth.getSession();
  currentUser = session?.user ?? null;
  updateAuthUI();
  // In regular season, default to leagues view for signed-in users
  if (currentUser) { showScreen('leagues'); initLeaguesScreen(); }
});

sb.auth.onAuthStateChange((event, session) => {
  currentUser = session?.user ?? null;
  updateAuthUI();
  if (event === 'PASSWORD_RECOVERY') {
    document.getElementById('signin-modal').classList.add('open');
    showAuthScreen('auth-new-password');
  }
  if ((event === 'SIGNED_IN') && _pendingAfterSignIn) {
    const dest = _pendingAfterSignIn;
    _pendingAfterSignIn = null;
    if (dest === 'leagues') { closeSignIn(); showScreen('leagues'); initLeaguesScreen(); }
  }
});

function updateAuthUI() {
  const on = !!currentUser;
  document.querySelectorAll('.auth-signed-in').forEach(el => el.style.display = on ? '' : 'none');
  document.querySelectorAll('.auth-signed-out').forEach(el => el.style.display = on ? 'none' : '');
  const box = document.getElementById('auth-email-box');
  if (on && box) box.textContent = currentUser.email;
}

// Sign-in modal
const AUTH_SCREENS = ['auth-signin','auth-signup','auth-forgot','auth-confirm','auth-new-password'];
function showAuthScreen(id) {
  AUTH_SCREENS.forEach(s => {
    const el = document.getElementById(s);
    if (el) el.style.display = s === id ? '' : 'none';
  });
}

function openSignIn() {
  document.getElementById('signin-modal').classList.add('open');
  showAuthScreen('auth-signin');
  document.getElementById('auth-email').value = '';
  document.getElementById('auth-password').value = '';
}
function closeSignIn() { document.getElementById('signin-modal').classList.remove('open'); }

async function doSignIn() {
  const email    = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!email || !password) { showToast('Enter your email and password.'); return; }
  const btn = document.getElementById('signin-btn');
  btn.textContent = 'Signing in…'; btn.disabled = true;
  try {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    closeSignIn();
  } catch(e) {
    showToast(e.message.includes('Invalid') ? 'Wrong email or password.' : e.message);
  } finally {
    btn.textContent = 'Sign In'; btn.disabled = false;
  }
}

async function doSignUp() {
  const email    = document.getElementById('auth-email-up').value.trim();
  const password = document.getElementById('auth-password-up').value;
  if (!email || !password) { showToast('Enter your email and password.'); return; }
  if (password.length < 6) { showToast('Password must be at least 6 characters.'); return; }
  const btn = document.getElementById('signup-btn');
  btn.textContent = 'Creating…'; btn.disabled = true;
  try {
    const { error: signUpError } = await sb.auth.signUp({ email, password });
    if (signUpError) throw signUpError;

    // Sign in immediately — reliable regardless of Supabase's session state after signup
    const { error: signInError } = await sb.auth.signInWithPassword({ email, password });
    if (signInError) {
      if (signInError.message.toLowerCase().includes('confirm')) {
        showAuthConfirm('📬', 'One more step', `Check your inbox and click the confirmation link for ${email}, then come back to sign in.`);
      } else {
        throw signInError;
      }
      return;
    }

    closeSignIn();
    showToast('Welcome to The Draft Room!');
  } catch(e) {
    showToast(e.message);
  } finally {
    btn.textContent = 'Create Account'; btn.disabled = false;
  }
}

async function doForgotPassword() {
  const email = document.getElementById('auth-email-reset').value.trim();
  if (!email) { showToast('Enter your email.'); return; }
  const btn = document.getElementById('reset-btn');
  btn.textContent = 'Sending…'; btn.disabled = true;
  try {
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: window.location.href });
    if (error) throw error;
    showAuthConfirm('✉️', 'Reset email sent', 'Check your inbox for a password reset link.');
  } catch(e) {
    showToast(e.message);
  } finally {
    btn.textContent = 'Send Reset Email'; btn.disabled = false;
  }
}

async function doUpdatePassword() {
  const password = document.getElementById('auth-new-pw').value;
  if (password.length < 6) { showToast('Password must be at least 6 characters.'); return; }
  const btn = document.getElementById('update-pw-btn');
  btn.textContent = 'Saving…'; btn.disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
    closeSignIn();
    showToast('Password updated — you\'re signed in!');
  } catch(e) {
    showToast(e.message);
  } finally {
    btn.textContent = 'Save Password'; btn.disabled = false;
  }
}

function showAuthConfirm(icon, title, msg) {
  document.getElementById('auth-confirm-icon').textContent = icon;
  document.getElementById('auth-confirm-title').textContent = title;
  document.getElementById('auth-confirm-msg').textContent = msg;
  showAuthScreen('auth-confirm');
}

async function authSignOut() {
  await sb.auth.signOut();
  currentUser = null; currentSessionId = null;
  updateAuthUI();
  showToast('Signed out');
}

// My Drafts modal
async function openMyDrafts() {
  document.getElementById('mydrafts-modal').classList.add('open');
  await renderSessionsList();
}
function closeMyDrafts() { document.getElementById('mydrafts-modal').classList.remove('open'); }

async function renderSessionsList() {
  const c = document.getElementById('sessions-list-el');
  c.innerHTML = '<div class="sessions-empty">Loading…</div>';
  if (!currentUser) { c.innerHTML = '<div class="sessions-empty">Sign in to see your drafts.</div>'; return; }
  const { data, error } = await sb.from('draft_sessions')
    .select('id,name,platform,draft_id,updated_at')
    .order('updated_at', { ascending: false });
  if (error || !data?.length) { c.innerHTML = '<div class="sessions-empty">No saved drafts yet.</div>'; return; }
  c.innerHTML = data.map(s => `
    <div class="session-card" onclick="loadSession('${s.id}')">
      <div class="session-info">
        <div class="session-name">${escHtml(s.name)}</div>
        <div class="session-meta">${(s.platform||'sleeper').toUpperCase()} · ${escHtml(s.draft_id||'—')} · ${new Date(s.updated_at).toLocaleDateString()}</div>
      </div>
      <button class="session-del" onclick="event.stopPropagation();deleteSession('${s.id}')" title="Delete">🗑</button>
    </div>`).join('');
}

async function loadSession(id) {
  const { data, error } = await sb.from('draft_sessions').select('*').eq('id', id).single();
  if (error || !data) { showToast('Could not load draft.'); return; }
  currentSessionId = data.id;
  platform      = data.platform || 'sleeper';
  draftId       = data.draft_id || '';
  teamCount     = data.team_count || 12;
  scoringFormat = data.scoring_format || 'half_ppr';
  isSuperflex   = data.is_superflex || false;
  rawCsvText    = data.csv_data || '';
  if (rawCsvText) parseCSVText(rawCsvText, () => {
    if (draftId || espnLeagueId) generateBoard();
  });
  setTeams(teamCount);
  setScoring(scoringFormat);
  // Reconstruct the full URL so onUrlInput parses it exactly as if the user typed it
  const restoredUrl = platform === 'sleeper' && draftId
    ? `https://sleeper.app/draft/nfl/${draftId}`
    : draftId || '';
  document.getElementById('draft-url').value = restoredUrl;
  onUrlInput();
  closeMyDrafts();
  showToast(`Loaded: ${data.name}`);
}

async function deleteSession(id) {
  if (!confirm('Delete this draft?')) return;
  await sb.from('draft_sessions').delete().eq('id', id);
  if (currentSessionId === id) currentSessionId = null;
  await renderSessionsList();
  showToast('Draft deleted');
}

// Save prompt
function showSavePrompt() {
  const p = document.getElementById('save-prompt');
  document.getElementById('save-name-input').value =
    draftMeta?.metadata?.name || 'My Draft';
  p.classList.add('show');
  setTimeout(() => p.classList.remove('show'), 10000);
}
function hideSavePrompt() { document.getElementById('save-prompt').classList.remove('show'); }

async function doSaveSession() {
  if (!currentUser) { closeSignIn(); openSignIn(); return; }
  const name = document.getElementById('save-name-input').value.trim() || 'My Draft';
  const payload = {
    user_id: currentUser.id, name, platform,
    draft_id: draftId || espnLeagueId,
    team_count: teamCount, scoring_format: scoringFormat,
    is_superflex: isSuperflex, csv_data: rawCsvText,
    updated_at: new Date().toISOString(),
  };
  if (currentSessionId) {
    const { error } = await sb.from('draft_sessions').update(payload).eq('id', currentSessionId);
    if (!error) { hideSavePrompt(); showToast('Draft saved ✓'); }
    else showToast('Save failed.');
  } else {
    const { data, error } = await sb.from('draft_sessions').insert(payload).select().single();
    if (!error) { currentSessionId = data.id; hideSavePrompt(); showToast('Draft saved ✓'); }
    else showToast('Save failed.');
  }
}

// ════════════════════════════════════════════════════════
// ── LEAGUE MANAGEMENT ──────────────────────────────────
// ════════════════════════════════════════════════════════

// League state
let leagueSleeperUsername = '';
let leagueList            = [];   // raw Sleeper league objects
let leagueRosters         = [];   // current league rosters
let leagueUsers           = [];   // current league users
let leagueProjections     = {};   // player_id → pts for current week
let leagueMeta            = {};   // current league meta
let leagueCsvPlayers      = [];   // CSV rankings uploaded for league view
let wirePositionFilter    = 'ALL';
let leagueMyRosterId      = null; // roster_id for currentUser
let currentLeagueId       = null; // tracks which league is loaded — skip re-fetch on same league
let leagueMatchups        = [];   // this week's matchup rows for the open league (all rosters)
let leagueWeek            = null; // NFL week those matchup rows belong to
let _ldMatchupKey         = null; // leagueId:week guard so we don't refetch needlessly
// Which board the league-detail screen shows: season-long tiers, or this week's lineups.
let ldBoardMode = (() => { try { return localStorage.getItem('dr_ld_mode') || 'season'; } catch(_) { return 'season'; } })();
let allLeaguesCache       = {};   // leagueId → { rosters, users, projections, csvPlayers, myRosterId, loaded }
let mySleeperUserId       = null; // cached Sleeper user_id for identifying "my" roster across leagues

// ── Supabase profile helpers ──
// NOTE: Run this SQL once in your Supabase SQL editor:
// CREATE TABLE IF NOT EXISTS user_profiles (
//   user_id UUID PRIMARY KEY REFERENCES auth.users(id),
//   sleeper_username TEXT,
//   updated_at TIMESTAMPTZ DEFAULT now()
// );
// ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
// CREATE POLICY "own profile" ON user_profiles FOR ALL USING (auth.uid() = user_id);

async function loadSleeperUsername() {
  if (!currentUser) return null;
  const { data } = await sb.from('user_profiles').select('sleeper_username').eq('user_id', currentUser.id).maybeSingle();
  return data?.sleeper_username || null;
}

async function persistSleeperUsername(username) {
  if (!currentUser) return;
  await sb.from('user_profiles').upsert({ user_id: currentUser.id, sleeper_username: username, updated_at: new Date().toISOString() });
}

// ── Leagues screen init ──
async function initLeaguesScreen() {
  const errEl   = document.getElementById('username-error');
  const loadEl  = document.getElementById('leagues-loading');
  const emptyEl = document.getElementById('leagues-empty');
  const cardCon = document.getElementById('league-cards-container');
  const uCard   = document.getElementById('username-card');

  errEl.style.display = 'none';
  loadEl.style.display = 'none';
  emptyEl.style.display = 'none';
  cardCon.innerHTML = '';

  const saved = await loadSleeperUsername();
  if (saved) {
    leagueSleeperUsername = saved;
    document.getElementById('sleeper-username-input').value = saved;
    uCard.style.display = 'none';
    await fetchAndRenderLeagues(saved);
  } else {
    uCard.style.display = '';
  }
}

async function saveUsername() {
  const val = document.getElementById('sleeper-username-input').value.trim();
  const errEl = document.getElementById('username-error');
  errEl.style.display = 'none';
  if (!val) return;

  // Validate — try fetching user from Sleeper
  document.getElementById('username-error').style.display = 'none';
  const res = await fetch(`https://api.sleeper.app/v1/user/${val}`);
  if (!res.ok || (await res.clone().json()) === null) {
    errEl.textContent = 'Sleeper username not found.';
    errEl.style.display = '';
    return;
  }
  leagueSleeperUsername = val;
  await persistSleeperUsername(val);
  document.getElementById('username-card').style.display = 'none';
  await fetchAndRenderLeagues(val);
}

// ── Fetch leagues and render list ──
async function fetchAndRenderLeagues(username) {
  const loadEl  = document.getElementById('leagues-loading');
  const emptyEl = document.getElementById('leagues-empty');
  const cardCon = document.getElementById('league-cards-container');
  loadEl.style.display = '';
  cardCon.innerHTML = '';

  try {
    const userRes = await fetch(`https://api.sleeper.app/v1/user/${username}`);
    const user    = await userRes.json();
    if (!user?.user_id) throw new Error('User not found');

    const season = new Date().getFullYear();
    const lgRes  = await fetch(`https://api.sleeper.app/v1/user/${user.user_id}/leagues/nfl/${season}`);
    leagueList   = await lgRes.json() || [];

    loadEl.style.display = 'none';
    if (!leagueList.length) { emptyEl.style.display = ''; return; }

    // Default view is weekly start/sit
    openWeeklySummary();
  } catch(e) {
    loadEl.style.display = 'none';
    emptyEl.textContent  = 'Could not load leagues: ' + e.message;
    emptyEl.style.display = '';
  }
}

// ── Ensure Sleeper player DB is loaded (fetch once, reused across draft + leagues) ──
// Offensive fantasy positions we care about (IDP excluded for now)
const OFFENSE_POSITIONS = new Set(['QB','RB','WR','TE','K']);

// Returns the canonical fantasy position for a player, or null if non-offensive.
// Handles multi-position players like Travis Hunter (WR + CB → WR).
function offensePos(p) {
  const fps = p.fantasy_positions || (p.position ? [p.position] : []);
  // Prefer offensive position if player is tagged with multiple (e.g. Travis Hunter)
  for (const pos of fps) {
    if (OFFENSE_POSITIONS.has(pos)) return pos;
  }
  return null; // purely defensive / special teams non-K
}

let _sleeperDbLoading = null;
// Sleeper's player database is several MB, so it is kept in IndexedDB for 30 minutes instead of being downloaded on every visit.
// A stale copy is still used if the network fails.
const PLAYERS_DB_TTL_MS = 30 * 60 * 1000;
function _idbOpen() {
  return new Promise((resolve, reject) => {
    const rq = indexedDB.open('draftroom-cache', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function _idbGet(key) {
  const db = await _idbOpen();
  return new Promise((resolve, reject) => { const r = db.transaction('kv').objectStore('kv').get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
async function _idbSet(key, val) {
  const db = await _idbOpen();
  return new Promise((resolve, reject) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}
async function cachedPlayersDb() {
  let hit = null;
  try { hit = await _idbGet('players_nfl'); } catch (_) {}
  if (hit && hit.data && Date.now() - hit.at < PLAYERS_DB_TTL_MS) return hit.data;
  try {
    const res = await fetch('https://api.sleeper.app/v1/players/nfl');
    const data = await res.json();
    _idbSet('players_nfl', { at: Date.now(), data }).catch(() => {});
    return data;
  } catch (e) {
    if (hit && hit.data) return hit.data;
    throw e;
  }
}

async function ensureSleeperDb() {
  if (Object.keys(sleeperById).length > 0) return; // already loaded
  if (_sleeperDbLoading) return _sleeperDbLoading;  // in-flight
  _sleeperDbLoading = (async () => {
    const all = await cachedPlayersDb();
    _sleeperRawPlayers = all; // cache for draft ADP detection
    for (const [pid, p] of Object.entries(all)) {
      if (!p.full_name) continue;
      const pos = offensePos(p);
      if (!pos) {
        // Skip purely defensive / ST players — don't let them pollute normName keys
        // (e.g. Josh Allen DE won't overwrite Josh Allen QB)
        sleeperById[pid] = normName(p.full_name); // still index by pid for roster lookups
        continue;
      }
      const key = normName(p.full_name);
      const entry = { adp: null, adpRank: null, bye: null, team: p.team || null, pos, id: pid, fullName: p.full_name || null };
      if (!sleeperByName[key]) {
        sleeperByName[key] = entry;
      } else if (p.team && !sleeperByName[key].team) {
        // Prefer the player who's actually on an active roster (avoids ghost WR beating rostered RB)
        sleeperByName[key] = entry;
      }
      sleeperById[pid] = key;
    }
  })();
  return _sleeperDbLoading;
}

// Fetch this week's matchup rows for the open league (all rosters, not just mine).
// They carry each team's starters, live points, and the matchup_id that pairs opponents.
async function ensureLeagueMatchups(lg, week) {
  try {
    const r  = await resolveNflWeek();
    const wk = week ?? r.week, yr = r.year;
    const key = `${lg.league_id}:${wk}`;
    if (_ldMatchupKey === key && leagueMatchups.length) return;
    await fetchGameKickoffs(wk, yr);   // lock data for this week
    const m = await fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/matchups/${wk}`).then(r => r.json());
    leagueMatchups = Array.isArray(m) ? m : [];
    leagueWeek     = wk;
    _ldMatchupKey  = key;
  } catch(_) { /* leave whatever we had; the board degrades to no locks */ }
}

// The waiver-wire sidebar follows the Season / Weekly toggle: season rank in Season mode,
// this week's rank in Weekly mode. If no weekly file is loaded there is nothing to rank
// by, so Weekly mode falls back to the season list and says so.
function syncWireSubtitle() {
  const sub = document.getElementById('ld-wire-sub');
  if (!sub) return;
  sub.textContent = ldBoardMode !== 'weekly' ? 'Top available by rank'
                  : weeklyHasRankings        ? 'Top available by weekly rank'
                  :                            'Top available by season rank';
}

// Season / Weekly board toggle
function setLdBoardMode(mode) {
  ldBoardMode = mode === 'weekly' ? 'weekly' : mode === 'race' ? 'race' : 'season';
  try { localStorage.setItem('dr_ld_mode', ldBoardMode); } catch(_) {}
  const sb = document.getElementById('ldw-btn-season'), wb = document.getElementById('ldw-btn-weekly'), rb = document.getElementById('ldw-btn-race');
  if (sb) sb.classList.toggle('active', ldBoardMode === 'season');
  if (wb) wb.classList.toggle('active', ldBoardMode === 'weekly');
  if (rb) rb.classList.toggle('active', ldBoardMode === 'race');
  document.getElementById('ld-team-grid')?.classList.toggle('pr-mode', ldBoardMode === 'race');
  syncWireSubtitle();
  if (ldBoardMode === 'weekly' && leagueMeta?.league_id) {
    ensureLeagueMatchups(leagueMeta, leagueWeek).then(renderLeagueDetail);
  }
  renderLeagueDetail();
}

// ── League detail load ──
async function loadLeagueDetail(lg) {
  showScreen('league-detail');

  // If returning to the same league already in memory, just re-render — no fetch needed
  setLdBoardMode(ldBoardMode);   // sync the toggle buttons to the persisted mode
  if (lg.league_id === currentLeagueId && leagueRosters.length > 0) {
    leagueMeta = lg;
    renderLeagueDetail();
    renderWaiverWire();
    if (ldBoardMode === 'weekly') ensureLeagueMatchups(lg, leagueWeek).then(renderLeagueDetail);
    return;
  }

  currentLeagueId = lg.league_id;
  leagueMeta = lg;
  document.getElementById('ld-league-name').textContent = lg.name;
  const scoring = lg.scoring_settings?.rec === 1 ? 'PPR' : lg.scoring_settings?.rec === 0.5 ? '½PPR' : 'Std';
  document.getElementById('ld-meta').textContent = `${lg.total_rosters}-team · ${scoring}`;
  document.getElementById('ld-team-grid').innerHTML = '<div style="color:#374151;font-size:12px;padding:20px">Loading rosters…</div>';
  document.getElementById('wire-list').innerHTML = '';
  // Clear rankings for a fresh league load; try to reload from Supabase
  leagueCsvPlayers = [];
  const statusEl = document.getElementById('ld-rankings-status');
  if (statusEl) { statusEl.textContent = ''; statusEl.style.color = '#374151'; }
  document.querySelector('.ld-upload-btn').textContent = '↑ Upload rankings';

  try {
    // Ensure player DB + load saved rankings + fetch rosters all in parallel
    const season = new Date().getFullYear();
    const [, , wk, rosterRes, userRes] = await Promise.all([
      ensureSleeperDb(),
      loadLeagueRankings().catch(() => false),
      resolveNflWeek(),
      fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/rosters`),
      fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/users`),
    ]);
    leagueRosters  = await rosterRes.json();
    leagueUsers    = await userRes.json();

    const week = wk.week;
    const scoringKey = lg.scoring_settings?.rec === 1 ? 'pts_ppr'
                     : lg.scoring_settings?.rec === 0.5 ? 'pts_half_ppr' : 'pts_std';

    // Projections — non-fatal if unavailable (preseason, or early in a new week)
    leagueProjections = adjustProjectionsForLeague(lg,
      await fetchWeekProjections(weeklyNflYear || season, week, scoringKey, lg));

    // Find which roster is mine (match owner_id to currentUser's Sleeper id via username)
    leagueMyRosterId = null;
    if (leagueSleeperUsername) {
      try {
        const meRes = await fetch(`https://api.sleeper.app/v1/user/${leagueSleeperUsername}`);
        const meData = await meRes.json();
        const myUserId = meData?.user_id;
        const myUserEntry = leagueUsers.find(u => u.user_id === myUserId);
        if (myUserEntry) {
          const myRoster = leagueRosters.find(r => r.owner_id === myUserId);
          if (myRoster) leagueMyRosterId = myRoster.roster_id;
        }
      } catch(_) {}
    }

    await ensureLeagueMatchups(lg, week);
    renderLeagueDetail();
  } catch(e) {
    document.getElementById('ld-team-grid').innerHTML = `<div style="color:#f87171;font-size:12px;padding:20px">Error: ${escHtml(e.message)}</div>`;
  }
}

// ── CSV upload for league view ──
function setRankingsStatus(players, updatedAt) {
  const el = document.getElementById('ld-rankings-status');
  if (!el) return;
  const dateStr = updatedAt ? ` · ${new Date(updatedAt).toLocaleDateString()}` : '';
  el.textContent = `✓ ${players.length} ranked${dateStr}`;
  el.style.color = '#4ade80';
  document.querySelector('.ld-upload-btn').textContent = '↑ Update rankings';
}

async function saveLeagueRankings(csvText) {
  if (!currentUser || !leagueMeta?.league_id) return;
  try {
    await sb.from('league_rankings').upsert({
      user_id:    currentUser.id,
      league_id:  leagueMeta.league_id,
      csv_data:   csvText,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id,league_id' });
  } catch(e) { console.warn('[Rankings] save failed:', e.message); }
}

async function loadLeagueRankings() {
  if (!currentUser || !leagueMeta?.league_id) return false;
  try {
    const { data } = await sb.from('league_rankings')
      .select('csv_data, updated_at')
      .eq('user_id',   currentUser.id)
      .eq('league_id', leagueMeta.league_id)
      .single();
    if (!data?.csv_data) return false;
    return new Promise(resolve => {
      parseCSVText(data.csv_data, players => {
        leagueCsvPlayers = players;
        setRankingsStatus(players, data.updated_at);
        resolve(true);
      }, true);
    });
  } catch(e) { return false; }
}

function onLeagueCsvUpload(evt) {
  const file = evt.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const csvText = e.target.result;
    parseCSVText(csvText, async (players) => {
      leagueCsvPlayers = players;
      setRankingsStatus(players, new Date().toISOString());
      await saveLeagueRankings(csvText);
      renderLeagueDetail();
    }, true);
  };
  reader.readAsText(file);
}

// ── Slot assignment ──
// rosterPositions: array like ["QB","RB","RB","WR","WR","FLEX","SUPER_FLEX","TE","K","DEF","BN","BN"...]
function assignSlots(playerObjs, rosterPositions) {
  // playerObjs: { name, pos, rank (null if unranked), projPts, pid, team, tier }
  const starters = rosterPositions.filter(s => s !== 'BN' && s !== 'IR');
  const benchCount = rosterPositions.filter(s => s === 'BN').length;

  // Helpers
  const pool = playerObjs.map(p => ({ ...p, _used: false }));
  const take = (posFn, sortFn) => {
    const found = pool.find(p => !p._used && posFn(p));
    if (!found) return null;
    const candidates = pool.filter(p => !p._used && posFn(p)).sort(sortFn);
    const picked = candidates[0];
    picked._used = true;
    return picked;
  };
  const byRank = (a, b) => (a.rank ?? 9999) - (b.rank ?? 9999);
  const byProj = (a, b) => (b.projPts ?? -1) - (a.projPts ?? -1);

  const isQB   = p => p.pos === 'QB';
  const isRB   = p => p.pos === 'RB';
  const isWR   = p => p.pos === 'WR';
  const isTE   = p => p.pos === 'TE';
  const isK    = p => p.pos === 'K';
  const isDEF  = p => p.pos === 'DEF';
  const isFlex = p => ['RB','WR','TE'].includes(p.pos);

  const assigned = [];

  const fillSlots = (slotName) => {
    const count = starters.filter(s => s === slotName).length;
    return count;
  };

  // Fill order: QB → RB → WR → TE → SUPER_FLEX (QB-priority) → FLEX → K → DEF
  const order = ['QB','RB','WR','TE','SUPER_FLEX','FLEX','K','DEF'];
  const slotCounts = {};
  starters.forEach(s => { slotCounts[s] = (slotCounts[s] || 0) + 1; });

  order.forEach(slot => {
    const n = slotCounts[slot] || 0;
    for (let i = 0; i < n; i++) {
      let p = null;
      if (slot === 'QB')        p = take(isQB,  byRank);
      else if (slot === 'RB')   p = take(isRB,  byRank);
      else if (slot === 'WR')   p = take(isWR,  byRank);
      else if (slot === 'TE')   p = take(isTE,  byRank);
      else if (slot === 'K')    p = take(isK,   byProj);
      else if (slot === 'DEF')  p = take(isDEF, byProj);
      else if (slot === 'SUPER_FLEX') {
        // QB-first; fall back to best RB/WR/TE by rank
        p = take(isQB, byRank) || take(isFlex, byRank);
      }
      else if (slot === 'FLEX') {
        p = take(isFlex, byRank);
      }
      if (p) assigned.push({ ...p, slot, bench: false });
    }
  });

  // Bench — remaining, ranked players first then by proj
  const bench = pool.filter(p => !p._used)
    .sort((a, b) => {
      if (a.rank != null && b.rank != null) return a.rank - b.rank;
      if (a.rank != null) return -1;
      if (b.rank != null) return 1;
      return (b.projPts ?? -1) - (a.projPts ?? -1);
    })
    .map(p => ({ ...p, slot: 'BN', bench: true }));

  return [...assigned, ...bench];
}

// ── Render league detail ──
function calcAvg(vals) {
  return vals.length ? (vals.reduce((s, v) => s + v, 0) / vals.length).toFixed(1) : null;
}
function stdDev(vals) {
  if (vals.length < 2) return null;
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  return Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length).toFixed(1);
}

// An unranked STARTER at a skill position is a hole, but dropping him from the average
// made the team look better than it is. Give him one tier worse than anything in the
// loaded rankings so he drags the average down proportionately. Derived from the data,
// not hardcoded, because tier granularity differs between ranking files. K and DEF stay
// excluded (a rankings file with no kickers would otherwise shift every team equally),
// and the bench is left as ranked-players-only on purpose.
const SYNTH_TIER_POS = new Set(['QB','RB','WR','TE']);
function syntheticTierFor(csvPlayers) {
  const mx = (csvPlayers || []).reduce((m, p) => (p.tier != null && p.tier > m ? p.tier : m), 0);
  return mx > 0 ? mx + 1 : null;
}

// Rank every roster in a league by average starter tier (lower = better).
// Returns entries sorted best→worst with .rank already assigned. This is the single
// source of truth for both the league detail board and the at-a-glance summary chips.
function computeTierStandings(rosterPositions, rosters, csvPlayers, projections) {
  const synth = syntheticTierFor(csvPlayers);
  const rosterScores = [];
  (rosters || []).forEach(roster => {
    const players  = buildRosterPlayersFrom(roster, csvPlayers, projections);
    const slots    = assignSlots(players, rosterPositions);
    slots.forEach(pl => {
      pl.effTier = pl.tier != null ? pl.tier
        : (!pl.bench && synth != null && SYNTH_TIER_POS.has(pl.pos)) ? synth
        : null;
      pl.tierSynthetic = pl.tier == null && pl.effTier != null;
    });
    const starters   = slots.filter(pl => !pl.bench);
    const score      = starters.reduce((sum, pl) => sum + (pl.rank ?? 300), 0);
    const tieredVals = starters.filter(pl => pl.effTier != null).map(pl => pl.effTier);
    rosterScores.push({ roster, players, slots, score,
      avgTier: calcAvg(tieredVals), sdTier: stdDev(tieredVals),
      synthCount: starters.filter(pl => pl.tierSynthetic).length });
  });

  // Sort by avgTier ascending (lower = better); nulls last
  rosterScores.sort((a, b) => {
    if (a.avgTier == null && b.avgTier == null) return 0;
    if (a.avgTier == null) return 1;
    if (b.avgTier == null) return -1;
    return parseFloat(a.avgTier) - parseFloat(b.avgTier);
  });
  rosterScores.forEach((rs, i) => { rs.rank = i + 1; });
  return rosterScores;
}

// ── My team's standing in one league, for the summary table + card headers ──
// Prefers that league's own saved rankings so the chip always agrees with the number
// shown inside the league detail view; falls back to the global season upload, which
// is what the weekly cache has (loadOneLeagueWeekly does not fetch per-league rankings).
function myTierStanding(lg, data) {
  if (!data?.loaded) return undefined;              // still loading
  if (!data.myRosterId) return null;
  if ('_standing' in data) return data._standing;   // memoised: rebuildSummaryBar re-runs a lot
  const pool = (data.csvPlayers && data.csvPlayers.length)
    ? data.csvPlayers
    : (typeof weeklySeasonPlayers !== 'undefined' ? weeklySeasonPlayers : []);
  let out = null;
  if (pool.length) {
    const rp = lg.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN'];
    const st = computeTierStandings(rp, data.rosters, pool, data.projections || {});
    const mine = st.find(r => r.roster.roster_id === data.myRosterId);
    if (mine && mine.avgTier != null) {
      const ranked = st.filter(r => r.avgTier != null).map(r => parseFloat(r.avgTier));
      out = {
        rank: mine.rank, of: st.length, avgTier: mine.avgTier,
        value: parseFloat(mine.avgTier), decimals: 1, prefix: 'T', label: 'avg starter tier',
        ...spreadOf(ranked),
        wins:   mine.roster.settings?.wins   ?? 0,
        losses: mine.roster.settings?.losses ?? 0,
        synthCount: mine.synthCount || 0,
      };
    }
  }
  data._standing = out;
  return out;
}

// ── Weekly lineup standings ─────────────────────────────────────────────────
// Weekly tiers aren't comparable across positions (QB runs 1-6, flex positional tiers
// run deeper, DEF to 5), so instead of averaging tiers we normalise each starter's
// weekly rank by the size of the pool that could fill his slot:
//     share = weeklyRank / (teams x slots of that type)
// Under 1.0 = he'd start anywhere in this league; over 1.0 = below replacement.
// That IS comparable across QB and flex, which is the whole problem this solves.
function weeklyPoolSizes(lg) {
  const slots = lg.roster_positions || [];
  const teams = lg.total_rosters || 12;
  const qbSlots   = slots.filter(x => x === 'QB' || x === 'SUPER_FLEX').length;
  const flexSlots = slots.filter(x => ['RB','WR','TE','FLEX','REC_FLEX','WRRB_FLEX','SUPER_FLEX'].includes(x)).length;
  return { qb: teams * Math.max(1, qbSlots), flex: teams * Math.max(1, flexSlots) };
}

// Resolve weekly ranks for every player on a roster (same resolution detectWeeklyIssues uses).
function buildWeeklyPlayers(roster) {
  return (roster.players || []).map(pid => {
    const norm  = sleeperById[pid];
    const sInfo = norm ? sleeperByName[norm] : null;
    const name  = sleeperFullName(pid, norm);
    const pos   = sInfo?.pos || _sleeperRawPlayers?.[pid]?.position || '?';
    let flexRank = null, posRank = null, qbRank = null, defRank = null, kRank = null;
    if (pos === 'QB')       { const e = lookupWeekly(name, norm, weeklyQbMap); if (e) qbRank = e.rank; }
    else if (pos === 'DEF') { const ab = toSleeperAbbr(sInfo?.team || _sleeperRawPlayers?.[pid]?.team || pid);
                              const e = weeklyDefMap[ab]; if (e) defRank = e.rank; }
    else if (pos === 'K')   { const e = lookupWeeklyK(pid); if (e) kRank = e.rank; }
    else {
      const fe = lookupWeekly(name, norm, weeklyFlexMap); if (fe) flexRank = fe.rank;
      const pm = pos === 'RB' ? weeklyRbMap : pos === 'WR' ? weeklyWrMap : pos === 'TE' ? weeklyTeMap : null;
      if (pm) { const pe = lookupWeekly(name, norm, pm); if (pe) posRank = pe.rank; }
    }
    const byeT = isTeamOnBye(toSleeperAbbr(sInfo?.team || _sleeperRawPlayers?.[pid]?.team || ''));
    return { pid, name, pos, flexRank, posRank, qbRank, defRank, kRank,
             out: byeT || playerOutThisWeek(pid), bye: byeT,
             projPts: null, team: sInfo?.team || '' };
  });
}

function computeWeeklyStandings(lg, rosters) {
  const rp   = lg.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN'];
  const pool = weeklyPoolSizes(lg);
  // An unranked starter falls just past the end of his ranking list, so his share
  // lands above 1.0 on its own — no synthetic-tier rule needed here.
  const qbMiss   = Object.keys(weeklyQbMap).length   + 1;
  const flexMiss = Object.keys(weeklyFlexMap).length + 1;
  const out = [];
  (rosters || []).forEach(roster => {
    const slotted  = assignWeeklySlots(buildWeeklyPlayers(roster), rp, {});
    const starters = slotted.filter(p => !p.bench && p.pos !== 'K' && p.pos !== 'DEF');
    const shares = starters.map(p => p.pos === 'QB'
      ? (p.qbRank   ?? qbMiss)   / pool.qb
      : (p.flexRank ?? flexMiss) / pool.flex);
    out.push({ roster, slotted,
      score: shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : null,
      n: shares.length });
  });
  out.sort((a, b) => (a.score == null) - (b.score == null) || (a.score - b.score));
  out.forEach((r, i) => { r.rank = i + 1; });
  return out;
}

// Distribution of a league's scores, for the range read-out beside my own value.
function spreadOf(values) {
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = values.length > 1
    ? Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length) : 0;
  return { best: Math.min(...values), worst: Math.max(...values), mean, sd };
}

// Build the standing stat for every roster in one pass: the same "avg startable share"
// score, league rank and spread that the summary view shows for your own team.
// Returns a map roster_id → stat object, so the weekly board can label each column.
function weeklyStandingsByRoster(lg, rosters) {
  const out = {};
  if (!weeklyHasRankings) return out;
  const st   = computeWeeklyStandings(lg, rosters);
  const vals = st.filter(r => r.score != null).map(r => r.score);
  if (!vals.length) return out;
  const spread = spreadOf(vals);
  st.forEach(r => {
    if (r.score == null) return;
    out[r.roster.roster_id] = {
      rank: r.rank, of: st.length, value: r.score, decimals: 2, prefix: '',
      label: 'avg startable share', ...spread,
      wins:   r.roster.settings?.wins   ?? 0,
      losses: r.roster.settings?.losses ?? 0,
    };
  });
  return out;
}

// ══ Head-to-head win probability ════════════════════════════════════
// A deliberately simple model, and worth knowing its assumptions before trusting it:
//
//   1. Each unplayed starter scores Normal(projection, cv_pos x projection). The
//      coefficients below are rough league-wide averages, NOT fitted to your scoring.
//   2. Players are independent. They are not — a QB and his WR1 are strongly
//      correlated — so the real spread is a little wider than this says.
//   3. A player who has already played contributes his actual score and zero variance,
//      which is why the interval tightens as the week goes on.
//
// Sum of normals is normal, so the margin is Normal(mu, sigma) and the win
// probability is Phi(mu/sigma). Treat it as a sanity check, not a betting line.
// Spread of a single starter's score around his projection, as sd = a + b x projection.
// FITTED, not guessed: Sleeper's own projections vs actual half-PPR results for every
// regular-season week of 2023, 2024 and 2025 plus 2026 to date — 21,815 player-weeks,
// 17,160 of whom played. Players were bucketed by projection, the residual spread
// measured in each bucket, and a line fitted by n-weighted least squares.
//
// The intercept matters. A flat "sd = CV x projection" drives the spread to zero as the
// projection goes to zero, but a 6-point WR still carries a ~5-point spread. That is why
// the implied CV falls as the projection rises, and why a single CV per position is
// wrong at both ends. Published work agrees on the levels: Underdog's half-PPR study
// gives QB 0.39 / RB 0.63 / WR 0.67 / TE 0.70 where this data gives 0.40 / 0.57 / 0.66 /
// 0.68, and Subvertadown measures QB weekly sd 7.3 against 7.28 here.
//
// K and DEF projections cluster too tightly to resolve a slope, so they are modelled
// flat at their measured spread rather than extrapolated off two points.
const SCORE_SD = {
  QB:  { a: 5.04, b: 0.128 },   // n=1632
  RB:  { a: 3.23, b: 0.318 },   // n=3383
  WR:  { a: 3.12, b: 0.351 },   // n=4932
  TE:  { a: 2.67, b: 0.375 },   // n=2059
  K:   { a: 4.62, b: 0     },   // n=1561  flat
  DEF: { a: 5.95, b: 0     },   // n=1558  flat
};
const SCORE_SD_DEFAULT = { a: 3.12, b: 0.351 };   // treat an unknown position as a WR

// ── Does the spread change through the season? ───────────────────────────
// Mostly no, which is worth knowing. Measured as the ratio of real residual spread to
// what the model above predicts, over the same 21,815 player-weeks:
//
//     weeks  1-3   1.003  (n=3605)      weeks 10-14   0.994  (n=3966)
//     weeks  4-9   1.007  (n=4897)      weeks 15-17   1.044  (n=2657)
//
// The first three bins are indistinguishable from 1.0 — the standard error on each is
// about 0.012, so they sit inside noise. Projections already absorb the early-season
// uncertainty: they are less confident AND less extreme, so the error RELATIVE to the
// projection stays flat. The fantasy playoffs are the one real exception, and it
// reproduces independently in all three completed seasons (1.042 / 1.052 / 1.038) —
// rested starters, backups and weather. QB carries most of it (1.098 in weeks 15-17,
// rising monotonically from 1.015 in weeks 1-3); the per-position splits elsewhere are
// noise, so one shared multiplier is used rather than fitting 24 of them.
const SEASON_PHASE_SD = [
  { from: 1,  to: 3,  m: 1.00, label: 'opening' },
  { from: 4,  to: 9,  m: 1.00, label: 'early'   },
  { from: 10, to: 14, m: 1.00, label: 'stretch' },
  { from: 15, to: 18, m: 1.04, label: 'playoffs' },
];
function seasonPhaseSdMultiplier(week) {
  if (week == null) return 1;
  const bin = SEASON_PHASE_SD.find(b => week >= b.from && week <= b.to);
  return bin ? bin.m : 1;
}

// Standard normal CDF (Abramowitz & Stegun 7.1.26 erf approximation).
function normalCdf(z) {
  const sign = z < 0 ? -1 : 1, x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t
                - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

// Mean and sd of a lineup's final score, given computeWeeklyLineup output.
function lineupScoreDist(lineup, week) {
  const phase = seasonPhaseSdMultiplier(week);
  let mean = 0, varSum = 0;
  (lineup?.starters || []).forEach(p => {
    if (p.locked) { mean += p.liveScore || 0; return; }      // already played: known
    const k = SCORE_SD[p.pos] || SCORE_SD_DEFAULT;
    // No projection at all: contribute nothing to the total, but still carry this
    // position's baseline spread — not knowing is not the same as knowing it's zero.
    if (p.projPts == null) { const u = k.a * phase; varSum += u * u; return; }
    const proj = p.projPts;
    mean += proj;
    // An explicit zero IS a known zero — ruled out, or a position this league does
    // not score. No uncertainty either way.
    if (proj <= 0) return;
    const sd = (k.a + k.b * proj) * phase;
    varSum += sd * sd;
  });
  return { mean, sd: Math.sqrt(varSum) };
}

// Win probability and an 80% interval on the margin, for my matchup in one league.
// Returns null when there is no opponent or no projections to work from.
const H2H_Z80 = 1.2816;   // 80% two-sided
function weeklyH2H(lg, data) {
  if (!data?.loaded || !data.myRosterId || !weeklyHasRankings) return null;
  const rows = data.matchupsAll;
  if (!Array.isArray(rows) || !rows.length) return null;
  const mine = rows.find(r => r.roster_id === data.myRosterId);
  if (!mine || mine.matchup_id == null) return null;
  const opp = rows.find(r => r.roster_id !== data.myRosterId && r.matchup_id === mine.matchup_id);
  if (!opp) return null;

  const rp = lg.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN'];
  const seasonPool = weeklySeasonPlayers.length ? weeklySeasonPlayers : (data.csvPlayers || []);
  const build = row => {
    const roster = (data.rosters || []).find(r => r.roster_id === row.roster_id);
    if (!roster) return null;
    return computeWeeklyLineup({
      rosterPlayers: roster.players,
      rosterPositions: rp,
      matchupRow: { week: data.week ?? weeklyNflWeek, starters: row.starters || roster.starters || [],
                    startersPoints: row.starters_points || {}, playersPoints: row.players_points || {} },
      projections: data.projections || {},
      seasonPool,
      matchupWeek: data.week ?? weeklyNflWeek,
    });
  };
  const myL = build(mine), opL = build(opp);
  if (!myL || !opL) return null;
  const wk = data.week ?? weeklyNflWeek ?? null;
  const a = lineupScoreDist(myL, wk), b = lineupScoreDist(opL, wk);
  if (!(a.mean > 0) && !(b.mean > 0)) return null;       // no projections yet

  const mu = a.mean - b.mean;
  const sd = Math.sqrt(a.sd * a.sd + b.sd * b.sd);
  const winPct = sd > 0 ? normalCdf(mu / sd) : (mu > 0 ? 1 : mu < 0 ? 0 : 0.5);
  const oppUser = (data.users || []).find(u => {
    const r = (data.rosters || []).find(x => x.roster_id === opp.roster_id);
    return r && u.user_id === r.owner_id;
  });
  return {
    winPct, margin: mu, sd,
    lo: mu - H2H_Z80 * sd, hi: mu + H2H_Z80 * sd,
    myScore: a.mean, oppScore: b.mean,
    remaining: myL.remaining + opL.remaining,
    oppName: oppUser?.metadata?.team_name || oppUser?.display_name || 'Opponent',
  };
}

function myWeeklyStanding(lg, data) {
  if (!data?.loaded) return undefined;
  if (!data.myRosterId) return null;
  if ('_wkStanding' in data) return data._wkStanding;
  let out = null;
  if (weeklyHasRankings) {
    const st   = computeWeeklyStandings(lg, data.rosters);
    const mine = st.find(r => r.roster.roster_id === data.myRosterId);
    const vals = st.filter(r => r.score != null).map(r => r.score);
    if (mine && mine.score != null) {
      out = { rank: mine.rank, of: st.length, value: mine.score, decimals: 2, prefix: '', label: 'avg startable share',
              ...spreadOf(vals),
              wins: mine.roster.settings?.wins ?? 0, losses: mine.roster.settings?.losses ?? 0 };
    }
  }
  data._wkStanding = out;
  return out;
}

function standingColor(rank, of) {
  if (!of || of <= 1) return '#94a3b8';
  const pct = (rank - 1) / (of - 1);
  return pct <= 0.34 ? '#22c55e' : pct <= 0.67 ? '#eab308' : '#ef4444';
}
function fmtStand(v, d) { return v == null ? '—' : v.toFixed(d); }
function standingTitle(st) {
  const d = st.decimals ?? 1;
  const bits = [`#${st.rank} of ${st.of} by ${st.label || 'score'} (lower is better)`,
                `yours ${fmtStand(st.value, d)}`];
  if (st.best  != null) bits.push(`best ${fmtStand(st.best, d)}`);
  if (st.worst != null) bits.push(`worst ${fmtStand(st.worst, d)}`);
  if (st.mean  != null) bits.push(`league mean ${fmtStand(st.mean, d)} ±${fmtStand(st.sd, d)}`);
  if (st.synthCount) bits.push(`${st.synthCount} unranked starter${st.synthCount > 1 ? 's' : ''} counted`);
  return bits.join(' · ');
}

// Summary-table cell: rank + my own value on top, the league's spread beneath.
// Lower is better throughout, so the bar runs best (left) to worst (right).
// The rank / score / record line plus the league-spread bar underneath. Shared by the
// summary table and the weekly league board so the two can never disagree.
function standingInnerHtml(st) {
  const d = st.decimals ?? 1, c = standingColor(st.rank, st.of);
  const span = (st.worst != null && st.best != null) ? (st.worst - st.best) : 0;
  const pctOf = v => span > 0 ? Math.max(0, Math.min(100, ((v - st.best) / span) * 100)) : 50;
  const bar = st.best == null ? '' :
    `<span class="sb-rangebar"><i style="left:${pctOf(st.mean).toFixed(0)}%"></i>`
    + `<b style="left:${pctOf(st.value).toFixed(0)}%;background:${c}"></b></span>`;
  const dist = st.best == null ? '' :
    `<span class="sb-st-sub">${fmtStand(st.best, d)}–${fmtStand(st.worst, d)}`
    + ` · &mu;${fmtStand(st.mean, d)} ±${fmtStand(st.sd, d)}</span>`;
  return `<div class="sb-st-top">`
    +   `<span class="sb-st-rank" style="color:${c}">#${st.rank}/${st.of}</span>`
    +   `<span class="sb-st-val">${st.prefix || ''}${fmtStand(st.value, d)}</span>`
    +   `<span class="sb-st-rec">${st.wins}-${st.losses}</span>`
    + `</div>`
    + (bar || dist ? `<div class="sb-st-dist">${bar}${dist}</div>` : '');
}

function buildStandingCell(st) {
  if (st === undefined) return `<td class="sb-standing sb-st-na">…</td>`;
  if (!st) return `<td class="sb-standing sb-st-na" title="Upload rankings to rank the teams in this league">—</td>`;
  return `<td class="sb-standing" title="${escHtml(standingTitle(st))}">${standingInnerHtml(st)}</td>`;
}

// Same block as a standalone div, for a weekly board column header.
function buildStandingBlock(st) {
  if (!st) return '';
  return `<div class="sb-standing ldw-standing" title="${escHtml(standingTitle(st))}">${standingInnerHtml(st)}</div>`;
}
// ── Win-probability colour ────────────────────────────────────────────────
// A continuous scale, not buckets: 50% is yellow, and it blends to full green by 75% and to
// full red by 25% (WINPCT_PEAK), holding those shades beyond, so 90% and 76% read the same.
// Every percent in between gets its own shade (54% and 62% no longer look alike). The blend is
// done in OKLab, which keeps brightness even — straight RGB goes muddy olive through the
// yellow-green stretch and HSL goes neon.
const _srgbToLin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const _linToSrgb = c => { c = Math.max(0, Math.min(1, c)); return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); };
function _hexToOklab(hex) {
  const [r, g, b] = [1, 3, 5].map(i => _srgbToLin(parseInt(hex.slice(i, i + 2), 16)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
function _oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return `rgb(${_linToSrgb( 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)},`
       +      `${_linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)},`
       +      `${_linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)})`;
}
const WINPCT_COLORS = { lose: '#f87171', even: '#facc15', win: '#4ade80' };
const WINPCT_LAB    = { lose: _hexToOklab(WINPCT_COLORS.lose), even: _hexToOklab(WINPCT_COLORS.even), win: _hexToOklab(WINPCT_COLORS.win) };
const WINPCT_PEAK   = 0.25;                        // how far from 50% the ramp runs: full green at 75%, full red at 25%
function winPctColor(p) {                          // p is a probability, 0–1
  if (p == null || !isFinite(p)) return '#94a3b8';
  const x = Math.max(0, Math.min(1, p));
  if (x === 0.5) return WINPCT_COLORS.even;
  const key = x > 0.5 ? 'win' : 'lose';
  const t   = Math.min(1, Math.abs(x - 0.5) / WINPCT_PEAK);   // 0 at 50%, 1 at 75% / 25% and beyond
  if (t === 1) return WINPCT_COLORS[key];          // the exact end colours, free of rounding drift
  const from = WINPCT_LAB.even, to = WINPCT_LAB[key];
  return _oklabToRgb(from.map((v, i) => v + (to[i] - v) * t));
}

// Win-probability cell for the Start/Sit summary table.
function buildH2HCell(h, loaded) {
  if (!loaded) return `<td class="sb-h2h sb-st-na">…</td>`;
  if (!h) return `<td class="sb-h2h sb-st-na" title="No opponent or no projections for this week yet">—</td>`;
  const pct = Math.round(h.winPct * 100);
  const col = winPctColor(pct / 100);               // colour follows the number shown, so equal text = equal colour
  const sign = h.margin > 0 ? '+' : '';
  const fmt  = v => `${v > 0 ? '+' : ''}${v.toFixed(0)}`;
  const tip = [
    `${pct}% chance to beat ${h.oppName}`,
    `projected ${h.myScore.toFixed(1)} vs ${h.oppScore.toFixed(1)} (margin ${sign}${h.margin.toFixed(1)})`,
    `80% of outcomes land between ${fmt(h.lo)} and ${fmt(h.hi)}`,
    `${h.remaining} starter${h.remaining === 1 ? '' : 's'} still to play`,
    `Model: each unplayed starter ~ Normal(projection, position CV); players assumed`,
    `independent, so the true spread is somewhat wider. A rough guide, not a betting line.`,
  ].join(' · ');
  return `<td class="sb-h2h" title="${escHtml(tip)}">`
    + `<div class="sb-st-top">`
    +   `<span class="sb-h2h-pct" style="color:${col}">${pct}%</span>`
    +   `<span class="sb-h2h-mar">${sign}${h.margin.toFixed(0)}</span>`
    + `</div>`
    + `<div class="sb-st-dist"><span class="sb-st-sub">${fmt(h.lo)} to ${fmt(h.hi)}`
    +   `${h.remaining ? ` · ${h.remaining} left` : ' · final'}</span></div>`
    + `</td>`;
}

// Compact pill for a league card header.
// ── Playoff bracket status (week 15+): which bracket, which round, who you play ─────────────────
// Sleeper's winners_bracket holds the championship path plus the placement games (3rd, 5th place...); losers_bracket is
// the league's consolation bracket. order: smaller sorts first, so live winners-bracket games lead the list.
const _poStatus = {};                 // `${lid}@w${week}` → { order, group, label, detail, tip } | { none: true }
const _poBracketCache = {};
async function fetchPlayoffBrackets(lid) {
  const hit = _poBracketCache[lid];
  if (hit && Date.now() - hit.at < 3 * 60 * 1000) return hit;
  const get = p => fetch(`https://api.sleeper.app/v1/league/${lid}/${p}`).then(r => r.json()).catch(() => []);
  const [w, l] = await Promise.all([get('winners_bracket'), get('losers_bracket')]);
  const rec = { at: Date.now(), w: Array.isArray(w) ? w : [], l: Array.isArray(l) ? l : [] };
  _poBracketCache[lid] = rec;
  return rec;
}
// Sleeper only fills in the next round's slots after it processes a finished game, which can lag. Fill them ourselves:
// a slot that points at an earlier game takes that game's winner (or loser), and a finished week whose game has no recorded
// winner is decided from the real scores.
async function completeBracket(lid, ps, raw, curWeek) {
  const out = { w: raw.w.map(m => ({ ...m })), l: raw.l.map(m => ({ ...m })) };
  for (const key of ['w', 'l']) {
    const arr = out[key], maxR = Math.max(0, ...arr.map(m => m.r));
    for (let r = 1; r <= maxR; r++) {
      const week = ps + r - 1;
      for (const m of arr.filter(x => x.r === r)) {
        [1, 2].forEach(k => {
          if (m['t' + k] != null) return;
          const from = m['t' + k + '_from']; if (!from) return;
          const src = arr.find(x => x.m === (from.w ?? from.l));
          const v = src ? (from.w != null ? src.w : src.l) : null;
          if (v != null) m['t' + k] = v;
        });
        if (m.w == null && m.t1 != null && m.t2 != null && week < curWeek) {
          const rows = await outlookPastMatchups(lid, week);
          const pts = id => Number(rows.find(x => x.roster_id === id)?.points);
          const a = pts(m.t1), b = pts(m.t2);
          if (isFinite(a) && isFinite(b) && (a || b) && a !== b) { m.w = a > b ? m.t1 : m.t2; m.l = a > b ? m.t2 : m.t1; }
        }
      }
    }
  }
  return out;
}
function poStatusFor(lg, entry, week, br) {
  const ps = Number(lg?.settings?.playoff_week_start) || 0;
  const my = entry?.myRosterId;
  if (!ps || !my || week < ps || !(br.w.length || br.l.length)) return { none: true };
  const rnd = week - ps + 1;
  const nameOf = id => {
    if (id == null) return 'TBD';
    const r = (entry.rosters || []).find(x => x.roster_id === id), u = (entry.users || []).find(x => x.user_id === r?.owner_id);
    return u?.metadata?.team_name || u?.display_name || `Team ${id}`;
  };
  const inMatch = m => m.t1 === my || m.t2 === my;
  const finalRound = Math.max(0, ...br.w.filter(m => m.p === 1).map(m => m.r));
  const result = m => m.w == null ? '' : (m.w === my ? ' · won' : ' · lost');
  const mw = br.w.find(m => m.r === rnd && inMatch(m));
  if (mw) {
    const opp = nameOf(mw.t1 === my ? mw.t2 : mw.t1), d = `vs ${opp}${result(mw)}`;
    if (mw.p === 1) return { order: 0, group: 'win', label: 'CHAMPIONSHIP', detail: d };
    if (mw.p === 3) return { order: 1, group: 'con', label: '3RD-PLACE GAME', detail: d };
    if (mw.p === 5) return { order: 2, group: 'con', label: '5TH-PLACE GAME', detail: d + ' (lost in round 1)' };
    if (mw.p) return { order: 2, group: 'con', label: `${mw.p}TH-PLACE GAME`, detail: d };
    const semi = finalRound && rnd === finalRound - 1;
    return { order: 0, group: 'win', label: semi ? 'SEMIFINAL' : `WINNERS · ROUND ${rnd}`, detail: d };
  }
  const ml = br.l.find(m => m.r === rnd && inMatch(m));
  if (ml) {
    const opp = nameOf(ml.t1 === my ? ml.t2 : ml.t1);
    return { order: 3, group: 'loser', label: ml.p === 1 ? "LOSER'S BRACKET FINAL" : `LOSER'S BRACKET · ROUND ${rnd}`, detail: `vs ${opp}${result(ml)}` };
  }
  const ever = [...br.w, ...br.l].some(m => m.r < rnd && inMatch(m));
  if (ever) return { order: 4, group: 'out', label: 'DONE', detail: 'No game this round' };
  // A first-round bye puts you straight into round 2; before that round is set, say so.
  return { order: 5, group: 'out', label: 'NO PLAYOFF GAME', detail: 'Not in a bracket this round' };
}
function buildPlayoffChip(lid) {
  const st = _poStatus[`${lid}@w${viewWeek()}`];
  if (!st || st.none) return '';
  const col = st.group === 'win' ? '#e6b422' : st.group === 'con' ? '#60a5fa' : st.group === 'loser' ? '#a78bfa' : '#64748b';
  return `<span class="lc-standing" style="color:${col};border-color:${col}88;background:${col}1f;font-weight:800;letter-spacing:.3px" title="${escHtml(st.label + ' · ' + st.detail)}">${escHtml(st.label)}<span style="font-weight:500;opacity:.85"> ${escHtml(st.detail)}</span></span>`;
}
function sortWeeklyLeagueCards() {
  const list = document.getElementById('ws-leagues-list'); if (!list) return;
  const wk = viewWeek(), nameOf = lid => leagueList.find(l => l.league_id === lid)?.name || '';
  const key = c => _poStatus[`${c.dataset.lid}@w${wk}`]?.order ?? 8;
  const cards = [...list.children].filter(c => c.dataset?.lid);
  if (cards.length < 2 || !cards.some(c => _poStatus[`${c.dataset.lid}@w${wk}`]?.order != null)) return;
  cards.sort((a, b) => (key(a) - key(b)) || nameOf(a.dataset.lid).localeCompare(nameOf(b.dataset.lid)));
  cards.forEach(c => list.appendChild(c));
}
async function ensurePlayoffStatus(lg, entry) {
  const week = viewWeek(), k = `${lg.league_id}@w${week}`;
  const ps = Number(lg?.settings?.playoff_week_start) || 0;
  if (!ps || week < ps || !entry?.myRosterId) return;
  try {
    const br = await completeBracket(lg.league_id, ps, await fetchPlayoffBrackets(lg.league_id), week);
    _poStatus[k] = poStatusFor(lg, entry, week, br);
  } catch (_) { return; }
  const list = document.getElementById('ws-leagues-list'), card = list?.querySelector(`[data-lid="${lg.league_id}"]`);
  const cur = allLeaguesCache[weeklyCacheKey(lg.league_id)];
  if (card && cur?.loaded) { const tmp = document.createElement('div'); tmp.innerHTML = buildWeeklyLeagueCardHtml(lg, cur, false); card.replaceWith(tmp.firstElementChild); }
  sortWeeklyLeagueCards();
}

function buildStandingChip(st) {
  if (st === undefined) return `<span class="lc-standing na">…</span>`;
  if (!st) return `<span class="lc-standing na" title="Upload rankings to rank the teams in this league">—</span>`;
  const c = standingColor(st.rank, st.of);
  return `<span class="lc-standing" style="color:${c};border-color:${c}55;background:${c}14" title="${escHtml(standingTitle(st))}">#${st.rank}/${st.of}</span>`;
}

// ══ Weekly board ══════════════════════════════════════════════════════════
// Same league-detail screen, but every roster is slotted by THIS WEEK'S rankings
// instead of season-long tiers, with kickoff locks and a projected total per team.
// Your team pins left, your scheduled opponent sits next to it.

// Worst tier present in this week's rankings, +1 — the penalty an unranked starter
// carries so a team with a hole doesn't score better than one without. Same idea as
// syntheticTierFor() on the season board, read off the weekly maps instead of a CSV.
function weeklySyntheticTier() {
  let mx = 0;
  [weeklyQbMap, weeklyRbMap, weeklyWrMap, weeklyTeMap, weeklyDefMap].forEach(m => {
    Object.values(m || {}).forEach(e => { if (e?.tier != null && e.tier > mx) mx = e.tier; });
  });
  return mx > 0 ? mx + 1 : null;
}

// The weekly analogue of the season board's "avg starter tier" score. Tier is the only
// cross-position comparable number in the rankings (a QB rank of 8 and a WR rank of 8
// are not the same thing), so team strength is the mean starter tier, lower = better.
function weeklyTierScore(starters, synth) {
  const vals = [];
  (starters || []).forEach(p => {
    const tier = p.qbTier ?? p.posTier ?? p.defTier ?? null;
    if (tier != null) vals.push(tier);
    else if (synth != null && SYNTH_TIER_POS.has(p.pos)) vals.push(synth);  // unranked starter
  });
  return { avgTier: calcAvg(vals), sdTier: stdDev(vals), tierCount: vals.length };
}

// Hot→cool pill colour across the league's spread of scores (blue = best).
function ldwTierColor(avg, mn, mx) {
  if (avg == null) return '#374151';
  const t = mx === mn ? 0.5 : (parseFloat(avg) - mn) / (mx - mn);
  return `hsl(${Math.round(220 - t * 220)}, 72%, 38%)`;
}

// Starters come out of assignWeeklySlots with locked players first; re-order them to
// read down the league's actual slot order (QB, RB, RB, WR, ... ).
function ldwOrderStarters(starters, rosterPositions) {
  const order = (rosterPositions || []).filter(x => x !== 'BN' && x !== 'IR' && x !== 'TAXI');
  return starters.slice().sort((a, b) => {
    const ai = order.indexOf(a.slot), bi = order.indexOf(b.slot);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

function ldwSlotLabel(slot) {
  return slot === 'SUPER_FLEX' ? 'SF' : slot === 'REC_FLEX' ? 'RF'
       : slot === 'WRRB_FLEX' ? 'WR/RB' : slot === 'FLEX' ? 'FLX' : slot;
}

function ldwRow(p) {
  const rank = p.qbRank ?? p.flexRank ?? p.defRank ?? p.kRank ?? p.posRank ?? null;
  const bg   = POS_CHIP_COLOR[p.pos] || '#374151';
  const est  = p.flexSynthetic && rank === p.flexRank;
  const chip = rank != null
    ? `<span class="ldw-chip" style="background:${bg}${est ? ';opacity:.72' : ''}" title="${p.pos} weekly rank ${est ? '~' : ''}#${rank}${est ? ' (estimated — beyond the FLEX list)' : ''}">${est ? '~' : ''}${rank}</span>`
    : `<span class="ldw-chip" style="background:#1f2937;color:#4b5563" title="No weekly rank">—</span>`;
  // Played players show what they actually scored; everyone else shows their projection.
  const played = p.locked || p.gameStarted;
  const pts    = played ? (p.liveScore ?? 0) : (p.projPts ?? null);
  const ptsStr = pts != null ? pts.toFixed(1) : '—';
  const ptsCls = played ? 'ldw-pts live' : 'ldw-pts';
  const tip    = played ? 'Actual points — game started' : 'Sleeper projection';
  return `<div class="ldw-row${p.locked ? ' locked' : ''}" style="border-left-color:${bg}">
    <span class="ldw-slot">${p.bench ? 'BN' : escHtml(ldwSlotLabel(p.slot || p.pos))}</span>
    ${chip}
    <span class="ldw-pname"${p.out ? ' style="color:#f87171"' : ''} title="${escHtml(displayName(p.name))}${p.out ? ` · ${p.injury || 'Out'}` : ''}">${escHtml(displayName(p.name))}${p.locked ? ' 🔒' : ''}${p.out ? ' ✕' : ''}${rankProjectionMismatch(p) ? ' ⚠' : ''}</span>
    <span class="${ptsCls}" title="${tip}">${ptsStr}</span>
  </div>`;
}

function ldwColumn(t, topTotal, rosterPositions, ctx) {
  const { hasProj = true, tierMin = 1, tierMax = 10, teamCount = 0 } = ctx || {};
  const tag = t.isMe  ? '<span class="ldw-tag me">YOU</span>'
            : t.isOpp ? '<span class="ldw-tag opp">OPP</span>' : '';
  const cls = t.isMe ? ' my-team' : t.isOpp ? ' opp' : '';
  const isTop = topTotal > 0 && Math.abs(t.projTotal - topTotal) < 0.05;
  const sub = t.remaining
    ? `${t.livePts.toFixed(1)} in · ${t.remaining} to play`
    : 'all played';
  // The summary view's stat block, per team: #rank/of, score, record, and the league
  // spread bar with this team's mark on it.
  const standingHtml = buildStandingBlock(t.standing);

  // Fallback label for a roster the standing couldn't score.
  const rankHtml = !t.standing && t.rank
    ? `<div class="ldw-rank-row">
         <span class="ldw-rank" title="Rank among all ${teamCount} teams by average starter tier this week">#${t.rank}<span class="lbl"> by weekly tier</span></span>
         ${t.avgTier != null ? `<span class="ldw-tier" style="background:${ldwTierColor(t.avgTier, tierMin, tierMax)}" title="Average starter tier ${t.avgTier}${t.sdTier != null ? ` ±${t.sdTier}` : ''} across ${t.tierCount} ranked starters — lower is better">T ${t.avgTier}${t.sdTier != null ? `<span style="font-weight:400;opacity:.7"> ±${t.sdTier}</span>` : ''}</span>` : ''}
       </div>`
    : '';

  // Your column only: how far the lineup you currently have SET sits below this
  // optimal one. Everything else on this board is already optimal by construction.
  const gap = (t.setTotal != null && isLiveWeek()) ? t.projTotal - t.setTotal : 0;
  const gapHtml = gap >= 0.5
    ? `<div style="font-size:9px;font-weight:700;color:#fbbf24;margin-top:2px" title="Your lineup as currently set projects ${t.setTotal.toFixed(1)} — ${gap.toFixed(1)} below this optimal one. Swap to claim it.">⚠ lineup as set: ${t.setTotal.toFixed(1)} (−${gap.toFixed(1)})</div>`
    : (t.setTotal != null ? `<div style="font-size:9px;font-weight:700;color:#4ade80;margin-top:2px" title="The lineup you have set matches the rank-optimal one">✓ lineup is optimal</div>` : '');
  const starters = ldwOrderStarters(t.starters, rosterPositions).map(ldwRow).join('');
  // Top bench options that can still be swapped in. computeWeeklyLineup returns bench
  // in roster order, so sort by best available rank here before taking the top few.
  const bRank = p => p.flexRank ?? p.qbRank ?? p.defRank ?? p.kRank ?? p.posRank ?? Infinity;
  const benchTop = t.bench.filter(p => !p.gameStarted && !p.locked)
                          .sort((a, b) => bRank(a) - bRank(b))
                          .slice(0, 3).map(ldwRow).join('');
  return `<div class="ldw-col${cls}">
    <div class="ldw-hdr">
      <div class="ldw-hdr-top">${tag}<span class="ldw-nm" title="${escHtml(t.name)}">${escHtml(t.name)}</span></div>
      ${standingHtml}
      <div class="ldw-hdr-tot">
        ${hasProj
          ? `<span class="v${isTop ? ' top' : ''}" title="Optimal lineup by weekly rank — actual points for players who have played, projections for the rest">${t.projTotal.toFixed(1)}</span><span class="s">proj · ${sub}</span>`
          : `<span class="s" title="Sleeper has not published projections for this week yet">no projections yet · ${t.starters.length} starters</span>`}
      </div>
      ${rankHtml}
      ${gapHtml}
    </div>
    ${starters}
    ${benchTop ? `<div class="ldw-sub-hd">Bench — next up</div>${benchTop}` : ''}
  </div>`;
}

// ── Matchup simulation: every starter's league-scored projection with its spread, and the two team-score curves ──
let _msimOpen = false;
function matchupSimHtml(me, opp, week) {
  const phase = seasonPhaseSdMultiplier(week);
  const sdOf = p => {
    if (p.locked) return 0;
    const k = SCORE_SD[p.pos] || SCORE_SD_DEFAULT, v = p.projPts;
    return v == null ? k.a * phase : v <= 0 ? 0 : (k.a + k.b * v) * phase;
  };
  const meanOf = p => p.locked ? (p.liveScore || 0) : (p.projPts || 0);
  const A = lineupScoreDist(me, week), B = lineupScoreDist(opp, week);
  const sd = Math.sqrt(A.sd * A.sd + B.sd * B.sd) || 1, win = normalCdf((A.mean - B.mean) / sd);
  const lo = Math.max(0, Math.min(A.mean - 3.3 * A.sd, B.mean - 3.3 * B.sd)), hi = Math.max(A.mean + 3.3 * A.sd, B.mean + 3.3 * B.sd);
  const W = 520, H = 130, X = v => (v - lo) / (hi - lo) * W;
  const pdf = (m, s, x) => Math.exp(-0.5 * ((x - m) / s) ** 2) / (s * 2.5066);
  const peak = Math.max(pdf(A.mean, A.sd || 1, A.mean), pdf(B.mean, B.sd || 1, B.mean));
  const curve = (d, col) => {
    const pts = []; for (let i = 0; i <= 80; i++) { const x = lo + (hi - lo) * i / 80; pts.push(`${X(x).toFixed(1)},${(H - 18 - (d.sd ? pdf(d.mean, d.sd, x) / peak : 0) * (H - 34)).toFixed(1)}`); }
    return `<polygon points="${X(lo)},${H - 18} ${pts.join(' ')} ${X(hi)},${H - 18}" fill="${col}" fill-opacity="0.28" stroke="${col}" stroke-width="1.5"/>`
      + `<line x1="${X(d.mean)}" x2="${X(d.mean)}" y1="10" y2="${H - 18}" stroke="${col}" stroke-dasharray="3 3"/>`
      + `<text x="${X(d.mean)}" y="${H - 4}" text-anchor="middle" font-size="11" fill="${col}" font-weight="700">${d.mean.toFixed(1)}</text>`;
  };
  const svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:560px;height:auto">${curve(A, '#38bdf8')}${curve(B, '#fb923c')}</svg>`;
  // Starters paired slot by slot, each with projection and 80% range.
  const order = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'SUPER_FLEX', 'REC_FLEX', 'WRRB_FLEX', 'K', 'DEF'];
  const by = (L, sl) => (L.starters || []).filter(p => p.slot === sl);
  const col = { QB: '#ef4444', RB: '#22c55e', WR: '#3b82f6', TE: '#f59e0b', K: '#a78bfa', DEF: '#94a3b8' };
  const maxV = Math.max(30, ...[...me.starters, ...opp.starters].map(p => meanOf(p) + 1.28 * sdOf(p)));
  const cell = p => {
    if (!p) return '<td></td><td></td>';
    const m = meanOf(p), s = sdOf(p), l = Math.max(0, m - 1.2816 * s), h = m + 1.2816 * s, c = col[p.pos] || '#64748b';
    const bar = `<span style="position:relative;display:inline-block;width:90px;height:8px;background:#1e2530;border-radius:4px;vertical-align:middle"><i style="position:absolute;left:${l / maxV * 100}%;width:${Math.max(2, (h - l) / maxV * 100)}%;top:0;bottom:0;background:${c}66;border-radius:4px"></i><b style="position:absolute;left:${m / maxV * 100}%;top:-1px;width:3px;height:10px;background:${c}"></b></span>`;
    return `<td style="padding:2px 6px"><span style="color:${c};font-weight:700">${escHtml(p.name || '?')}</span>${p.locked ? ' <span class="pr-dim">played</span>' : ''}</td>`
         + `<td style="padding:2px 6px;white-space:nowrap">${bar} <b>${m.toFixed(1)}</b> <span class="pr-dim">${p.locked ? 'final' : `${l.toFixed(0)}–${h.toFixed(0)}`}</span></td>`;
  };
  const rows = []; 
  order.forEach(sl => { const a = by(me, sl), b = by(opp, sl); for (let i = 0; i < Math.max(a.length, b.length); i++) rows.push(`<tr><td class="pr-dim" style="padding:2px 6px;text-align:center">${sl}</td>${cell(a[i])}${cell(b[i])}</tr>`); });
  const pc = Math.round(win * 100);
  return `<details class="ldw-sim" ${_msimOpen ? 'open' : ''} ontoggle="_msimOpen=this.open" style="margin-top:8px"><summary style="cursor:pointer;font-weight:700">Matchup simulation · you win ${pc}% · ${A.mean.toFixed(1)} vs ${B.mean.toFixed(1)}</summary>
    <div class="pr-dim" style="margin:6px 0">Each projection is Sleeper's projected stats re-scored with this league's settings. The bar is the player's likely range (80%); the curves are each team's possible final score (spread ${A.sd.toFixed(1)} and ${B.sd.toFixed(1)}). Played players count at their actual score. 80% range for the margin: ${(A.mean - B.mean - 1.2816 * sd).toFixed(0)} to ${(A.mean - B.mean + 1.2816 * sd) >= 0 ? '+' : ''}${(A.mean - B.mean + 1.2816 * sd).toFixed(0)}.</div>
    ${svg}
    <div style="font-size:11px;margin:2px 0 6px"><span style="color:#38bdf8">■ ${escHtml(me.name)}</span> &nbsp; <span style="color:#fb923c">■ ${escHtml(opp.name)}</span></div>
    <table style="width:100%;font-size:12px;border-collapse:collapse"><tbody>${rows.join('')}</tbody></table></details>`;
}

function renderLeagueDetailWeekly() {
  const grid = document.getElementById('ld-team-grid');
  const bn   = document.getElementById('ldw-banner');
  if (!grid) return;

  if (!weeklyHasRankings) {
    grid.innerHTML = '<div style="color:#64748b;font-size:12px;padding:20px;max-width:460px">'
      + 'No weekly rankings loaded. Upload this week’s rankings CSV on the Start/Sit screen '
      + 'and this board will rank every roster by them.</div>';
    if (bn) { bn.style.display = 'none'; bn.innerHTML = ''; }
    return;
  }

  const rosterPositions = leagueMeta.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN'];
  const userMap = {};
  leagueUsers.forEach(u => { userMap[u.user_id] = u.metadata?.team_name || u.display_name || u.username || 'Team'; });
  const rowBy = {};
  leagueMatchups.forEach(m => { if (m && m.roster_id != null) rowBy[m.roster_id] = m; });
  const seasonPool = weeklySeasonPlayers.length ? weeklySeasonPlayers : leagueCsvPlayers;
  const synthTier  = weeklySyntheticTier();
  const hasProj    = Object.keys(leagueProjections || {}).length > 0;
  // Same score, rank and league spread the summary view shows — for every team, not
  // just yours. This is the headline metric: it needs only your rankings, so unlike
  // the projected total it is always available.
  const standings  = weeklyStandingsByRoster(leagueMeta, leagueRosters);

  const teams = leagueRosters.map(r => {
    const mr = rowBy[r.roster_id];
    // Fall back to the roster's own starters when matchup rows aren't available,
    // so kickoff locks still work.
    const matchupRow = {
      week:           leagueWeek,
      starters:       mr?.starters || r.starters || [],
      startersPoints: mr?.starters_points || {},
      playersPoints:  mr?.players_points  || {},
    };
    // Every roster is slotted OPTIMALLY by weekly rank — same convention as the
    // season-long board: compare teams at their best, not at whatever their manager
    // happened to set. Players whose game has already kicked off stay pinned in the
    // slot they actually played in; only the still-open slots get re-optimised.
    const L = computeWeeklyLineup({
      rosterPlayers: r.players,
      rosterPositions,
      matchupRow,
      projections:   leagueProjections,
      seasonPool,
      matchupWeek:   leagueWeek,
    });
    // For your own team, also compute the lineup as you currently have it set, so we
    // can show how far off optimal you are and whether it's worth going to fix it.
    let setTotal = null;
    if (r.roster_id === leagueMyRosterId) {
      setTotal = computeWeeklyLineup({
        rosterPlayers: r.players,
        rosterPositions,
        matchupRow,
        projections:   leagueProjections,
        seasonPool,
        matchupWeek:   leagueWeek,
        pinAllStarters: true,
      }).projTotal;
    }
    return {
      setTotal,
      ...weeklyTierScore(L.starters, synthTier),
      standing:  standings[r.roster_id] || null,
      rosterId:  r.roster_id,
      name:      userMap[r.owner_id] || `Roster ${r.roster_id}`,
      matchupId: mr?.matchup_id ?? null,
      isMe:      r.roster_id === leagueMyRosterId,
      isOpp:     false,
      ...L,
    };
  });

  // League rank by weekly tier score (lower = better), nulls last — same ordering rule
  // as the season board so the two views agree on what "better" means.
  [...teams].sort((a, b) => {
    if (a.avgTier == null && b.avgTier == null) return 0;
    if (a.avgTier == null) return 1;
    if (b.avgTier == null) return -1;
    return parseFloat(a.avgTier) - parseFloat(b.avgTier);
  }).forEach((t, i) => { t.tierRank = i + 1; });
  // The startable-share standing is the headline when available; the tier ordering
  // still covers any roster it couldn't score (a K/DEF-only roster has no share).
  teams.forEach(t => { t.rank = t.standing?.rank ?? t.tierRank; });
  const tierVals = teams.map(t => t.avgTier).filter(v => v != null).map(parseFloat);
  const tierMin  = tierVals.length ? Math.min(...tierVals) : 1;
  const tierMax  = tierVals.length ? Math.max(...tierVals) : 10;

  const me  = teams.find(t => t.isMe) || null;
  const opp = (me && me.matchupId != null)
    ? teams.find(t => t !== me && t.matchupId === me.matchupId) || null
    : null;
  if (opp) opp.isOpp = true;

  // Me first (sticky), my opponent next, then everyone else by projected total.
  // Order the rest by projected points when we have projections; fall back to the
  // tier rank when Sleeper has none yet (early in a week every total would be 0).
  // Order by weekly standing — the metric this board exists to compare. Projected
  // points only break ties (and stand in when no rankings produced a score).
  const rest = teams.filter(t => t !== me && t !== opp).sort((a, b) =>
    ((a.rank || 99) - (b.rank || 99)) || (hasProj ? b.projTotal - a.projTotal : 0));
  const ordered = [me, opp, ...rest].filter(Boolean);
  const topTotal = Math.max(...teams.map(t => t.projTotal), 0);
  const leader   = teams.find(t => Math.abs(t.projTotal - topTotal) < 0.05);

  grid.innerHTML = ordered.map(t => ldwColumn(t, topTotal, rosterPositions, { hasProj, tierMin, tierMax, teamCount: teams.length })).join('');

  // ── Head-to-head banner ────────────────────────────────────────────────
  if (!bn) return;
  if (!me) {
    bn.style.display = 'none'; bn.innerHTML = '';
    return;
  }
  const highNote = leader
    ? `League high: ${escHtml(leader.name)} ${leader.projTotal.toFixed(1)}`
    : '';
  if (!opp) {
    bn.innerHTML = `<div class="ldw-bar">
      <div class="ldw-side me"><span class="nm">${escHtml(me.name)}</span>
        <span class="tot">${me.projTotal.toFixed(1)}</span>
        <span class="sub">${me.livePts.toFixed(1)} in · ${me.remaining} to play</span></div>
      <div class="ldw-note">No scheduled opponent found for week ${leagueWeek ?? '—'}${highNote ? ' · ' + highNote : ''}</div>
    </div>`;
    bn.style.display = ''; return;
  }
  const diff = me.projTotal - opp.projTotal;
  const byRank = me.rank && opp.rank ? opp.rank - me.rank : 0;   // +ve = you rank better
  const cls  = hasProj
    ? (Math.abs(diff) < 0.05 ? 'ev' : diff > 0 ? 'up' : 'dn')
    : (byRank === 0 ? 'ev' : byRank > 0 ? 'up' : 'dn');
  const sign = diff > 0 ? '+' : '';
  bn.innerHTML = `<div class="ldw-bar">
    <div class="ldw-side me"><span class="nm">${escHtml(me.name)}</span>
      <span class="tot">${me.standing ? `#${me.standing.rank}/${me.standing.of}` : (hasProj ? me.projTotal.toFixed(1) : '—')}</span>
      <span class="sub">${me.standing ? `${me.standing.value.toFixed(2)} startable share` : ''}${hasProj ? ` · ${me.projTotal.toFixed(1)} proj · ${me.remaining} to play` : ''}</span></div>
    <span class="ldw-margin ${cls}" title="${hasProj
      ? 'Projected margin with both teams playing their rank-optimal lineup — actual points for players who have played, projections for the rest'
      : 'No projections published yet — comparing average startable share instead (lower is better)'}">${hasProj
      ? `${sign}${diff.toFixed(1)}`
      : (me.standing && opp.standing
          ? `${me.standing.value.toFixed(2)} v ${opp.standing.value.toFixed(2)}`
          : '—')}</span>
    <div class="ldw-side"><span class="nm">${escHtml(opp.name)}</span>
      <span class="tot">${opp.standing ? `#${opp.standing.rank}/${opp.standing.of}` : (hasProj ? opp.projTotal.toFixed(1) : '—')}</span>
      <span class="sub">${opp.standing ? `${opp.standing.value.toFixed(2)} startable share` : ''}${hasProj ? ` · ${opp.projTotal.toFixed(1)} proj · ${opp.remaining} to play` : ''}</span></div>
    <div class="ldw-note">Week ${leagueWeek ?? '—'} · optimal lineups${hasProj ? (highNote ? ' · ' + highNote : '') : ' · projections not published yet'}</div>
  </div>${hasProj ? matchupSimHtml(me, opp, leagueWeek) : ''}`;
  bn.style.display = '';
}

// Change when an injured player is assumed back; applies to every league he is on, then recomputes.
function rcRet(pid, v) {
  if (v === 'd') delete _retWeeks[pid]; else _retWeeks[pid] = +v;
  try { localStorage.setItem('dr_ret_weeks', JSON.stringify(_retWeeks)); } catch(_) {}
  Object.keys(_outlookCache).forEach(k => delete _outlookCache[k]);
  rebuildSummaryBar('ls'); rebuildSummaryBar('ws'); renderLeagueDetail();
}

// ── Defense streaming: every unrostered defense, projected for a chosen week under THIS league's scoring ──
// Points allowed come from each team's season scoring and its opponent's (Sleeper's weekly figure is a flat placeholder),
// yards allowed from Sleeper's matchup-aware projection, everything else from the projected stat line. Availability is
// re-read from the live rosters every time this loads or Refresh is pressed, and a defense that has just been dropped is flagged.
let _defWk = null, _teamScoring = null;
const _defCache = {};                                   // lid:week -> { at, rows }
function _bracketExpect(ss, mean, sd, re, integer) {
  const br = [];
  Object.keys(ss).forEach(k => {
    const m = re.exec(k); if (!m || !Number(ss[k])) return;
    br.push({ lo: Number(m[1]), hi: m[3] ? Infinity : (m[2] != null ? Number(m[2]) : Number(m[1])), w: Number(ss[k]) });
  });
  if (!br.length || !isFinite(mean)) return 0;
  br.sort((a, b) => a.lo - b.lo);
  return br.reduce((pts, b, i) => {
    const lo = integer ? b.lo - 0.5 : (i === 0 ? -Infinity : b.lo);
    const hi = integer ? (isFinite(b.hi) ? b.hi + 0.5 : Infinity) : (br[i + 1] ? br[i + 1].lo : Infinity);
    return pts + b.w * ((hi === Infinity ? 1 : normalCdf((hi - mean) / sd)) - (lo === -Infinity ? 0 : normalCdf((lo - mean) / sd)));
  }, 0);
}
async function fetchTeamScoring() {                     // ESPN standings: points for / against per game, all 32 teams
  if (_teamScoring && Date.now() - _teamScoring.at < 6 * 3600e3) return _teamScoring;
  const map = {};
  try {
    const d = await fetch('https://site.api.espn.com/apis/v2/sports/football/nfl/standings?season=' + (weeklyNflYear || new Date().getFullYear())).then(r => r.json());
    const walk = o => {
      if (Array.isArray(o)) return o.forEach(walk);
      if (!o || typeof o !== 'object') return;
      if (o.team?.abbreviation && Array.isArray(o.stats)) {
        const g = n => Number(o.stats.find(x => x.name === n)?.value);
        const gp = g('gamesPlayed') || (g('wins') + g('losses') + (g('ties') || 0));
        if (gp > 0 && isFinite(g('pointsFor'))) map[toSleeperAbbr(o.team.abbreviation)] = { pf: g('pointsFor') / gp, pa: g('pointsAgainst') / gp };
      }
      Object.values(o).forEach(walk);
    };
    walk(d);
  } catch(_) {}
  const vals = Object.values(map);
  const lg = vals.length ? vals.reduce((a, v) => a + v.pf, 0) / vals.length : 23;
  _teamScoring = { at: Date.now(), map, lg, n: vals.length };
  return _teamScoring;
}
async function computeDefStream(lg, week, rostered) {
  const season = weeklyNflYear || new Date().getFullYear();
  const scoringKey = lg.scoring_settings?.rec === 1 ? 'pts_ppr' : lg.scoring_settings?.rec === 0.5 ? 'pts_half_ppr' : 'pts_std';
  await fetchWeekProjections(season, week, scoringKey, lg);        // fills the raw stat cache for that week
  const raw = _rawProjCache[`${season}:${week}`]?.stats || {};
  const ko = await fetchWeekKickoffs(week, season).catch(() => null);
  const ts = await fetchTeamScoring(), ss = lg.scoring_settings;
  const rows = [];
  Object.keys(raw).forEach(pid => {
    if (_sleeperRawPlayers?.[pid]?.position !== 'DEF') return;
    const team = toSleeperAbbr(pid), opp = ko?.opp?.[team];
    if (!opp) return;                                                  // on bye
    const st = { ...raw[pid] };
    Object.keys(st).forEach(k => { if (/^(pts_allow_|yds_allow_)/.test(k)) delete st[k]; });
    const comp = scoreStatsForLeague(lg, pid, st) || 0;
    const me = ts.map[team], op = ts.map[opp];
    const pa = ts.lg + 0.5 * ((op?.pf ?? ts.lg) - ts.lg) + 0.5 * ((me?.pa ?? ts.lg) - ts.lg);
    let yds = Number(raw[pid].yds_allow), ydsFix = false;
    if (!(yds >= 180 && yds <= 520)) { yds = 345; ydsFix = true; }     // feed glitch (e.g. 82 yards): use a league-typical value
    const pts = comp + _bracketExpect(ss, pa, 9.5, /^pts_allow_(\d+)(?:_(\d+)|(p))?$/, true) + _bracketExpect(ss, yds, 80, /^yds_allow_(\d+)(?:_(\d+)|(p))?$/, false);
    rows.push({ pid, team, opp, pts: Math.round(pts * 10) / 10, pa: Math.round(pa * 10) / 10, yds: Math.round(yds), ydsFix, opPF: op ? Math.round(op.pf * 10) / 10 : null });
  });
  return { rows: rows.sort((a, b) => b.pts - a.pts), missing: 32 - ts.n };
}
function _defSnapDiff(lid, now) {                                      // defenses that were rostered at the last check and are free now
  const key = 'dr_def_snap_' + lid; let prev = null;
  try { prev = JSON.parse(localStorage.getItem(key) || 'null'); } catch(_) {}
  try { localStorage.setItem(key, JSON.stringify([...now])); } catch(_) {}
  return prev ? prev.filter(x => !now.has(x)) : [];
}
async function renderDefStream(lg, o, force) {
  const el = document.getElementById('def-stream'); if (!el) return;
  const lid = lg.league_id;
  const fb = leagueMyRosterId;
  try {
    if (force) { Object.keys(_defCache).forEach(k => delete _defCache[k]); _teamScoring = null; }
    // Live rosters on every load: who holds which defense right now.
    const rosters = await fetch(`https://api.sleeper.app/v1/league/${lid}/rosters`).then(r => r.json());
    leagueRosters = rosters;
    const held = {}; rosters.forEach(r => (r.players || []).forEach(p => { if (_sleeperRawPlayers?.[p]?.position === 'DEF') held[toSleeperAbbr(p)] = r.roster_id; }));
    const dropped = _defSnapDiff(lid, new Set(Object.keys(held)));
    const wk0 = (await resolveNflWeek()).week, last = o.title?.champWk || (o.title?.pwk ? o.title.pwk + 2 : wk0);
    const weeks = []; for (let w = wk0; w <= last; w++) weeks.push(w);
    if (_defWk == null || !weeks.includes(_defWk)) _defWk = (o.title?.pwk && weeks.includes(o.title.pwk)) ? o.title.pwk : weeks[0];
    const w = _defWk, ck = lid + ':' + w;
    if (!_defCache[ck] || Date.now() - _defCache[ck].at > 10 * 60e3) _defCache[ck] = { at: Date.now(), ...(await computeDefStream(lg, w, held)) };
    const { rows, missing } = _defCache[ck];
    const mine = rows.find(r => held[r.team] === fb);
    const free = rows.filter(r => held[r.team] == null);
    const users = Object.fromEntries((leagueUsers || []).map(u => [u.user_id, u.display_name]));
    const best = free[0], d = (a, b) => (a - b >= 0 ? '+' : '') + (a - b).toFixed(1);
    const nm = pid => escHtml(sleeperFullName(pid, sleeperById[pid]) || pid);
    const line = (r, tag) => `<tr${tag === 'mine' ? ' class="mine"' : ''}><td style="text-align:left">${nm(r.pid)}${tag === 'mine' ? ' <span class="pr-lead">YOURS</span>' : ''}${dropped.includes(r.team) ? ' <span class="pr-lead" style="background:#f59e0b">JUST DROPPED</span>' : ''}</td><td>${escHtml(r.opp)}</td><td><b>${r.pts.toFixed(1)}</b></td><td>${mine && tag !== 'mine' ? d(r.pts, mine.pts) : ''}</td><td class="pr-dim" title="Estimated points allowed${r.ydsFix ? ' · yards allowed replaced: bad feed value' : ''}">${r.pa.toFixed(0)} pts · ${r.yds} yds${r.ydsFix ? '*' : ''}</td></tr>`;
    const pills = weeks.map(x => `<button class="ldw-tbtn${x === w ? ' active' : ''}" onclick="_defWk=${x};renderDefStream(leagueMeta,_outlookCache[leagueMeta.league_id])">Wk ${x}${o.title && x >= o.title.pwk ? ' ★' : ''}</button>`).join('');
    el.innerHTML = `<div class="pr-title" style="font-size:13px">Defense streaming <span class="pr-dim">· ${free.length} unrostered, projected under this league's scoring</span>
        <button class="ldw-tbtn" style="float:right" onclick="renderDefStream(leagueMeta,_outlookCache[leagueMeta.league_id],true)">↻ Refresh rosters</button></div>
      <div style="margin:6px 0">${pills}</div>
      ${dropped.length ? `<div class="pr-dim" style="color:#f59e0b;margin-bottom:4px">Newly available since your last check: ${dropped.map(x => escHtml(x)).join(', ')}</div>` : ''}
      ${best && mine ? `<div class="pr-dim" style="margin-bottom:6px">${best.pts > mine.pts ? `Best add: <b>${nm(best.pid)}</b> (${d(best.pts, mine.pts)} vs yours)` : 'Your defense is already the best available this week.'}</div>` : ''}
      <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th style="text-align:left">Defense</th><th>Opp</th><th>Proj</th><th>vs yours</th><th>Matchup</th></tr></thead><tbody>
        ${mine ? line(mine, 'mine') : ''}${free.slice(0, 10).map(r => line(r, 'free')).join('')}</tbody></table>
      ${missing > 0 ? `<div class="pr-dim" style="margin-top:4px">Scoring data missing for ${missing} team(s): league average used.</div>` : ''}
      <div class="pr-dim" style="margin-top:6px">Defenses on bye are left out. Projection = projected sacks, turnovers, touchdowns and return yards (punt and kick) plus the expected value of this league's points-allowed and yards-allowed brackets. * = bad feed value replaced.</div>`;
  } catch(e) { el.innerHTML = `<div class="pr-dim">Defense streaming unavailable: ${escHtml(e.message)}</div>`; }
}

// ── Playoff race: every team's projected finish, from the same simulation as the summary table ──
function renderLeagueDetailRace() {
  const bn = document.getElementById('ldw-banner');
  if (bn) { bn.style.display = 'none'; bn.innerHTML = ''; }
  const grid = document.getElementById('ld-team-grid');
  grid.classList.add('pr-mode');
  const msg = t => { grid.innerHTML = `<div style="color:#64748b;font-size:13px;padding:20px">${t}</div>`; };
  if (!leagueMeta?.league_id) return msg('No league loaded.');
  const o = ensureOutlook(leagueMeta);
  if (!o) return msg('Projecting every team’s remaining schedule…');
  if (o.skip) return msg(escHtml(o.skip));
  if (!o.teams?.length) return msg('No projection available yet.');

  const weekNums = o.weeks.map(x => x.w);
  const flags = o.weekFlags || {};
  const mineT = o.teams.find(t => t.mine), projBye = !!(mineT && o.byes > 0 && mineT.seed <= o.byes && !(o.r1 && o.startWk > o.r1.wk));
  const regSet = new Set(weekNums), poByW = Object.fromEntries((o.po || []).map(p => [p.w, p]));
  // Rolling window: the next four unfinished weeks (a week drops off on the Tuesday after it is played); weeks after the regular season are your playoff path.
  const cols = [...weekNums, ...(o.po || []).map(p => p.w).filter(w => !regSet.has(w) && w >= o.startWk)].slice(0, 4);
  const poCell = (t, p) => {
    if (!p || !t.mine) return `<td class="pr-wk"><span class="po-box none pr-box"><b>—</b><i>${t.mine ? '' : 'you only'}</i></span></td>`;
    if (projBye && p.w === o.r1?.wk) return `<td class="pr-wk"><span class="po-box none pr-box" title="Projected seed #${mineT.seed}: first-round bye. You get one in ${Math.round(p.pBye * 100)}% of simulations."><b>BYE</b><i>seed #${mineT.seed}</i><i>${Math.round(p.pBye * 100)}% in sims</i></span></td>`;
    if (p.pBye >= 0.995 || p.pWin == null) return `<td class="pr-wk"><span class="po-box none pr-box"><b>${p.pBye >= 0.995 ? 'BYE' : '—'}</b><i>${Math.round(p.pBye * 100)}%</i></span></td>`;
    const h = winProbHue(p.pWin), opp = p.opp || '?', short = opp.length > 11 ? opp.slice(0, 10) + '…' : opp;
    const tip = `Week ${p.w}: ${Math.round(p.pWin * 100)}% to beat ${opp} (if you are in the game)\nYou are in the game in ${Math.round(p.pPlay * 100)}% of simulations; bye in ${Math.round(p.pBye * 100)}%`;
    return `<td class="pr-wk"><span class="po-box pr-box" title="${escHtml(tip)}" style="background:hsl(${h},55%,22%);border-color:hsl(${h},60%,36%);color:hsl(${h},75%,82%)"><b>${Math.round(p.pWin * 100)}%</b><i>vs ${escHtml(short)}</i><i>${Math.round(p.pPlay * 100)}% in game${p.pBye >= 0.05 ? ' · ' + Math.round(p.pBye * 100) + '% bye' : ''}</i></span></td>`;
  };
  const head = cols.map(w => !regSet.has(w) ? `<th class="pr-wk" title="Playoff week: your win chance vs your most likely opponent if you are in the game">Wk ${w} ★</th>` : `<th class="pr-wk" title="${flags[w]?.est ? 'Projections for this week are not published yet: latest known values used. ' : ''}${flags[w]?.live ? 'Games in progress: played players count at their actual score. ' : ''}">Wk ${w}${flags[w]?.est ? '*' : ''}${flags[w]?.live ? ' ●' : ''}</th>`).join('');
  const rows = o.teams.map(t => {
    const byW = Object.fromEntries(t.weeks.map(x => [x.w, x]));
    const cells = cols.map(w => {
      if (!regSet.has(w)) return poCell(t, poByW[w]);
      const x = byW[w];
      if (!x || x.p == null) return `<td class="pr-wk"><span class="po-box none pr-box"><b>—</b><i>no game</i></span></td>`;
      const h = winProbHue(x.p), pct = Math.round(x.p * 100);
      const med = o.median && x.pMed != null ? `<i>med ${Math.round(x.pMed * 100)}%</i>` : '';
      const opp = (x.opp || '?'), short = opp.length > 11 ? opp.slice(0, 10) + '…' : opp;
      const oppW = o.teams.find(q => q.id === x.oppId)?.weeks.find(q => q.w === w);
      const outTxt = (e, who) => e ? [e.byeOut?.length ? `${who} on bye: ${e.byeOut.slice(0, 5).join(', ')}` : '', e.irOut?.length ? `${who} injured/out: ${e.irOut.slice(0, 5).join(', ')}` : ''].filter(Boolean).join('\n') : '';
      const tip = `Week ${w}: ${pct}% to beat ${opp}` + (x.mean != null && oppW?.mean != null ? `\nProjected best lineups: ${Math.round(x.mean)} to ${Math.round(oppW.mean)}` : '')
        + (outTxt(x, 'This team') ? '\n' + outTxt(x, 'This team') : '') + (outTxt(oppW, 'Opponent') ? '\n' + outTxt(oppW, 'Opponent') : '')
        + (o.median && x.pMed != null ? `\n${Math.round(x.pMed * 100)}% to beat the league median` : '');
      return `<td class="pr-wk"><span class="po-box pr-box" title="${escHtml(tip)}" style="background:hsl(${h},55%,22%);border-color:hsl(${h},60%,36%);color:hsl(${h},75%,82%)"><b>${pct}%</b><i>vs ${escHtml(short)}</i>${med}</span></td>`;
    }).join('');
    const sc = outlookSeedColor(t.seed, o.nPlayoff);
    const bye = o.byes > 0 && t.seed <= o.byes;
    const range = t.seedLo === t.seedHi ? `#${t.seed}` : `#${t.seedLo}–#${t.seedHi}`;
    return `<tr class="${t.mine ? 'pr-mine' : ''}${bye ? ' pr-bye' : ''}${t.seed === o.nPlayoff ? ' pr-cut' : ''}">
      <td class="pr-seed"><span class="pr-seedbadge" style="border-color:${sc};color:${sc}">${t.seed}</span></td>
      <td class="pr-team">${escHtml(t.name)}${t.mine ? ' <span class="pr-you">you</span>' : ''}${bye ? ' <span class="po-bye">★ BYE</span>' : ''}${t.user && t.user !== t.name ? `<div class="pr-user">@${escHtml(t.user)}</div>` : ''}</td>
      <td class="pr-num">${fmtRec(t.cur.w, t.cur.l)}</td>
      <td class="pr-num" title="Sum of the weekly win probabilities shown to the right">+${t.exp.toFixed(1)} <span class="pr-dim">of ${t.games}</span></td>
      <td class="pr-num pr-final" title="${t.finalW.toFixed(1)}–${t.finalL.toFixed(1)} before rounding">${Math.round(t.finalW)}–${Math.round(t.cur.w + t.cur.l + t.games) - Math.round(t.finalW)}<div class="pr-dim" style="font-size:11px;font-weight:400">${t.finalW.toFixed(1)} exp. wins</div></td>
      <td class="pr-num"><b style="color:${sc}">${outlookPctText(t.prob)}</b>${o.byes > 0 && t.byeProb >= 0.05 ? `<div class="pr-dim" style="color:#e6b422">${outlookPctText(t.byeProb)} bye</div>` : ''}</td>
      ${o.hasDiv ? `<td class="pr-num">${escHtml(t.divName || '')}<div class="pr-dim">${t.divRank === 1 ? '<span class="pr-lead">DIV LEADER</span>' : 'div #' + t.divRank}</div></td>
      <td class="pr-num" title="Chance of finishing first in the division, which guarantees a playoff spot"><b>${outlookPctText(t.pDiv)}</b></td>
      <td class="pr-num" title="Chance of making the playoffs without winning the division">${outlookPctText(t.pWild)}</td>` : ''}
      <td class="pr-num pr-dim">${range}</td>
      ${cells}
    </tr>`;
  }).join('');
  const divHead = o.hasDiv ? `<th>Division</th><th title="Chance of winning the division (a guaranteed playoff spot)">Div title</th><th title="Chance of making the playoffs as a wildcard">Wildcard</th>` : '';

  // Division leaders, tiebreakers and the wildcard race.
  let divPanel = '';
  if (o.hasDiv) {
    const byId = Object.fromEntries(o.teams.map(t => [t.id, t]));
    const tieTxt = t => !t.tie ? '' :
      t.tie.state === 'holds' ? `holds the tiebreaker over ${t.tie.vs} (head-to-head ${fmtRec(t.tie.w, t.tie.l)})` :
      t.tie.state === 'trails' ? `trails ${t.tie.vs} on head-to-head (${fmtRec(t.tie.w, t.tie.l)})` :
      t.tie.how === 'split' ? `split head-to-head with ${t.tie.vs}, so points for decides` :
      `no head-to-head yet with ${t.tie.vs}, so points for decides`;
    const userLine = t => t.user && t.user !== t.name ? `<div class="pr-user">@${escHtml(t.user)}</div>` : '';
    const projRec = t => {                                   // whole-number projected final record
      const w = Math.round(t.finalW), g = Math.round(t.cur.w + t.cur.l + t.games);
      return { w, l: g - w };
    };
    const divRows = o.divisions.map(d => `<div class="pr-div"><div class="pr-divname">${escHtml(d.name)}</div>${d.order.map((m, i) => {
      const t = byId[m.id]; if (!t) return '';
      const p = projRec(t);
      return `<div class="pr-divrow${t.mine ? ' mine' : ''}"><span class="pr-divpos">${i + 1}</span>${escHtml(t.name)}`
           + `<span class="pr-divp">${outlookPctText(t.pDiv)} to win it</span>${userLine(t)}`
           + `<div class="pr-dim">Now ${fmtRec(t.cur.w, t.cur.l)} → projected ${fmtRec(p.w, p.l)}${i === 0 ? ` · likely seed #${t.seed}${t.seed > o.nPlayoff - 2 ? ' (division title = in, but seeded by record)' : ''}` : ''}</div>`
           + `${t.tie ? `<div class="pr-tie">${tieTxt(t)}</div>` : ''}</div>`;
    }).join('')}</div>`).join('');

    // Wildcard race: everyone except the team most likely to win each division, in projected order.
    const wcSpots = o.nPlayoff - o.divisions.length;
    const projWinners = new Set(o.divisions.map(d => d.order.map(m => byId[m.id]).filter(Boolean)
      .sort((a, b) => (b.pDiv - a.pDiv) || (a.seed - b.seed))[0]?.id));
    const wc = o.teams.filter(t => !projWinners.has(t.id)).sort((a, b) => a.seed - b.seed).slice(0, wcSpots + 3);
    // One sentence on why this team sits where it does, set against its closest neighbour: the team just
    // behind it if it is in a wildcard spot, the team just ahead if it is out.
    const gm = n => `${n} game${n === 1 ? '' : 's'}`;
    const whyText = (t, i) => {
      const u = i < wcSpots ? wc[i + 1] : wc[i - 1];
      if (!u) return '';
      const a = projRec(t), b = projRec(u), inSpot = i < wcSpots, ahead = u === wc[i + 1];
      const tag = inSpot ? 'in a wildcard spot' : 'outside the wildcard spots';
      if (a.w !== b.w) {
        const d = Math.abs(a.w - b.w);
        const rel = `Projected ${fmtRec(a.w, a.l)}, ${gm(d)} ${a.w > b.w ? 'ahead of' : 'behind'} ${u.name} (${fmtRec(b.w, b.l)})`;
        const expected = inSpot ? a.w > b.w : a.w < b.w;      // the record gap explains the order
        return expected ? `${rel}, so ${tag}.`
                        : `${rel}, but ranks ${inSpot ? 'ahead' : 'behind'} on the simulated finish (${outlookPctText(t.pWild)} vs ${outlookPctText(u.pWild)} wildcard odds).`;
      }
      // Three or more teams on the same projected record: head-to-head only for a clean sweep, otherwise points for.
      const grp = o.teams.filter(q => projRec(q).w === a.w);
      if (grp.length >= 3) {
        const hw3 = (x, y) => o.h2h?.[x]?.[y] || 0, ids3 = grp.map(q => q.id), sw = outlookSweep(ids3, hw3);
        const nmOf = id => grp.find(q => q.id === id)?.name;
        const pfList = grp.slice().sort((x, y) => (o.pf?.[y.id] || 0) - (o.pf?.[x.id] || 0)).map(q => `${q.name} ${Math.round(o.pf?.[q.id] || 0)}`).join(', ');
        if (o.manual && grp.every(q => o.manual.includes(q.id))) return `${grp.length}-way tie at ${fmtRec(a.w, a.l)}. League ruling: seeded ${o.manual.map(id => grp.find(q => q.id === id)?.name).filter(Boolean).join(', then ')}, overriding the tiebreaker procedure.`;
        if (o.tieRule === 'record') {
          const hw4 = (x, y) => o.h2h?.[x]?.[y] || 0, rem = grp.slice(), order = [];
          const pcOf = (m, set) => { let w = 0, l = 0; set.forEach(z => { if (z !== m) { w += hw4(m.id, z.id); l += hw4(z.id, m.id); } }); return { w, l, p: w + l ? w / (w + l) : 0.5 }; };
          const parts = [];
          let left = rem.slice();
          while (left.length > 1) {
            const sc = left.map(m => ({ m, ...pcOf(m, left) })).sort((x, y) => y.p - x.p);
            if (sc[0].p === sc[1].p) { parts.push(`${left.map(q => q.name).join(' / ')} level, so points for decides`); break; }
            parts.push(`${sc[0].m.name} ${fmtRec(sc[0].w, sc[0].l)} against ${left.length === grp.length ? 'the other tied teams' : left.filter(z => z !== sc[0].m).map(z => z.name).join(' and ')} is seated #${order.length + 1}`);
            order.push(sc[0].m); left = left.filter(z => z !== sc[0].m);
          }
          return `${grp.length}-way tie at ${fmtRec(a.w, a.l)}. League ruling: best record against the other tied teams is seated first, then the rest are re-seeded. ${parts.join('; ')}.`;
        }
        const how = sw.top != null ? `${nmOf(sw.top)} beat every other tied team, so is seated first and the rest are re-seeded.`
                  : sw.bottom != null ? `${nmOf(sw.bottom)} lost to every other tied team, so is seated last and the rest are re-seeded.`
                  : `No team swept or was swept by the others, so head-to-head is not used and season points for decides: ${pfList}.`;
        return `${grp.length}-way tie at ${fmtRec(a.w, a.l)}. ${how}`;
      }
      // Same projected record: the tiebreakers decide.
      const h = o.h2h?.[t.id]?.[u.id] || 0, hb = o.h2h?.[u.id]?.[t.id] || 0;
      const pfDiff = Math.round((o.pf?.[t.id] || 0) - (o.pf?.[u.id] || 0));
      const pf = pfDiff === 0 ? 'level on points for' : pfDiff > 0 ? `${pfDiff} points ahead on points for` : `${-pfDiff} points behind on points for`;
      if (h > hb) return `Same projected record as ${u.name} (${fmtRec(a.w, a.l)}); holds the head-to-head tiebreaker (${fmtRec(h, hb)}), so ${tag}.`;
      if (hb > h) return `Same projected record as ${u.name} (${fmtRec(a.w, a.l)}), but trails on head-to-head (${fmtRec(h, hb)}), so ${tag}${inSpot ? ' only if that tie breaks its way' : ''}.`;
      if (h + hb > 0) return `Same projected record as ${u.name} (${fmtRec(a.w, a.l)}); head-to-head is split, so points for decides and it is ${pf}.`;
      return `Same projected record as ${u.name} (${fmtRec(a.w, a.l)}); no head-to-head yet, so points for decides and it is ${pf}.`;
    };
    const wcRows = wc.map((t, i) => {
      const p = projRec(t);
      return `<div class="pr-divrow${t.mine ? ' mine' : ''}${i === wcSpots - 1 ? ' pr-wccut' : ''}"><span class="pr-divpos">${i + 1}</span>${escHtml(t.name)}`
           + `<span class="pr-divp">${outlookPctText(t.pWild)} wildcard</span>${userLine(t)}`
           + `<div class="pr-dim">Now ${fmtRec(t.cur.w, t.cur.l)} → projected ${fmtRec(p.w, p.l)} · ${escHtml(t.divName || '')}</div>`
           + `<div class="pr-why">${escHtml(whyText(t, i))}</div></div>`;
    }).join('');
    divPanel = `<div class="pr-panels"><div class="pr-panel"><div class="pr-title" style="font-size:13px">Division leaders</div><div class="pr-dim" style="margin-bottom:6px">A division title guarantees a playoff spot, not a high seed: all qualifiers are seeded by overall record (then head-to-head, then points for), so a division winner can be the last seed.</div>${divRows}</div>
      <div class="pr-panel"><div class="pr-title" style="font-size:13px">Wildcard race <span class="pr-dim">· ${wcSpots} spot${wcSpots === 1 ? '' : 's'} after the division winners</span></div>${wcRows}</div></div>`;
  }


  // Championship forecast: odds to make it, reach the final and win, for every team.
  let titlePanel = '';
  if (o.title) {
    const tt = o.title, tm2 = Object.fromEntries(o.teams.map(t => [t.id, t]));
    const nm2 = id => { const t = tm2[id]; return t ? `${escHtml(t.name)}${t.user && t.user !== t.name ? ` <span class="pr-dim">@${escHtml(t.user)}</span>` : ''}` : id; };
    const rowsT = tt.teams.filter(x => x.made >= 0.005).map(x => `<tr${x.mine ? ' class="mine"' : ''}><td style="text-align:left">${nm2(x.id)}</td><td>${outlookPctText(x.made)}</td><td>${outlookPctText(x.inFinal)}</td><td><b>${outlookPctText(x.champ)}</b></td></tr>`).join('');
    titlePanel = `<div class="pr-panels"><div class="pr-panel"><div class="pr-title" style="font-size:13px">Championship forecast <span class="pr-dim">· weeks ${tt.pwk}–${tt.champWk}, 3,000 simulations</span></div>
      <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th style="text-align:left">Team</th><th>Playoffs</th><th>Reach final</th><th>Title</th></tr></thead><tbody>${rowsT}</tbody></table>
      <div class="pr-dim" style="margin-top:6px">Each simulated regular season is seeded with the league's tiebreakers, then the bracket is played with every team's projected lineup for weeks ${tt.pwk}–${tt.champWk}.</div></div></div>`;
  }


  // Why your projection moves week to week.
  let whyPanel = '';
  if (o.why) {
    const y = o.why;
    const pc = { QB: '#ef4444', RB: '#22c55e', WR: '#3b82f6', TE: '#f59e0b' };
    const head = y.weeks.map(w => `<th title="${y.est[w] ? 'Projections not published yet for this week: latest known values used' : ''}">Wk ${w}${w >= (o.title?.pwk || 99) ? ' ★' : ''}${y.est[w] ? '*' : ''}</th>`).join('');
    const cellW = (r, w) => {
      const c = r.cells[w], col = pc[r.pos], opp = c.opp ? ` · vs ${escHtml(c.opp)}` : '';
      if (c.st === 'start') return `<td style="text-align:center;padding:4px 6px"><div style="display:inline-block;min-width:46px;padding:3px 8px;border-radius:7px;background:${col};color:#0b1220;font-weight:800;font-size:13px">${c.v.toFixed(1)}</div><div style="font-size:10px;color:${col};font-weight:700">${c.slot || r.pos}<span class="pr-dim" style="font-weight:400">${opp}</span></div></td>`;
      if (c.st === 'bye' || c.st === 'out') return `<td style="text-align:center;padding:4px 6px"><span style="display:inline-block;padding:2px 7px;border-radius:5px;border:1px dashed ${c.st === 'bye' ? '#f87171' : '#fbbf24'};color:${c.st === 'bye' ? '#f87171' : '#fbbf24'};font-weight:700;font-size:11px">${c.st === 'bye' ? 'BYE' : 'OUT'}</span><div class="pr-dim" style="font-size:10px">would be ${c.v.toFixed(1)}</div></td>`;
      return `<td style="text-align:center;padding:4px 6px;color:#64748b">${c.v.toFixed(1)}<div style="font-size:10px">bench${opp}</div></td>`;
    };
    const rowsW = y.rows.map(r => `<tr style="border-top:1px solid #1e2530"><td style="text-align:left;white-space:nowrap"><span style="color:${pc[r.pos]};font-weight:800">${r.pos}</span> ${escHtml(r.name)} <span class="pr-dim">${escHtml(r.team)}</span></td>${y.weeks.map(w => cellW(r, w)).join('')}</tr>`).join('');
    whyPanel = `<div class="pr-panels"><div class="pr-panel" style="grid-column:1/-1"><div class="pr-title" style="font-size:13px">Why your projection moves week to week <span class="pr-dim">· Salmon St scoring</span></div>
      <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th style="text-align:left">Player</th>${head}</tr></thead><tbody>${rowsW}
      <tr style="border-top:1px solid #444;font-weight:700"><td style="text-align:left">Lineup total <span class="pr-dim">(starters, incl. K/DEF)</span></td>${y.weeks.map(w => `<td style="text-align:center">${y.total[w].toFixed(1)}</td>`).join('')}</tr>
      <tr><td class="pr-dim" style="text-align:left">What changed</td>${y.weeks.map(w => `<td class="pr-dim" style="font-size:10px;text-align:center">${escHtml(y.notes[w] || '')}</td>`).join('')}</tr></tbody></table>
      <div class="pr-dim" style="margin-top:6px">Filled colored badge = starts in your best lineup that week (with the slot he fills); gray = bench; dashed BYE / OUT = unavailable (the number shown is what he would score). Opponent is the NFL matchup behind that projection. Returns use the return weeks set in the race view.</div></div></div>`;
  }

  // Seeding under the NFL's tiebreaker rules (one conference, the league's divisions).
  let nflPanel = '';
  if (o.nfl) {
    const n = o.nfl, nmN = id => escHtml(n.names[id] || id);
    const mySeed = Object.fromEntries(o.teams.map(t => [t.id, t.seed]));
    const rowN = x => `<tr style="border-top:1px solid #1e2530"><td style="text-align:center"><b>${x.seed}</b></td><td style="text-align:left">${nmN(x.id)}${o.teams.find(t => t.id === x.id)?.mine ? ' <span class="pr-you">you</span>' : ''}</td><td>${x.w}-${x.l}${x.t ? '-' + x.t : ''}</td><td style="text-align:left" class="pr-dim">${x.winner ? '<b style="color:#e6b422">Division winner</b> · ' : 'Wild card · '}${escHtml(x.div)}</td><td>${mySeed[x.id] != null && mySeed[x.id] !== x.seed ? `<span style="color:#fbbf24">#${mySeed[x.id]} in the table above</span>` : '<span class="pr-dim">same</span>'}</td></tr>`;
    const logN = n.logs.map(l => `<div style="margin-top:8px"><b style="color:#cbd5e1">${escHtml(l.label)}</b>${l.lines.map(t => `<div class="pr-dim" style="margin-left:10px">• ${escHtml(t)}</div>`).join('')}</div>`).join('');
    nflPanel = `<div class="pr-panels"><div class="pr-panel" style="grid-column:1/-1"><div class="pr-title" style="font-size:13px">Seeding under NFL tiebreaker rules <span class="pr-dim">· one conference, ${o.divisions.length} divisions${n.nProj ? ' · remaining games use the projected winner' : ' · final regular-season standings'}</span></div>
      <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th>Seed</th><th style="text-align:left">Team</th><th>Record</th><th style="text-align:left">Path</th><th>Compared with this league's seeding</th></tr></thead><tbody>${n.seeds.map(rowN).join('')}${n.out.map(x => `<tr style="border-top:1px solid #1e2530;opacity:.65"><td style="text-align:center">out</td><td style="text-align:left">${nmN(x.id)}</td><td>${x.w}-${x.l}${x.t ? '-' + x.t : ''}</td><td class="pr-dim" style="text-align:left">First team out</td><td></td></tr>`).join('')}</tbody></table>
      <div class="pr-dim" style="margin-top:8px">Division winners take seeds 1 to ${o.divisions.length} in order of record, wild cards take the rest, and the top ${o.byes} seeds get byes. Ties: head-to-head, division record (division ties only), common games (minimum 4), strength of victory, strength of schedule, combined points scored and allowed rankings, net points in common games, net points in all games. A tie of three or more clubs uses a head-to-head sweep first; when one club is seated or only two remain, the process restarts with the two-club steps. Clubs from the same division in a wild-card tie are sorted by the division tiebreaker first. Conference record equals overall record here, net touchdowns are not tracked, and a final coin toss is replaced by season points for.</div>
      ${logN ? `<div style="margin-top:6px"><b style="font-size:12px">How ties were broken</b>${logN}</div>` : ''}</div></div>`;
  }

  // Week-15 first round: most likely opponents for you and the most likely pairings overall.
  let r1Panel = '';
  if (o.r1) {
    const tm = Object.fromEntries(o.teams.map(t => [t.id, t]));
    const nm = id => { const t = tm[id]; return t ? `${escHtml(t.name)}${t.user && t.user !== t.name ? ` <span class="pr-dim">@${escHtml(t.user)}</span>` : ''}` : id; };
    const pc = p => outlookPctText(p);
    const slotChip = s => { const col = s === 'FLEX' ? '#a855f7' : (POS_CHIP_COLOR[s] || '#374151'); return `<span style="display:inline-block;min-width:38px;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:800;color:#fff;background:${col}55;border:1px solid ${col}">${s}</span>`; };
    const pctBadge = p => { if (p == null) return ''; const h = winProbHue(p); return `<span style="display:inline-block;padding:2px 8px;border-radius:5px;font-weight:800;background:hsl(${h},55%,22%);border:1px solid hsl(${h},60%,36%);color:hsl(${h},75%,82%)">${Math.round(p * 100)}%</span>`; };
    const f1 = v => v == null ? '–' : v.toFixed(1);
    // Head-to-head lineups for your most likely opponent.
    const h2hTbl = x => {
      if (!x.myLU || !x.theirLU) return '';
      const c = (p, al) => p ? `<td style="text-align:${al}">${escHtml(p.name)} <span class="pr-dim">${p.proj.toFixed(1)}</span> <span style="display:inline-block;margin-left:4px;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:800;letter-spacing:.3px;background:${p.opp ? '#334155' : '#3f1d1d'};border:1px solid ${p.opp ? '#64748b' : '#7f1d1d'};color:${p.opp ? '#f1f5f9' : '#fca5a5'}">${p.opp ? 'vs ' + escHtml(p.opp) : 'BYE'}</span></td>` : '<td></td>';
      // Pair players slot by slot (second RB with second RB, FLEX with FLEX), so a missing slot never shifts the rows.
      const pairs = [], by = (L, s) => L.filter(p => p.slot === s);
      ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'DEF'].forEach(s => {
        const A = by(x.myLU, s), B = by(x.theirLU, s);
        for (let i = 0; i < Math.max(A.length, B.length); i++) pairs.push([A[i], B[i], s]);
      });
      const rows = pairs.map(([a, b, s]) => {
        const lead = a && b ? (a.proj >= b.proj ? 'me' : 'them') : '';
        a = a ? { ...a, slot: s } : a; b = b ? { ...b, slot: s } : b;
        return `<tr><td style="text-align:right;${lead === 'me' ? 'font-weight:600' : ''}">${c(a, 'right').replace(/^<td[^>]*>|<\/td>$/g, '')}</td><td style="text-align:center">${slotChip((a || b).slot)}</td><td style="${lead === 'them' ? 'font-weight:600' : ''}">${c(b, 'left').replace(/^<td[^>]*>|<\/td>$/g, '')}</td></tr>`;
      }).join('');
      return `<div class="pr-panel"><div class="pr-title" style="font-size:13px">Week ${x.wk || o.r1.wk}: you vs ${nm(x.id)} <span class="pr-dim">· ${x.cond ? pc(x.p) + ' of runs where you play it' : pc(x.p) + ' of simulations' + (x.projected ? ' · projected opponent' : '')}</span></div>
        <table style="width:100%;font-size:11px;border-collapse:collapse"><thead><tr><th style="text-align:right">You</th><th></th><th style="text-align:left">${nm(x.id)}</th></tr></thead><tbody>${rows}
        <tr style="border-top:1px solid #444;font-weight:700"><td style="text-align:right">${f1(x.me)}</td><td class="pr-dim" style="text-align:center">Total</td><td>${f1(x.them)}</td></tr>
        <tr><td style="text-align:right;padding-top:6px">${pctBadge(x.win)}</td><td class="pr-dim" style="text-align:center">Win %</td><td style="padding-top:6px">${pctBadge(x.win == null ? null : 1 - x.win)}</td></tr></tbody></table></div>`;
    };
    const others = o.r1.opps.slice(1).map(x => `${nm(x.id)} ${pc(x.p)}`).join(' · ');
    const byeCard = (w, txt) => `<div class="pr-panel"><div class="pr-title" style="font-size:13px">Week ${w}: ${txt}</div><div class="pr-dim">${w === o.r1.wk ? `Seed #${mineT.seed}: you play in ${Math.round((o.po?.[0]?.pPlay || 0) * 100)}% of simulations.` : 'No opponent in most simulations.'}</div></div>`;
    const cards = [], afterR1 = o.startWk > o.r1.wk;     // the first playoff week is over: show the weeks still to play
    if (!afterR1) cards.push(projBye ? byeCard(o.r1.wk, 'projected first-round bye') : (o.r1.opps[0] ? h2hTbl({ ...o.r1.opps[0], wk: o.r1.wk }) : byeCard(o.r1.wk, 'no game')));
    (o.po || []).filter(p => afterR1 ? p.w >= o.startWk : p.w > o.r1.wk).forEach(p => {
      cards.push(p.oppId != null && p.myLU && p.theirLU
        ? h2hTbl({ id: p.oppId, p: p.pOpp, me: p.myMean, them: p.oppMean, win: p.pWin, myLU: p.myLU, theirLU: p.theirLU, wk: p.w, cond: true })
        : byeCard(p.w, 'no likely opponent'));
    });
    r1Panel = `<div class="pr-panels" style="display:grid;grid-template-columns:repeat(${Math.max(1, cards.length)},minmax(0,1fr));gap:10px;overflow-x:auto">${cards.join('')}</div><div class="pr-dim" style="margin:6px 0 10px">Weeks after the first assume you win the round before: the opponent is the team you most often meet in that round, with each team's best projected lineup (byes and injury returns applied).${others ? ` Other possible week-${o.r1.wk} opponents: ${others}.` : ''}</div>`;
  }

  // Week-15 optimizer: free agents who would improve your lineup.
  let optPanel = '';
  if (o.opt && o.r1 && !projBye && !(o.startWk > o.r1.wk && !(o.po || []).find(p => p.w === o.startWk && p.pPlay > 0.5))) {
    const op = o.opt, cp = o.startWk > o.r1.wk ? (o.po || []).find(p => p.w === o.startWk) : null, opp = cp ? { id: cp.oppId, win: cp.pWin, me: cp.myMean, them: cp.oppMean, sd: cp.sd, alive: cp.pPlay > 0.5 } : o.r1.opps[0], pcol = { QB: '#ef4444', RB: '#22c55e', WR: '#3b82f6', TE: '#f59e0b', DEF: '#a855f7' };
    const base = opp && opp.win != null ? opp.win : null;
    const winNew = g => (opp && opp.sd > 0 && g != null) ? normalCdf((opp.me + g - opp.them) / opp.sd) : null;
    const pill = x => `<span style="display:inline-block;margin-left:4px;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:800;background:${x.opp ? '#334155' : '#3f1d1d'};border:1px solid ${x.opp ? '#64748b' : '#7f1d1d'};color:${x.opp ? '#f1f5f9' : '#fca5a5'}">${x.opp ? 'vs ' + escHtml(x.opp) : 'BYE'}</span>`;
    const row = x => {
      const w2 = winNew(x.gain), d = w2 != null && base != null ? Math.round((w2 - base) * 100) : null;
      const gain = x.gain == null ? '<span class="pr-dim">bench</span>' : `<b style="color:${x.gain > 0.05 ? '#4ade80' : '#94a3b8'}">${x.gain > 0 ? '+' : ''}${x.gain.toFixed(1)}</b>`;
      return `<tr style="border-top:1px solid #1e2530"><td style="text-align:left"><span style="color:${pcol[x.pos]};font-weight:800">${x.pos}</span> ${escHtml(x.name)} <span class="pr-dim">${escHtml(x.team)}</span>${pill(x)}</td><td>${x.proj.toFixed(1)}</td><td class="pr-dim" style="text-align:left">${x.replaces ? 'over ' + escHtml(x.replaces) : '—'}</td><td>${gain}</td><td>${d != null && x.gain > 0.05 ? `<b>${Math.round(base * 100)}% → ${Math.round(w2 * 100)}%</b> <span class="pr-dim">(+${d})</span>` : '<span class="pr-dim">—</span>'}</td></tr>`;
    };
    const sec = (t, rows, empty) => `<tr><td colspan="5" style="text-align:left;padding-top:8px;font-weight:700;color:#cbd5e1">${t}</td></tr>${rows.length ? rows.map(row).join('') : `<tr><td colspan="5" class="pr-dim" style="text-align:left">${empty}</td></tr>`}`;
    const defBetter = op.defs.filter(x => x.gain != null ? x.gain > 0.05 : true);
    optPanel = `<div class="pr-panels"><div class="pr-panel" style="grid-column:1/-1"><div class="pr-title" style="font-size:13px">Week ${op.wk} optimizer <span class="pr-dim">· available free agents who would start in your best lineup</span></div>
      <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th style="text-align:left">Available player</th><th>Proj</th><th style="text-align:left">Takes the place of</th><th>Lineup gain</th><th>Win % vs ${opp ? escHtml(opp.id != null ? (o.teams.find(t => t.id === opp.id)?.name || '') : '') : 'opponent'}</th></tr></thead><tbody>
      ${sec('Flex / RB / WR / TE', op.skill, 'No available RB, WR or TE would start over your current lineup.')}
      ${sec(`Defense <span class="pr-dim" style="font-weight:400">· yours: ${op.myDef ? escHtml(op.myDef.name) + ' ' + op.myDef.proj.toFixed(1) + (op.myDef.fa ? ' (none rostered: best waiver assumed)' : '') : 'none'}</span>`, defBetter, 'No available defense projects above yours.')}
      ${sec(`Quarterback <span class="pr-dim" style="font-weight:400">· yours: ${op.myQb.map(q => escHtml(q.name) + ' ' + q.proj.toFixed(1)).join(', ') || 'none'}</span>`, op.qbs, 'No quarterback available.')}
      </tbody></table>
      <div class="pr-dim" style="margin-top:6px">Gain = change in your projected week-${op.wk} lineup total with this player added (league scoring, byes and injuries applied). Win % uses your most likely opponent. Kickers are not included. You would need to drop someone to make room, and waiver priority or FAAB can decide whether you actually get him.</div></div></div>`;
  }

  // Lineup assumptions: injured players on your roster and the week each is assumed back.
  let injPanel = '';
  if (o.injured?.length) {
    const rows = o.injured.map(p => {
      const cur = _retWeeks[p.pid], weeks = [];
      for (let w = o.startWk; w <= 14; w++) weeks.push(w);
      return `<div class="pr-divrow" style="padding-left:0">${escHtml(p.name)} <span class="pr-dim">${escHtml(p.status || 'flagged')}</span>
        <select class="pr-sel" onchange="rcRet('${p.pid}', this.value)"><option value="d"${cur == null ? ' selected' : ''}>Default: ${p.def > 14 ? 'out for the season' : 'back week ' + p.def}</option>
        ${weeks.map(w => `<option value="${w}"${cur === w ? ' selected' : ''}>Back week ${w}</option>`).join('')}<option value="99"${cur === 99 ? ' selected' : ''}>Out for the season</option></select></div>`;
    }).join('');
    injPanel = `<div class="pr-panel"><div class="pr-title" style="font-size:13px">Lineup assumptions: injured players <span class="pr-dim">· when each is assumed back</span></div>${rows}
      <div class="pr-dim" style="margin-top:6px">Sleeper gives no return dates. Defaults: IR, PUP or suspended = 4 games, Out = this week and next, Doubtful = this week. Byes are always skipped. Your choice applies in every league he is on.</div></div>`;
  }

  grid.innerHTML = `<div class="pr-wrap">
    <div class="pr-title">Playoff race <span class="pr-dim">· top ${o.nPlayoff} of ${o.nTeams} qualify${o.byes > 0 ? ` · top ${o.byes} get a week-15 bye` : ''}${o.median ? ' · median league: each week counts two games' : ''}${o.lockedWk ? ` · week ${o.lockedWk} final and counted` : ''}</span></div>
    <table class="pr-table">
      <thead><tr><th>Seed</th><th style="text-align:left">Team</th><th>Now</th><th title="Expected wins from the remaining games: the sum of the weekly percentages">Exp. wins left</th><th title="Current record plus expected wins">Projected final</th><th title="Chance of finishing in the playoff field, from 3,000 simulated finishes">Playoffs</th>${divHead}<th title="Likely best to worst finish (10th to 90th percentile)">Range</th>${head}</tr></thead>
      <tbody>${rows}</tbody>
    </table>${nflPanel}${r1Panel}${optPanel}${divPanel}${titlePanel}${whyPanel}${(leagueMeta.roster_positions || []).includes('DEF') ? '<div class="pr-panels"><div class="pr-panel" id="def-stream" style="grid-column:1/-1">Loading defenses…</div></div>' : ''}${injPanel ? `<div class="pr-panels">${injPanel}</div>` : ''}
    <div class="pr-foot">Projected final = current record + the sum of each week's win probability. Seeds rank teams on projected whole wins (the rounded record shown), then head-to-head, then points for${o.hasDiv ? ', with division winners guaranteed a spot' : ''}. The exp. wins decimal under each record is shown for reference only and is not used for seeding. Playoff odds, bye odds and ranges come from 3,000 simulated finishes. Every team is assumed to start its best projected lineup, with byes and IR excluded.${o.anyEst ? ' * = projections not yet published for that week; latest known values used.' : ''}</div>
  </div>`;
  if (document.getElementById('def-stream')) renderDefStream(leagueMeta, o);
}

function renderLeagueDetail() {
  if (ldBoardMode === 'race') {
    renderLeagueDetailRace();
    renderWaiverWire();
    return;
  }
  if (ldBoardMode === 'weekly') {
    renderLeagueDetailWeekly();
    // The sidebar used to be drawn only by the Season path, so Weekly mode left it blank
    // or stale. It now follows the toggle.
    renderWaiverWire();
    return;
  }
  const bn = document.getElementById('ldw-banner');
  if (bn) { bn.style.display = 'none'; bn.innerHTML = ''; }
  const grid = document.getElementById('ld-team-grid');
  grid.innerHTML = '';

  const rosterPositions = leagueMeta.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN','BN','BN'];

  // Build user lookup: user_id → display_name
  const userMap = {};
  leagueUsers.forEach(u => { userMap[u.user_id] = u.display_name || u.username || 'Team'; });

  const rosterScores = computeTierStandings(rosterPositions, leagueRosters, leagueCsvPlayers, leagueProjections);

  // Pin user's team to the far left, rest remains best→worst
  const myIdx = rosterScores.findIndex(r => r.roster.roster_id === leagueMyRosterId);
  if (myIdx > 0) rosterScores.unshift(rosterScores.splice(myIdx, 1)[0]);

  // Build hot→cool color scale — accepts explicit min/max for per-position scaling
  const validTiers = rosterScores.map(r => r.avgTier).filter(t => t != null).map(parseFloat);
  const tierMin = validTiers.length ? Math.min(...validTiers) : 1;
  const tierMax = validTiers.length ? Math.max(...validTiers) : 10;
  function tierPillColor(avg, mn = tierMin, mx = tierMax) {
    if (avg == null) return '#374151';
    const t = mx === mn ? 0.5 : (avg - mn) / (mx - mn);
    const hue = Math.round(220 - t * 220); // blue → red
    return `hsl(${hue}, 72%, 38%)`;
  }

  // ── Positional breakdown ──
  const posGroupDefs = [
    { label: 'QB',   slots: new Set(['QB', 'SUPER_FLEX']) },
    { label: 'RB',   slots: new Set(['RB']) },
    { label: 'WR',   slots: new Set(['WR']) },
    { label: 'TE',   slots: new Set(['TE']) },
    { label: 'Flex', slots: new Set(['FLEX']) },
  ];

  // Pure position groups for bench (no flex blending)
  const benchPosDefs = ['QB','RB','WR','TE'];

  // Compute per-team starter positional stats + bench positional stats
  rosterScores.forEach(rs => {
    rs.posAvgs = {};
    posGroupDefs.forEach(({ label, slots }) => {
      const starters = rs.slots.filter(p => !p.bench && slots.has(p.slot));
      const tiered   = starters.filter(p => p.effTier != null).map(p => p.effTier);
      rs.posAvgs[label] = {
        avg:   calcAvg(tiered),   // stored as "x.x" string, null if none
        sd:    stdDev(tiered),
        count: starters.length,
      };
    });

    // Bench depth: group by player position, ranked players only
    rs.benchAvgs = {};
    benchPosDefs.forEach(pos => {
      // Bench stays ranked-players-only — no synthetic tier here, by design.
      const bench  = rs.slots.filter(p => p.bench && p.pos === pos && p.tier != null);
      const tiers  = bench.map(p => p.tier);
      rs.benchAvgs[pos] = {
        avg:   calcAvg(tiers),
        sd:    stdDev(tiers),
        count: tiers.length,
      };
    });
    // Overall bench avg + sd across all ranked bench players
    const allBenchTiered = rs.slots.filter(p => p.bench && p.tier != null).map(p => p.tier);
    rs.benchOverall = { avg: calcAvg(allBenchTiered), sd: stdDev(allBenchTiered), count: allBenchTiered.length };
  });

  // Per-position min/max for color scaling + best-team tracker
  const posRanges = {};
  const posBest   = {}; // label → roster_id of league-best (lowest avg)
  posGroupDefs.forEach(({ label }) => {
    const vals = rosterScores.map(r => r.posAvgs[label]?.avg).filter(v => v != null).map(parseFloat);
    posRanges[label] = { mn: vals.length ? Math.min(...vals) : 1, mx: vals.length ? Math.max(...vals) : 10 };
    let bestVal = Infinity, bestId = null;
    rosterScores.forEach(rs => {
      const avg = parseFloat(rs.posAvgs[label]?.avg);
      if (!isNaN(avg) && avg < bestVal) { bestVal = avg; bestId = rs.roster.roster_id; }
    });
    posBest[label] = bestId;
  });

  // Bench rank — sorted separately, display-only (doesn't affect column order)
  const benchRanked = [...rosterScores]
    .filter(r => r.benchOverall?.avg != null)
    .sort((a, b) => parseFloat(a.benchOverall.avg) - parseFloat(b.benchOverall.avg));
  benchRanked.forEach((rs, i) => { rs.benchRank = i + 1; });

  // Bench color ranges (per pure position + overall, across all teams)
  const benchRanges = {};
  benchPosDefs.forEach(pos => {
    const vals = rosterScores.map(r => r.benchAvgs[pos]?.avg).filter(v => v != null).map(parseFloat);
    benchRanges[pos] = { mn: vals.length ? Math.min(...vals) : 1, mx: vals.length ? Math.max(...vals) : 10 };
  });
  const benchOverallVals = rosterScores.map(r => r.benchOverall?.avg).filter(v => v != null).map(parseFloat);
  const benchOverallRange = {
    mn: benchOverallVals.length ? Math.min(...benchOverallVals) : 1,
    mx: benchOverallVals.length ? Math.max(...benchOverallVals) : 10,
  };

  rosterScores.forEach(({ roster, slots, avgTier, sdTier, posAvgs, benchAvgs, benchOverall, rank, benchRank }) => {
    const isMe     = roster.roster_id === leagueMyRosterId;
    const teamName = userMap[roster.owner_id] || `Team ${roster.roster_id}`;
    const wins     = roster.settings?.wins ?? 0;
    const losses   = roster.settings?.losses ?? 0;

    const col = document.createElement('div');
    col.className = 'ld-team-col' + (isMe ? ' my-team' : '');

    // Overall tier pill
    const tierPillHtml = avgTier != null
      ? `<div><span class="ld-tier-pill" style="background:${tierPillColor(parseFloat(avgTier))}">T ${avgTier}${sdTier != null ? ` <span style="font-weight:400;opacity:0.7">±${sdTier}</span>` : ''}</span></div>`
      : '';

    // Positional breakdown grid rows
    const posGridRows = posGroupDefs.map(({ label }) => {
      const { avg, sd, count } = posAvgs?.[label] || {};
      if (!count) return ''; // position not in this league format
      const { mn, mx } = posRanges[label];
      const isBest   = posBest[label] === roster.roster_id;
      const avgColor = avg != null ? (isBest ? '' : `color:${tierPillColor(avg, mn, mx)}`) : 'color:#4b5563';
      const avgClass = isBest ? 'ld-pos-avg best' : 'ld-pos-avg';
      const sdStr    = sd != null ? `±${sd}` : '—';
      const avgDisp  = avg != null ? avg : '—';  // already "x.x" string from calcAvg
      return `
        <span class="ld-pos-label">${label} (${count})</span>
        <span class="${avgClass}" style="${avgColor}">${avgDisp}</span>
        <span class="ld-pos-sd">${sdStr}</span>`;
    }).join('');

    const rankHtml = rank != null ? `<div class="ld-team-rank">#${rank} by Player Tier</div>` : '';

    let html = `<div class="ld-team-header">
      <div class="ld-team-name">${escHtml(teamName)}</div>
      <div class="ld-team-record">${wins}-${losses}${isMe ? ' · you' : ''}</div>
      ${rankHtml}
      ${tierPillHtml}
      ${posGridRows ? `<div class="ld-pos-grid">${posGridRows}</div>` : ''}
    </div>`;

    // Pre-build bench summary HTML
    const benchSummaryRows = benchPosDefs.map(pos => {
      const { avg, sd, count } = benchAvgs?.[pos] || {};
      if (!count) return '';
      const { mn, mx } = benchRanges[pos];
      const color = avg != null ? `color:${tierPillColor(parseFloat(avg), mn, mx)}` : 'color:#4b5563';
      const sdStr = sd != null ? `±${sd}` : '—';
      return `
        <span class="ld-pos-label">${pos} (${count})</span>
        <span class="ld-pos-avg" style="${color}">${avg ?? '—'}</span>
        <span class="ld-pos-sd">${sdStr}</span>`;
    }).join('');

    let inBench = false;
    slots.forEach((p, i) => {
      if (p.bench && !inBench) {
        if (benchSummaryRows || benchOverall?.count) {
          const bAvg = benchOverall?.avg;
          const bSd  = benchOverall?.sd;
          const bN   = benchOverall?.count ?? 0;
          const bColor = bAvg != null
            ? `background:${tierPillColor(parseFloat(bAvg), benchOverallRange.mn, benchOverallRange.mx)}`
            : 'background:#374151';
          const sdSpan = bSd != null ? ` <span style="font-weight:400;opacity:0.7">±${bSd}</span>` : '';
          const rankSpan = benchRank != null ? `<span style="font-size:9px;font-weight:800;color:#94a3b8;margin-left:4px">#${benchRank}</span>` : '';
          const overallPill = bAvg != null
            ? `<span style="display:flex;align-items:center;gap:3px"><span class="ld-tier-pill" style="${bColor};font-size:9px;margin-top:0">T ${bAvg}${sdSpan} (${bN})</span>${rankSpan}</span>`
            : '';
          html += `<div class="ld-bench-summary">
            <div class="ld-bench-summary-title" style="display:flex;align-items:center;justify-content:space-between">
              <span>Bench depth</span>${overallPill}
            </div>
            ${benchSummaryRows ? `<div class="ld-pos-grid">${benchSummaryRows}</div>` : ''}
          </div>`;
        }
        html += `<div class="ld-slot-divider bench">— bench —</div>`;
        inBench = true;
      } else if (!p.bench && i > 0 && slots[i-1]?.slot !== p.slot) {
        // slot group divider between starters
        const label = p.slot === 'SUPER_FLEX' ? 'SF' : p.slot;
        if (['FLEX','SUPER_FLEX'].includes(p.slot) && !slots.slice(0,i).some(s => ['FLEX','SUPER_FLEX'].includes(s.slot))) {
          html += `<div class="ld-slot-divider">— flex —</div>`;
        }
      }
      html += buildLeagueCard(p, p.bench);
    });

    col.innerHTML = html;
    grid.appendChild(col);
  });

  renderWaiverWire();
}

function toTitleCase(str) {
  return (str || '').replace(/\w\S*/g, w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

function buildRosterPlayers(roster) {
  return buildRosterPlayersFrom(roster, leagueCsvPlayers, leagueProjections);
}
// Same thing, but with the ranking set and projections passed in — lets the all-leagues
// summary compute standings from allLeaguesCache without touching the single-league globals.
function buildRosterPlayersFrom(roster, csvSource, projSource) {
  const leagueCsvPlayers  = csvSource  || [];
  const leagueProjections = projSource || {};
  const players = (roster.players || []).map(pid => {
    const norm  = sleeperById[pid];
    const sInfo = norm ? sleeperByName[norm] : null;
    // Display name: prefer stored fullName, then title-case the norm key, then raw pid
    const displayStr = sInfo?.fullName || (norm ? toTitleCase(norm) : pid);
    // CSV match — rank + tier
    let rank = null, tier = null;
    if (norm && leagueCsvPlayers.length) {
      const csvP = leagueCsvPlayers.find(p => {
        const pn = normName(p.name);
        return pn === norm || NAME_ALIASES[pn] === norm || pn === NAME_ALIASES[norm];
      });
      if (csvP) { rank = csvP.ov; tier = csvP.tier; }
    }
    // No ADP fallback in season views — ADP describes a draft, not a rest-of-season rank.
    const proj = leagueProjections[pid] ?? null;
    const pos  = sInfo?.pos || _sleeperRawPlayers?.[pid]?.position || '?';
    return { pid, name: displayStr, pos, rank, tier: tier ?? null, projPts: proj, team: sInfo?.team || '' };
  });
  return players;
}

function buildLeagueCard(p, isBench) {
  const bg       = posClass(p.pos);
  const tierBg   = p.tier ? tierHsl(p.tier) : 'rgba(0,0,0,0.3)';
  const tierNum  = p.tier ?? '·';
  const dn       = displayName(p.name);
  const sp       = dn.indexOf(' ');
  const fn       = sp >= 0 ? dn.slice(0, sp) : dn;
  const ln       = sp >= 0 ? dn.slice(sp + 1) : '';
  const rankHtml = p.rank
    ? `<span class="ld-rank"><i>#</i><span>${p.rank}</span></span>`
    : `<span class="ld-rank na"><span>—</span></span>`;
  const projHtml = p.projPts != null ? `<span>${p.projPts}</span>` : '';
  const slotLbl  = p.slot && p.slot !== 'BN' ? `<span style="font-size:8px;color:#2d3748;margin-left:auto">${p.slot === 'SUPER_FLEX' ? 'SF' : p.slot}</span>` : '';
  const sfClass = (p.slot === 'SUPER_FLEX') ? ' ld-card-sf' : '';
  return `
    <div class="ld-card ${bg}${isBench ? ' bench-card' : ''}${sfClass}">
      <div class="tier-strip" style="background:${tierBg}">${tierNum}</div>
      <div class="ld-card-body">
        <div class="ld-fname">${escHtml(fn)}</div>
        ${ln ? `<div class="ld-lname">${escHtml(ln)}</div>` : `<div class="ld-lname">${escHtml(fn)}</div>`}
        <div class="ld-pos-row">
          <span class="pos-badge">${p.pos}</span>
          ${p.team ? `<span style="font-size:8px;color:#374151">${p.team}</span>` : ''}
          ${slotLbl}
        </div>
        ${buildSosChips(p)}
        <div class="ld-card-stats">
          ${rankHtml}
          ${projHtml ? `<span class="ld-proj">proj <span>${projHtml}</span></span>` : ''}
        </div>
      </div>
    </div>`;
}

// ── Waiver wire ──
const WIRE_MAX = 40;   // rows listed per filter, in both Season and Weekly mode

function setWireFilter(pos) {
  wirePositionFilter = pos;
  document.querySelectorAll('.wire-pill').forEach(el => {
    el.classList.toggle('active', el.dataset.pos === pos);
  });
  renderWaiverWire();
}

// Weekly mode only: DEF and K have their own lists and only matter to leagues that start
// them. Show those pills just for such leagues; a hidden pill can never stay selected, so
// fall back to All (this also covers switching to Season, or opening a league without the slot).
function syncWirePills() {
  const slots  = new Set(leagueMeta?.roster_positions || []);
  const weekly = ldBoardMode === 'weekly' && weeklyHasRankings;
  const show   = { DEF: weekly && slots.has('DEF'), K: weekly && slots.has('K') };
  document.querySelectorAll('.wire-pill').forEach(el => {
    const p = el.dataset.pos;
    if (p === 'DEF' || p === 'K') el.style.display = show[p] ? '' : 'none';
    if (p === 'ALL') el.style.display = weekly ? 'none' : '';   // weekly: no blended list, Flex leads
  });
  if (weekly && wirePositionFilter === 'ALL') {
    wirePositionFilter = 'FLEX';
    document.querySelectorAll('.wire-pill').forEach(el => el.classList.toggle('active', el.dataset.pos === 'FLEX'));
  }
  if ((wirePositionFilter === 'DEF' || wirePositionFilter === 'K') && !show[wirePositionFilter]) {
    wirePositionFilter = weekly ? 'FLEX' : 'ALL';
    document.querySelectorAll('.wire-pill').forEach(el => el.classList.toggle('active', el.dataset.pos === wirePositionFilter));
  }
}

// Team abbreviations (weeklyDefMap keys) whose defense sits on a roster. Same alias handling
// as the Start/Sit waiver section — a Sleeper id can be LAR/LA, JAX/JAC or WSH/WAS.
function rosteredDefTeams(rosters) {
  const alias = {};
  Object.keys(weeklyDefMap).forEach(key => {
    alias[key] = key;
    Object.entries(ALT_TO_SLEEPER_ABBR).forEach(([alt, norm]) => { if (norm === key) alias[alt] = key; });
  });
  const taken = new Set();
  (rosters || []).forEach(r => (r.players || []).forEach(pid => {
    const direct = alias[pid] ?? alias[toSleeperAbbr(pid)] ?? null;
    if (direct) taken.add(direct);
    if (_sleeperRawPlayers?.[pid]?.position === 'DEF') {
      const team    = _sleeperRawPlayers[pid]?.team || pid;
      const viaTeam = alias[team] ?? alias[toSleeperAbbr(team)] ?? null;
      if (viaTeam) taken.add(viaTeam);
    }
  }));
  return taken;
}

// One sidebar card. headline / subHtml / metricHtml are already-escaped HTML.
function weeklyWireCard(r) {
  const el = document.createElement('div');
  el.className = 'wire-card';
  const base   = POS_CHIP_COLOR[r.pos] || '#374151';
  const border = (POS_STYLE[r.pos]?.border) || '#4b5563';
  el.style.cssText += `background:${base}40;border-left:3px solid ${border};padding-left:6px;`;
  el.title = r.tip || '';
  const tierChip = r.tier != null
    ? `<span style="font-size:8px;font-weight:700;color:#fff;background:${tierHsl(r.tier)};border-radius:3px;padding:1px 3px;line-height:1.2">T${r.tier}</span>`
    : '';
  el.innerHTML = `
    <div class="wire-top">
      <div class="wire-rank">${r.headline}${tierChip}</div>
      <div class="wire-info">
        <div class="wire-name">${escHtml(displayName(r.name))}</div>
        <div class="wire-pos-team">${r.subHtml}</div>
      </div>
      ${r.metricHtml ? `<div class="wire-proj">${r.metricHtml}</div>` : ''}
    </div>
    ${buildSosChips(r)}`;
  return el;
}

// Team defenses and kickers. Both weekly lists are keyed by team abbreviation (the kicker
// file only carries last names), so "already rostered" is a team check, not a name match.
function weeklyTeamWireRows(pos) {
  const rows = [];
  if (pos === 'DEF') {
    const taken = rosteredDefTeams(leagueRosters);
    Object.entries(weeklyDefMap).forEach(([abbr, e]) => {
      if (taken.has(abbr)) return;
      const spd      = e.spread;
      const spdColor = spd != null ? (spd < -3 ? '#22c55e' : spd > 3 ? '#ef4444' : '#eab308') : null;
      const metric   = spd != null
        ? `<span style="color:${spdColor}">${spd > 0 ? '+' : ''}${spd}</span>`
        : (e.projPts != null ? `<span>${Number(e.projPts).toFixed(1)}</span>` : '');
      rows.push({
        pos, name: e.name, team: abbr, tier: e.tier ?? null, rank: e.rank,
        headline: `#${e.rank}`,
        subHtml: `DEF · ${escHtml(abbr)}${e.opp ? ` · vs ${escHtml(e.opp)}` : ''}`,
        metricHtml: metric,
        tip: `DEF #${e.rank}${e.tier != null ? ` · Tier ${e.tier}` : ''}${e.opp ? ` · vs ${e.opp}` : ''}${spd != null ? ` · spread ${spd > 0 ? '+' : ''}${spd}` : ''}`,
      });
    });
  } else {
    const taken = rosteredKickerTeams(leagueRosters);
    Object.entries(weeklyKMap).forEach(([abbr, e]) => {
      if (taken.has(abbr)) return;
      const proj = e.projection ?? e.projPts ?? null;
      rows.push({
        pos, name: kickerDisplayName(e), team: abbr, tier: null, rank: e.rank,
        headline: `#${e.rank}`,
        subHtml: `K · ${escHtml(abbr)}${e.opp ? ` · vs ${escHtml(e.opp)}` : ''}`,
        metricHtml: proj != null ? `<span>${Number(proj).toFixed(1)}</span>` : '',
        tip: `K #${e.rank}${e.opp ? ` · vs ${e.opp}` : ''}${proj != null ? ` · proj ${Number(proj).toFixed(1)}` : ''}`,
      });
    });
  }
  return rows.sort((a, b) => a.rank - b.rank);
}

// Weekly mode: the same sidebar, ranked by THIS WEEK's rankings. Each pill reads the list
// that fits it, so depth is one click away instead of sitting below the flex cut-off:
//   QB / RB / WR / TE  that position's own weekly list (on the TE pill, TE1 is the best free TE)
//   Flex               the merged RB/WR/TE list by flex rank (deep players carry a "~" estimate)
//   All                QB plus every flex position, by flex rank (QBs slotted at ~3x QB rank)
//   DEF / K            team defenses and kickers (only offered to leagues that start them)
function renderWeeklyWire(listEl, isRostered) {
  const f = wirePositionFilter;
  let top;

  if (f === 'DEF' || f === 'K') {
    top = weeklyTeamWireRows(f).slice(0, WIRE_MAX);
  } else {
    const positions = f === 'ALL' ? ['QB','RB','WR','TE'] : f === 'FLEX' ? ['RB','WR','TE'] : [f];
    const maps = { QB: weeklyQbMap, RB: weeklyRbMap, WR: weeklyWrMap, TE: weeklyTeMap };
    const flexView = f === 'FLEX' || f === 'ALL';   // these lead with the cross-position flex rank
    const rows = [];

    positions.forEach(pos => {
      Object.entries(maps[pos] || {}).forEach(([key, e]) => {
        const sInfo = sleeperByName[key] || (NAME_ALIASES[key] ? sleeperByName[NAME_ALIASES[key]] : null);
        if (isRostered(e.name, sInfo)) return;                     // already on a team in this league
        const fe  = pos === 'QB' ? null : lookupWeekly(e.name, key, weeklyFlexMap);
        const pid = sInfo?.id;
        rows.push({
          pos, name: e.name, team: e.team || sInfo?.team || '', opp: e.opp || '',
          tier: e.tier ?? null, matchup: e.matchup ?? null,
          posRank: e.rank, flexRank: fe?.rank ?? null, flexEst: !!fe?.synthetic,
          projPts: e.projPts ?? (pid ? (leagueProjections[pid] ?? null) : null),
        });
      });
    });

    // Flex order: real flex ranks first, estimated ones continue after them, and anyone with
    // no flex rank at all sorts last — still listed, never dropped.
    const flexKey = r => r.flexRank ?? (100000 + r.posRank);
    const lead    = r => r.pos === 'QB' ? r.posRank : flexKey(r);
    // All: RB/WR/TE order strictly by FLEX rank (position tiers are per-position, which used to
    // float TE1/TE2 above better RBs/WRs). QBs have no flex rank, so slot them at ~3x their QB rank
    // (QB1 ~ #3, QB10 ~ #30) on the same scale.
    const allKey = r => r.pos === 'QB' ? r.posRank * 3 : flexKey(r);
    rows.sort(f === 'ALL'
      ? (a, b) => (allKey(a) - allKey(b)) || (a.posRank - b.posRank)
      : f === 'FLEX'
        ? (a, b) => flexKey(a) - flexKey(b)
        : (a, b) => a.posRank - b.posRank);

    top = rows.slice(0, WIRE_MAX).map(r => {
      // Headline number: the position's own rank on a position pill, the flex rank on Flex / All
      // ("POS#n" when he sits past the end of the flex list and has none).
      const headline = (!flexView || r.pos === 'QB') ? `#${r.posRank}`
                     : r.flexRank != null ? `${r.flexEst ? '~' : ''}#${r.flexRank}`
                     : `${r.pos}#${r.posRank}`;
      const posLbl = (flexView && r.pos !== 'QB' && r.flexRank != null) ? `${r.pos}${r.posRank}` : r.pos;
      const matchTag = r.matchup != null
        ? ` · <span style="color:${matchupColor(r.matchup)}">${matchupLabel(r.matchup)}</span>` : '';
      const proj = r.projPts != null ? (typeof r.projPts === 'number' ? r.projPts.toFixed(1) : r.projPts) : null;
      return {
        ...r, headline,
        subHtml: `${posLbl}${r.team ? ` · ${escHtml(r.team)}` : ''}${r.opp ? ` · vs ${escHtml(r.opp)}` : ''}${matchTag}`,
        metricHtml: proj != null ? `<span>${proj}</span>` : '',
        tip: [
          `${r.pos} #${r.posRank}${r.tier != null ? ` · Tier ${r.tier}` : ''}`,
          r.pos !== 'QB' && r.flexRank != null
            ? `Flex ${r.flexEst ? '~' : ''}#${r.flexRank}${r.flexEst ? ' (estimated — beyond the FLEX list)' : ''}` : null,
          r.opp ? `vs ${r.opp}${r.matchup != null ? ` · matchup ${r.matchup}/32 (${matchupLabel(r.matchup)})` : ''}` : null,
        ].filter(Boolean).join(' · '),
      };
    });
  }

  top.forEach(r => listEl.appendChild(weeklyWireCard(r)));

  const none = f === 'K' && !Object.keys(weeklyKMap).length ? 'Re-upload weekly ranks for K' : 'No players found';
  if (!top.length) listEl.innerHTML = `<div style="font-size:11px;color:#2d3748;padding:8px">${none}</div>`;
}

function renderWaiverWire() {
  const listEl = document.getElementById('wire-list');
  listEl.innerHTML = '';

  // All rostered player IDs across all teams
  const rostered = new Set();
  leagueRosters.forEach(r => (r.players || []).forEach(pid => rostered.add(pid)));

  // Also build a set of normNames for rostered players (handles same-name pid collisions,
  // e.g. two players named "Josh Allen" where sleeperByName only stores one pid)
  const rosteredNorms = new Set();
  leagueRosters.forEach(r => (r.players || []).forEach(pid => {
    const norm = sleeperById[pid];
    if (norm) {
      rosteredNorms.add(norm);
      // Also register any alias so Kenneth ↔ Kenny etc. are covered
      const al = NAME_ALIASES[norm];
      if (al) rosteredNorms.add(al);
    }
  }));

  function isRostered(csvPlayerName, sInfo) {
    const pid = sInfo?.id;
    if (pid && rostered.has(pid)) return true;
    const norm = normName(csvPlayerName);
    if (rosteredNorms.has(norm)) return true;
    const al = NAME_ALIASES[norm];
    if (al && rosteredNorms.has(al)) return true;
    return false;
  }

  // Weekly mode with a ranking file loaded: rank the pool by THIS WEEK's rankings instead
  // of the season CSV. (No weekly file → fall through to the season list below.)
  syncWirePills();
  syncWireSubtitle();
  if (ldBoardMode === 'weekly' && weeklyHasRankings) {
    renderWeeklyWire(listEl, isRostered);
    return;
  }

  // Build unrostered player list from sleeperById (all known players)
  const wire = [];

  if (leagueCsvPlayers.length) {
    // Use CSV-ranked players as the source of truth
    leagueCsvPlayers.forEach(p => {
      // Find Sleeper pid for this player
      const norm = normName(p.name);
      const sInfo = sleeperByName[norm] || (NAME_ALIASES[norm] ? sleeperByName[NAME_ALIASES[norm]] : null);
      const pid = sInfo?.id;
      if (isRostered(p.name, sInfo)) return; // on a team
      const pos = p.pos || '?';
      const _flexPos = new Set(['RB','WR','TE']);
      if (wirePositionFilter !== 'ALL' && !(wirePositionFilter === 'FLEX' ? _flexPos.has(pos) : pos === wirePositionFilter)) return;
      wire.push({ name: p.name, pos, rank: p.ov, tier: p.tier, projPts: pid ? (leagueProjections[pid] ?? null) : null, pid, team: p.team || sInfo?.team || '' });
    });
  } else {
    // No CSV — show by projections only
    Object.entries(leagueProjections).forEach(([pid, pts]) => {
      if (rostered.has(pid)) return;
      const norm = sleeperById[pid];
      const sInfo = norm ? sleeperByName[norm] : null;
      const pos = sInfo?.pos || '?';
      const _flexPos = new Set(['RB','WR','TE']);
      if (wirePositionFilter !== 'ALL' && !(wirePositionFilter === 'FLEX' ? _flexPos.has(pos) : pos === wirePositionFilter)) return;
      wire.push({ name: norm || pid, pos, rank: null, projPts: pts, pid, team: sInfo?.team || '' });
    });
    wire.sort((a, b) => (b.projPts ?? -1) - (a.projPts ?? -1));
  }

  const top = wire.slice(0, WIRE_MAX);
  const maxRank = leagueCsvPlayers.length ? Math.max(...leagueCsvPlayers.slice(0, 24).map(p => p.ov)) : 999;

  top.forEach(p => {
    const isValue = p.rank != null && p.rank <= maxRank;
    const dn = displayName(p.name);
    const el = document.createElement('div');
    el.className = 'wire-card';
    // Use POS_CHIP_COLOR at 25% opacity to match the left roster card weight
    const _wireBase = POS_CHIP_COLOR[p.pos] || '#374151';
    const _wireBorder = (POS_STYLE[p.pos]?.border) || '#4b5563';
    el.style.cssText += `background:${_wireBase}40;border-left:3px solid ${_wireBorder};padding-left:6px;`;
    const tierChip = p.tier != null
      ? `<span style="font-size:8px;font-weight:700;color:#fff;background:${tierHsl(p.tier)};border-radius:3px;padding:1px 3px;line-height:1.2">T${p.tier}</span>`
      : '';
    el.innerHTML = `
      <div class="wire-top">
        <div class="wire-rank${isValue ? ' value' : ''}">${p.rank ? `#${p.rank}` : '—'}${tierChip}</div>
        <div class="wire-info">
          <div class="wire-name">${escHtml(dn)}</div>
          <div class="wire-pos-team">${p.pos}${p.team ? ` · ${p.team}` : ''}</div>
        </div>
        ${p.projPts != null ? `<div class="wire-proj"><span>${p.projPts}</span></div>` : ''}
      </div>
      ${buildSosChips(p)}`;
    listEl.appendChild(el);
  });

  if (!top.length) listEl.innerHTML = '<div style="font-size:11px;color:#2d3748;padding:8px">No players found</div>';
}

// ════════════════════════════════════════════════════════
// ── LEAGUE SUMMARY + IMPLIED ODDS ──

const ODDS_TEAM_MAP = {
  'Arizona Cardinals':'ARI','Atlanta Falcons':'ATL','Baltimore Ravens':'BAL',
  'Buffalo Bills':'BUF','Carolina Panthers':'CAR','Chicago Bears':'CHI',
  'Cincinnati Bengals':'CIN','Cleveland Browns':'CLE','Dallas Cowboys':'DAL',
  'Denver Broncos':'DEN','Detroit Lions':'DET','Green Bay Packers':'GB',
  'Houston Texans':'HOU','Indianapolis Colts':'IND','Jacksonville Jaguars':'JAX',
  'Kansas City Chiefs':'KC','Las Vegas Raiders':'LV','Los Angeles Chargers':'LAC',
  'Los Angeles Rams':'LA','Miami Dolphins':'MIA','Minnesota Vikings':'MIN',
  'New England Patriots':'NE','New Orleans Saints':'NO','New York Giants':'NYG',
  'New York Jets':'NYJ','Philadelphia Eagles':'PHI','Pittsburgh Steelers':'PIT',
  'San Francisco 49ers':'SF','Seattle Seahawks':'SEA','Tampa Bay Buccaneers':'TB',
  'Tennessee Titans':'TEN','Washington Commanders':'WAS',
};

let impliedTotals   = {};   // team abbr → implied pts
let oddsLastFetched = null; // ms timestamp

// Load cached odds on startup (survives page reload, avoids burning API quota)
(function loadCachedOdds() {
  try {
    const raw = localStorage.getItem('dr_implied_totals');
    if (!raw) return;
    const { ts, data } = JSON.parse(raw);
    if (Date.now() - ts < 24 * 3600 * 1000) { impliedTotals = data; oddsLastFetched = ts; }
  } catch(_) {}
})();

function oddsStatusText() {
  if (!oddsLastFetched) return '';
  const hrs = Math.round((Date.now() - oddsLastFetched) / 3600000);
  return hrs < 1 ? 'Updated just now' : `Updated ${hrs}h ago`;
}

async function fetchAndCacheOdds() {
  const keyInput = document.getElementById('ls-odds-key');
  const statusEl = document.getElementById('ls-odds-status');
  const key = (keyInput?.value?.trim()) || localStorage.getItem('dr_odds_api_key') || '';
  if (!key) {
    if (statusEl) { statusEl.textContent = 'Enter an API key first'; statusEl.className = 'ls-odds-status'; }
    return;
  }
  localStorage.setItem('dr_odds_api_key', key);
  if (statusEl) { statusEl.textContent = 'Fetching…'; statusEl.className = 'ls-odds-status'; }
  try {
    const url = `https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds/?apiKey=${encodeURIComponent(key)}&regions=us&markets=spreads,totals&oddsFormat=american`;
    const res  = await fetch(url);
    if (!res.ok) throw new Error(`API ${res.status}`);
    const games = await res.json();
    const totals = {};
    (games || []).forEach(game => {
      const homeAbbr = ODDS_TEAM_MAP[game.home_team];
      const awayAbbr = ODDS_TEAM_MAP[game.away_team];
      if (!homeAbbr || !awayAbbr) return;
      for (const bk of (game.bookmakers || [])) {
        const spreadMkt = bk.markets?.find(m => m.key === 'spreads');
        const totalMkt  = bk.markets?.find(m => m.key === 'totals');
        if (!spreadMkt || !totalMkt) continue;
        const total      = totalMkt.outcomes?.[0]?.point;
        const homeOut    = spreadMkt.outcomes?.find(o => o.name === game.home_team);
        const homeSpread = homeOut?.point; // negative = home team favored
        if (total == null || homeSpread == null) continue;
        totals[homeAbbr] = Math.round(((total - homeSpread) / 2) * 10) / 10;
        totals[awayAbbr] = Math.round(((total + homeSpread) / 2) * 10) / 10;
        break;
      }
    });
    impliedTotals   = totals;
    oddsLastFetched = Date.now();
    localStorage.setItem('dr_implied_totals', JSON.stringify({ ts: oddsLastFetched, data: totals }));
    const gameCount = Math.round(Object.keys(totals).length / 2);
    if (statusEl) { statusEl.textContent = `✓ ${gameCount} games loaded`; statusEl.className = 'ls-odds-status fresh'; }
    renderLeagueSummary();
  } catch(e) {
    if (statusEl) { statusEl.textContent = 'Error: ' + e.message; statusEl.className = 'ls-odds-status'; }
  }
}

// ESPN abbreviation → Sleeper abbreviation (only exceptions listed; rest match)
const ESPN_TO_SLEEPER  = { 'LAR':'LA', 'WSH':'WAS' };
// Abbreviations used by CSV/ESPN sources that differ from Sleeper's canonical team IDs
const ALT_TO_SLEEPER_ABBR = { 'JAX':'JAC', 'LAR':'LA', 'WSH':'WAS', 'OAK':'LV', 'SD':'LAC', 'STL':'LAR', 'GBP':'GB', 'KCC':'KC' };
function toSleeperAbbr(abbr) { return ALT_TO_SLEEPER_ABBR[abbr] || abbr; }
// Reverse map: Sleeper abbr → ESPN abbr (for fallback lookup in getImplied)
const SLEEPER_TO_ESPN  = { 'LA':'LAR', 'WAS':'WSH' };

function getImplied(teamAbbr) {
  if (!teamAbbr) return null;
  // Try Sleeper abbr first, then ESPN abbr as fallback (handles mis-stored cache)
  return impliedTotals[teamAbbr] ?? impliedTotals[SLEEPER_TO_ESPN[teamAbbr]] ?? null;
}

async function fetchEspnOdds(force = false) {
  const statusEl = document.getElementById('ls-odds-status');
  // Use cache if fresh and not forced
  if (!force && oddsLastFetched && Date.now() - oddsLastFetched < 6 * 3600 * 1000) {
    if (statusEl) { statusEl.textContent = oddsStatusText(); statusEl.className = 'ls-odds-status fresh'; }
    return;
  }
  if (statusEl) { statusEl.textContent = 'Loading odds…'; statusEl.className = 'ls-odds-status'; }
  try {
    const res  = await fetch('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard');
    const json = await res.json();
    const totals = {};
    (json.events || []).forEach(ev => {
      const comp = ev.competitions?.[0];
      if (!comp) return;
      const odds = comp.odds?.[0];
      if (!odds?.overUnder) return;
      const total    = odds.overUnder;
      const homeComp = comp.competitors?.find(c => c.homeAway === 'home');
      const awayComp = comp.competitors?.find(c => c.homeAway === 'away');
      if (!homeComp || !awayComp) return;
      const toSlp    = abbr => ESPN_TO_SLEEPER[abbr] || abbr;
      const homeAbbr = toSlp(homeComp.team.abbreviation);
      const awayAbbr = toSlp(awayComp.team.abbreviation);
      // Use homeTeamOdds.favorite bool to determine spread sign reliably
      // (ESPN stores homeTeamOdds.spread as a positive magnitude regardless of direction)
      const homeIsFav  = odds.homeTeamOdds?.favorite === true;
      const spreadMag  = Math.abs(odds.homeTeamOdds?.spread ?? odds.spread ?? 0);
      const homeSpread = homeIsFav ? -spreadMag : spreadMag; // negative = home is favored
      totals[homeAbbr] = Math.round(((total - homeSpread) / 2) * 10) / 10;
      totals[awayAbbr] = Math.round(((total + homeSpread) / 2) * 10) / 10;
    });
    impliedTotals   = totals;
    oddsLastFetched = Date.now();
    localStorage.setItem('dr_implied_totals', JSON.stringify({ ts: oddsLastFetched, data: totals }));
    console.log('[DraftRoom] ESPN implied totals:', JSON.stringify(totals));
    const gameCount = Math.round(Object.keys(totals).length / 2);
    if (statusEl) {
      statusEl.textContent = gameCount > 0 ? `✓ ${gameCount} games` : 'No odds yet (preseason)';
      statusEl.className   = 'ls-odds-status' + (gameCount > 0 ? ' fresh' : '');
    }
    // Re-render cards with freshly populated ENV data
    renderLeagueSummary();
  } catch(e) {
    console.error('[DraftRoom] fetchEspnOdds error:', e);
    if (statusEl) { statusEl.textContent = 'Odds unavailable'; statusEl.className = 'ls-odds-status'; }
  }
}

// ENV color thresholds anchored to real NFL implied-total distribution
// ≥26 = shootout territory (top ~10%), 23–26 solid, 20–23 average, <20 tough spot
function envColor(v) {
  if (!v) return '#374151';
  if (v >= 26) return '#22c55e';
  if (v >= 23) return '#eab308';
  if (v >= 20) return '#f97316';
  return '#ef4444';
}

function buildEnvBar(implied) {
  if (!implied) return `<div class="env-bar-wrap" title="Vegas projected team total"><div class="env-bar-bg"><div class="env-bar-fill" style="width:0"></div></div><span class="env-implied" style="color:#374151">—</span></div>`;
  // Scale bar: 16 pts = small red sliver (8%), 29+ pts = full. Min 8% so bar is never invisible.
  const pct   = Math.max(8, Math.min(100, Math.round(((implied - 16) / 13) * 100)));
  const color = envColor(implied);
  return `<div class="env-bar-wrap" title="Vegas projected team total: ${implied} pts"><div class="env-bar-bg"><div class="env-bar-fill" style="width:${pct}%;background:${color}"></div></div><span class="env-implied" style="color:${color}">${implied}<span style="font-size:8px;opacity:0.7"> pts</span></span></div>`;
}

// ── Upload rankings CSV and save to ALL leagues at once ──
function onSummaryRankingsUpload(evt) {
  const file = evt.target.files?.[0];
  evt.target.value = '';
  if (!file) return;
  const statusEl = document.getElementById('ls-upload-status');
  if (statusEl) { statusEl.textContent = 'Parsing…'; statusEl.className = 'ls-upload-status'; }
  const reader = new FileReader();
  reader.onload = async e => {
    const csvText = e.target.result;
    parseCSVText(csvText, async players => {
      if (!players.length) { if (statusEl) { statusEl.textContent = 'No players found'; } return; }
      if (!currentUser || !leagueList.length) { if (statusEl) { statusEl.textContent = 'Sign in + load leagues first'; } return; }
      if (statusEl) { statusEl.textContent = `Saving to ${leagueList.length} league${leagueList.length !== 1 ? 's' : ''}…`; statusEl.className = 'ls-upload-status'; }
      try {
        await Promise.all(leagueList.map(lg =>
          sb.from('league_rankings').upsert({
            user_id:    currentUser.id,
            league_id:  lg.league_id,
            csv_data:   csvText,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'user_id,league_id' })
        ));
        if (statusEl) { statusEl.textContent = `✓ ${players.length} players → ${leagueList.length} leagues`; statusEl.className = 'ls-upload-status ok'; }
        // Clear cache so cards re-render with new rankings
        allLeaguesCache = {};
        renderLeagueSummary();
      } catch(err) {
        if (statusEl) { statusEl.textContent = 'Save failed: ' + err.message; statusEl.className = 'ls-upload-status'; }
      }
    }, true);
  };
  reader.readAsText(file);
}

// ── Resolve my Sleeper user_id (cached across leagues) ──
async function ensureMySleeperUserId() {
  if (mySleeperUserId) return mySleeperUserId;
  if (!leagueSleeperUsername) return null;
  try {
    const res = await fetch(`https://api.sleeper.app/v1/user/${leagueSleeperUsername}`);
    const d   = await res.json();
    mySleeperUserId = d?.user_id || null;
  } catch(_) {}
  return mySleeperUserId;
}

// ── Open the all-leagues summary screen ──
function openLeagueDetail(lid) {
  const lg = leagueList.find(l => l.league_id === lid);
  if (lg) loadLeagueDetail(lg);
  else showToast('League not found — try reloading');
}

function openLeagueSummary() {
  if (!leagueList.length) { showToast('Connect your Sleeper account first'); return; }
  // Always clear league cache so fresh projections + fixed code path runs every time
  allLeaguesCache = {};
  const statusEl = document.getElementById('ls-odds-status');
  const sixHours = 6 * 3600 * 1000;
  if (oddsLastFetched && Date.now() - oddsLastFetched < sixHours) {
    // Use cached odds — still fresh
    if (statusEl) { statusEl.textContent = oddsStatusText(); statusEl.className = 'ls-odds-status fresh'; }
  } else {
    // Auto-fetch from ESPN (free, no key)
    fetchEspnOdds(false);
  }
  const weekEl = document.getElementById('ls-week-label');
  if (weekEl) weekEl.textContent = `${leagueList.length} league${leagueList.length !== 1 ? 's' : ''}`;
  showScreen('league-summary');
  renderLeagueSummary();
}

// ═══════════════════════════════════════════════════════════════════
// ── League summary bar ──

function detectSeasonIssues(lg, data) {
  const issues = [];
  if (!data?.loaded) return null; // still loading
  // The Start/Sit loader builds cache entries WITHOUT csvPlayers (it never fetches
  // per-league season rankings), and this runs against whatever is in the cache. An
  // unguarded csvPlayers.length threw a TypeError here, which killed the whole
  // rebuildSummaryBar('ls') pass — and because toggleSummaryLeague rebuilds the season
  // table BEFORE the weekly one, the weekly table never re-rendered and the hide
  // button looked dead.
  const { rosters, myRosterId } = data;
  const csvPlayers = data.csvPlayers || [];
  if (!myRosterId || !Array.isArray(rosters)) return [];
  const myRoster = rosters.find(r => r.roster_id === myRosterId);
  if (!myRoster) return [];

  // Build rostered sets
  const rosteredPids  = new Set();
  const rosteredNorms = new Set();
  rosters.forEach(r => (r.players || []).forEach(pid => {
    rosteredPids.add(pid);
    const norm = sleeperById[pid];
    if (norm) { rosteredNorms.add(norm); const al = NAME_ALIASES[norm]; if (al) rosteredNorms.add(al); }
  }));
  const isRosteredCsv = p => {
    const norm = normName(p.name);
    const sInfo = sleeperByName[norm] || (NAME_ALIASES[norm] ? sleeperByName[NAME_ALIASES[norm]] : null);
    if (sInfo?.id && rosteredPids.has(sInfo.id)) return true;
    if (rosteredNorms.has(norm)) return true;
    const al = NAME_ALIASES[norm]; return !!(al && rosteredNorms.has(al));
  };

  if (csvPlayers.length) {
    // Unranked players on my roster while ranked ones sit on waivers — bucketed, because
    // QB and flex are not interchangeable: an available ranked QB says nothing about
    // whether to replace an unranked WR. Same split the per-league card already uses.
    const bucketOf = pos => pos === 'QB' ? 'QB' : ['RB','WR','TE'].includes(pos) ? 'flex' : null;
    const unranked = { QB: 0, flex: 0 };
    (myRoster.players || []).forEach(pid => {
      const norm  = sleeperById[pid];
      const sInfo = norm ? sleeperByName[norm] : null;
      const pos   = sInfo?.pos || _sleeperRawPlayers?.[pid]?.position || '?';
      const bucket = bucketOf(pos);
      if (!bucket) return;
      let rank = null;
      if (norm) { const c = csvPlayers.find(p => { const pn = normName(p.name); return pn === norm || NAME_ALIASES[pn] === norm || pn === NAME_ALIASES[norm]; }); if (c) rank = c.ov; }
      // Only CSV rank counts — ADP rank is not the user's ranking, so skip it
      if (rank == null) unranked[bucket]++;
    });
    // Ranked options on waivers, counted in the same buckets
    const availRanked = { QB: 0, flex: 0 };
    csvPlayers.forEach(p => {
      const bucket = bucketOf(p.pos);
      if (!bucket || isRosteredCsv(p)) return;
      availRanked[bucket]++;
    });
    // A bucket only fires when BOTH sides of the comparison are in that bucket.
    const unrankedParts = ['QB','flex']
      .filter(b => unranked[b] > 0 && availRanked[b] > 0)
      .map(b => `${unranked[b]} ${b}`);
    if (unrankedParts.length) issues.push(`unranked w/ ranked options: ${unrankedParts.join(', ')}`);

    // Better K on waivers
    const myKPid = (myRoster.players || []).find(pid => (sleeperByName[sleeperById[pid]]?.pos || _sleeperRawPlayers?.[pid]?.position) === 'K');
    const myKRank = myKPid ? (() => { const norm = sleeperById[myKPid]; const c = norm && csvPlayers.find(p => normName(p.name) === norm); return c?.ov ?? null; })() : null;
    const hasKSlot = (lg.roster_positions || []).includes('K');
    const bestWaiverK = hasKSlot ? csvPlayers.find(p => p.pos === 'K' && !isRosteredCsv(p)) : null;
    if (hasKSlot && bestWaiverK && (myKRank == null || bestWaiverK.ov < myKRank)) issues.push('better K on waivers');

    // Better DEF on waivers
    const myDefPid = (myRoster.players || []).find(pid => (_sleeperRawPlayers?.[pid]?.position) === 'DEF');
    const myDefRank = myDefPid ? (() => { const norm = sleeperById[myDefPid]; const c = norm && csvPlayers.find(p => normName(p.name) === norm); return c?.ov ?? null; })() : null;
    const hasDefSlot = (lg.roster_positions || []).includes('DEF');
    const bestWaiverDef = hasDefSlot ? csvPlayers.find(p => p.pos === 'DEF' && !isRosteredCsv(p)) : null;
    if (hasDefSlot && bestWaiverDef && (myDefRank == null || bestWaiverDef.ov < myDefRank)) issues.push('better DEF on waivers');
  }

  return issues;
}

function detectWeeklyIssues(lg, data) {
  const issues = [];
  if (!data?.loaded) return null;
  if (!weeklyHasRankings) return [];
  const { rosters, myRosterId } = data;
  if (!myRosterId) return [];
  const myRoster = rosters.find(r => r.roster_id === myRosterId);
  if (!myRoster) return [];

  // Build player objects (reuse same pos/rank resolution as buildWeeklyMyTeamSection)
  const rosterPositions = lg.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN'];
  const players = (myRoster.players || []).map(pid => {
    const norm  = sleeperById[pid];
    const sInfo = norm ? sleeperByName[norm] : null;
    const name  = sleeperFullName(pid, norm);
    const pos   = sInfo?.pos || _sleeperRawPlayers?.[pid]?.position || '?';
    let flexRank = null, qbRank = null, defRank = null, kRank = null, posRank = null;
    if (pos === 'QB')      { const e = lookupWeekly(name, norm, weeklyQbMap);   if (e) qbRank   = e.rank; }
    else if (pos === 'DEF'){ const rawAbbr = sInfo?.team || _sleeperRawPlayers?.[pid]?.team || pid; const e = weeklyDefMap[toSleeperAbbr(rawAbbr)] ?? null; if (e) defRank = e.rank; }
    else if (pos === 'K')  { const e = lookupWeeklyK(pid);                       if (e) kRank    = e.rank; }
    else {
      const fe = lookupWeekly(name, norm, weeklyFlexMap); if (fe) flexRank = fe.rank;
      const pm = pos === 'RB' ? weeklyRbMap : pos === 'WR' ? weeklyWrMap : pos === 'TE' ? weeklyTeMap : null;
      if (pm) { const pe = lookupWeekly(name, norm, pm); if (pe) posRank = pe.rank; }
    }
    return { pid, name, pos, flexRank, posRank, qbRank, defRank, kRank, projPts: data.projections?.[pid] ?? null, team: sInfo?.team || '' };
  });

  const slotted  = assignWeeklySlots(players, rosterPositions, {});
  const upgrades = getUpgradePids(slotted);
  const benchUpgrades = slotted.filter(p => p.bench && upgrades.has(p.pid));
  if (benchUpgrades.length) issues.push(`${benchUpgrades.length} bench player${benchUpgrades.length > 1 ? 's' : ''} ranked above a starter`);

  // Roster K/DEF vs waiver
  const rosteredNorms = new Set();
  const rosteredPidsW = new Set();
  rosters.forEach(r => (r.players || []).forEach(pid => {
    rosteredPidsW.add(pid);
    const n = sleeperById[pid];
    if (n) { rosteredNorms.add(n); const al = NAME_ALIASES[n]; if (al) rosteredNorms.add(al); }
  }));
  const isOnRoster = name => {
    const n = normName(name);
    if (rosteredNorms.has(n) || !!(NAME_ALIASES[n] && rosteredNorms.has(NAME_ALIASES[n]))) return true;
    // Fallback: look up by Sleeper ID in case name normalisation differs between CSV and Sleeper DB
    const sInfo = sleeperByName[n] || (NAME_ALIASES[n] ? sleeperByName[NAME_ALIASES[n]] : null);
    return !!(sInfo?.id && rosteredPidsW.has(sInfo.id));
  };

  const hasKSlotW = (lg.roster_positions || []).includes('K');
  const myK = hasKSlotW ? players.find(p => p.pos === 'K') : null;
  const myKTeam = myK?.pid ? toSleeperAbbr(_sleeperRawPlayers?.[myK.pid]?.team || myK.team || '') : null;
  const myKLocked = myKTeam ? teamGameStarted(myKTeam) : false;
  const rosteredKTeams = rosteredKickerTeams(rosters);
  const topWaiverK = hasKSlotW
    ? Object.entries(weeklyKMap).filter(([abbr]) => !rosteredKTeams.has(abbr))
        .sort((a,b) => a[1].rank - b[1].rank)[0]?.[1] ?? null
    : null;
  if (hasKSlotW && !myKLocked && topWaiverK && (myK?.kRank == null || topWaiverK.rank < myK.kRank)) issues.push('better K on waivers');

  const hasDefSlotW = (lg.roster_positions || []).includes('DEF');
  // DEF check: key weeklyDefMap by team abbreviation, so match by abbr not name
  const rosteredDefAbbrs = new Set();
  rosters.forEach(r => (r.players || []).forEach(pid => {
    const pos2 = (sleeperById[pid] ? sleeperByName[sleeperById[pid]]?.pos : null) || _sleeperRawPlayers?.[pid]?.position;
    if (pos2 === 'DEF') {
      const abbr = toSleeperAbbr(sleeperByName[sleeperById[pid]]?.team || _sleeperRawPlayers?.[pid]?.team || pid);
      if (abbr) rosteredDefAbbrs.add(abbr);
    }
  }));
  const myDefPidW = hasDefSlotW ? (myRoster.players || []).find(pid => {
    const pos2 = (sleeperById[pid] ? sleeperByName[sleeperById[pid]]?.pos : null) || _sleeperRawPlayers?.[pid]?.position;
    return pos2 === 'DEF';
  }) : null;
  const myDefAbbrW = myDefPidW ? toSleeperAbbr(sleeperByName[sleeperById[myDefPidW]]?.team || _sleeperRawPlayers?.[myDefPidW]?.team || myDefPidW) : null;
  const myDefEntryW = myDefAbbrW ? weeklyDefMap[myDefAbbrW] : null;
  const topWaiverDef = hasDefSlotW
    ? Object.entries(weeklyDefMap).filter(([abbr]) => !rosteredDefAbbrs.has(abbr)).sort((a,b) => a[1].rank - b[1].rank)[0]?.[1]
    : null;
  const myDefLocked = myDefAbbrW ? teamGameStarted(myDefAbbrW) : false;
  if (hasDefSlotW && !myDefLocked && topWaiverDef && (myDefEntryW == null || topWaiverDef.rank < myDefEntryW.rank)) issues.push('better DEF on waivers');

  // Better QB on waivers vs my starting QB
  const myStartingQb = slotted.find(p => !p.bench && p.pos === 'QB');
  const myQbRank = myStartingQb?.qbRank ?? null;
  const myQbTeam = myStartingQb?.pid ? toSleeperAbbr(_sleeperRawPlayers?.[myStartingQb.pid]?.team || myStartingQb.team || '') : null;
  const myQbLocked = myQbTeam ? teamGameStarted(myQbTeam) : false;
  const topWaiverQb = Object.values(weeklyQbMap)
    .filter(e => !isOnRoster(e.name)).sort((a,b) => a.rank - b.rank)[0];
  if (!myQbLocked && topWaiverQb && (myQbRank == null || topWaiverQb.rank < myQbRank)) issues.push('better QB on waivers');

  // Better FLEX on waivers vs my worst-ranked non-QB starter
  const myNonQbStarters = slotted.filter(p => !p.bench && p.pos !== 'QB' && p.pos !== 'K' && p.pos !== 'DEF');
  const myWorstFlexRank = myNonQbStarters.length
    ? Math.max(...myNonQbStarters.map(p => p.flexRank ?? 999)) : 999;
  const topWaiverFlex = Object.values(weeklyFlexMap)
    .filter(e => !isOnRoster(e.name)).sort((a,b) => a.rank - b.rank)[0];
  if (topWaiverFlex && topWaiverFlex.rank < myWorstFlexRank) issues.push('better FLEX on waivers');

  return issues;
}

function scrollToLeagueCard(lid) {
  const card = document.getElementById('ls-leagues-list')?.querySelector(`[data-lid="${lid}"]`);
  if (!card) return;
  if (collapsedLeagues.has(lid)) toggleLeagueCollapse(lid);
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function scrollToWeeklyCard(lid) {
  const card = document.getElementById('ws-leagues-list')?.querySelector(`[data-lid="${lid}"]`);
  if (!card) return;
  if (collapsedLeagues.has(lid)) toggleLeagueCollapse(lid);
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// ── Summary table sorting ──────────────────────────────────────
// Each column's FIRST click sorts the way you most often want it: leagues A→Z,
// standing best-first, win probability worst-first (the whole point is finding the
// matchups you need to fix), issues most-first. Clicking again reverses.
const SUMMARY_SORT_DEFAULT_DIR = { league: 1, standing: 1, h2h: 1, issues: -1, outlook: 1, odds: -1, status: 1 };
let summarySort = (() => {
  try { return JSON.parse(localStorage.getItem('dr_summary_sort') || 'null')
             || { ls: { key: 'league', dir: 1 }, ws: { key: 'league', dir: 1 } }; }
  catch(_) { return { ls: { key: 'league', dir: 1 }, ws: { key: 'league', dir: 1 } }; }
})();

function setSummarySort(mode, key) {
  const cur = summarySort[mode] || { key: 'league', dir: 1 };
  summarySort[mode] = cur.key === key
    ? { key, dir: -cur.dir }                                   // same column → reverse
    : { key, dir: SUMMARY_SORT_DEFAULT_DIR[key] ?? 1 };
  try { localStorage.setItem('dr_summary_sort', JSON.stringify(summarySort)); } catch(_) {}
  rebuildSummaryBar(mode);
}

// ══ Playoff outlook ═══════════════════════════════════════════════════
// Looks ahead from the first unplayed week through week 14 (every league's regular season
// ends there). Method, and its limits:
//   1. For every team and week, take the BEST projected lineup the roster could start under
//      the league's slots, scored with the league's own rules (see scoreStatsForLeague).
//      In the live week, once games have kicked off, the lineup actually set is used instead:
//      played starters count their real points, the rest their projection.
//   2. Win probability for a game is the same normal model as the weekly head-to-head
//      (fitted per-position score spread, players treated as independent).
//   3. "Likely W" counts games at 50%+; "exp" sums the probabilities. Median leagues add a
//      second game each week against the league's median projected score.
//   4. Playoff odds come from 3,000 simulated finishes of the remaining games, ranking by
//      wins with points-for as the tiebreak. Seed is ranked from the projected record alone.
// Sleeper may not publish projections for later weeks; when it doesn't, the first week's
// projections stand in for them and those weeks are marked as estimates. Byes, injuries and
// roster moves after today are not foreseen.
const OUTLOOK_END_WEEK = 14, OUTLOOK_SIMS = 3000, OUTLOOK_TTL_MS = 20 * 60 * 1000;
const _outlookCache = {}, _outlookPending = {}, _outlookMatchCache = {};
let outlookExpanded = new Set();

// Status from projected seed (inside the playoffs) and odds (outside them).
//   Contender   top half of the playoff field (seeds 1-3 of 6)
//   In the mix  the remaining playoff seeds
//   On the hunt projected out, but better than 30% to get in
//   Rebuilding  projected out and 30% or less
// Colour follows seed: dark green at #1 to orange at the last playoff seed; outside is red/grey.
function outlookSeedColor(seed, nPlayoff) {
  if (seed > nPlayoff) return '#ef4444';
  const t = nPlayoff > 1 ? (seed - 1) / (nPlayoff - 1) : 0;
  return `hsl(${Math.round(135 - t * 95)},68%,48%)`;
}
function outlookTier(seed, prob, nPlayoff) {
  const color = outlookSeedColor(seed, nPlayoff);
  if (seed <= Math.ceil(nPlayoff / 2)) return { key: 'contender', label: 'Contender',   color };
  if (seed <= nPlayoff)                return { key: 'mix',       label: 'In the mix',  color };
  if (prob > 0.30)                     return { key: 'hunt',      label: 'On the hunt', color: '#f97316' };
  return                                      { key: 'rebuild',   label: 'Rebuilding',  color: '#94a3b8' };
}

// Games a player is assumed to miss from now, by injury status. Sleeper gives no return dates, so these are
// the usual minimums (IR / PUP / suspension: 4 games; Out: this week and next; Doubtful: this week), and the
// user can override a player's return week in the Playoff race view.
const OUTLOOK_MISS = { OUT: 2, DOUBTFUL: 1, COV: 1, IR: 4, PUP: 4, SUS: 4, SUSPENDED: 4, NA: 4 };
let _retWeeks = (() => { try { return JSON.parse(localStorage.getItem('dr_ret_weeks') || '{}'); } catch(_) { return {}; } })();
const outlookStatus = pid => String(_sleeperRawPlayers?.[pid]?.injury_status || '').toUpperCase();
// Default return week by status, capped for players expected back by the playoffs (override per player in the race view).
const OUTLOOK_SEASON_OUT = new Set(['Tyler Shough', 'Drake Maye']);   // ruled out for the season: never in projected lineups
const OUTLOOK_BACK_BY = { 'Brock Bowers': 14, 'Bhayshul Tuten': 15, 'Tyrone Tracy Jr.': 14 };   // news-based return weeks (exact)
function outlookDefaultRet(pid, start) {
  const wk = OUTLOOK_BACK_BY[sleeperFullName(pid, sleeperById[pid])];
  return wk != null && OUTLOOK_MISS[outlookStatus(pid)] ? wk : start + (OUTLOOK_MISS[outlookStatus(pid)] || 0);
}

function outlookBestLineup(pids, rosterPositions, proj, liveWeek, opts = {}) {
  const { excl, playing, ref, locked = [], actualMap = null, skipSet = null, week = 0, startWk = 0, baseline = null } = opts;
  // excl: taxi squad · playing: NFL teams with a game · ref: map for naming · week/startWk/baseline: injury returns
  // Live week: locked = started players pinned to their slot at their real score; actualMap = real scores
  // for played players (best ball counts them wherever they sit); skipSet = played players who can no longer be started.
  const KNOWN = new Set(['QB','RB','WR','TE','K','DEF']);
  const cands = [], byeOut = [], irOut = [], byeAll = [], irAll = [];
  (pids || []).forEach(pid => {
    const raw = _sleeperRawPlayers?.[pid];
    const pos = raw?.position;
    if (!KNOWN.has(pos)) return;
    if (OUTLOOK_SEASON_OUT.has(sleeperFullName(pid, sleeperById[pid]))) return;
    const inj = outlookStatus(pid);
    const label = () => sleeperFullName(pid, sleeperById[pid]) || pid;
    if (excl && excl.has(pid)) return;                              // taxi squad
    if (skipSet && skipSet.has(pid)) return;
    if (actualMap && pid in actualMap) { cands.push({ pid, pos, proj: actualMap[pid], actual: actualMap[pid] }); return; }
    // Injury: out until his return week (override, else the status default), then back in the pool.
    const retWk = _retWeeks[pid] != null ? _retWeeks[pid] : outlookDefaultRet(pid, startWk);
    if (week < retWk) {
      irAll.push(pid);
      if (pos !== 'K' && pos !== 'DEF' && Math.max(ref?.[pid] || 0, baseline?.[pid] || 0, proj[pid] || 0) >= 6) irOut.push(label());
      return;
    }
    // Bye: this player's NFL team has no game that week.
    if (playing && pos !== 'DEF') {
      const team = lockTeamOfPid(pid);
      if (team && !playing.has(team)) { byeAll.push(pid); if (Math.max(ref?.[pid] || 0, baseline?.[pid] || 0, proj[pid] || 0) >= 6) byeOut.push(label()); return; }
    }
    if (playing && pos === 'DEF' && !playing.has(lockTeamOfPid(pid))) return;
    let v = proj[pid];
    // Back from injury but the feed shows nothing for him (it zeroes players who are out): use his last healthy value.
    if ((v == null || v <= 0) && baseline && (OUTLOOK_MISS[inj] || _retWeeks[pid] != null)) v = baseline[pid];
    if (v == null) return;                         // no projection
    cands.push({ pid, pos, proj: v });
  });
  cands.sort((a, b) => b.proj - a.proj);
  const used = new Set(), out = [];
  const slots = (rosterPositions || []).filter(x => x !== 'BN' && x !== 'IR' && x !== 'TAXI');
  locked.forEach(l => {                       // started players keep their slot and their real score
    const i = slots.indexOf(l.slot);
    if (i >= 0) slots.splice(i, 1);
    used.add(l.pid); out.push(l);
  });
  const take = elig => {
    const c = cands.find(c => !used.has(c.pid) && elig.includes(c.pos));
    if (c) { used.add(c.pid); out.push(c); }
  };
  slots.filter(x => KNOWN.has(x)).forEach(x => take([x]));
  const FLEX = { WRRB_FLEX: ['RB','WR'], REC_FLEX: ['WR','TE'], FLEX: ['RB','WR','TE'], SUPER_FLEX: ['QB','RB','WR','TE'] };
  ['WRRB_FLEX','REC_FLEX','FLEX','SUPER_FLEX'].forEach(f => slots.filter(x => x === f).forEach(() => take(FLEX[f])));
  out.byeOut = byeOut; out.irOut = irOut; out.byeAll = byeAll; out.irAll = irAll;
  return out;
}

function outlookDist(starters, week) {
  const phase = seasonPhaseSdMultiplier(week);
  let mean = 0, v = 0;
  starters.forEach(p => {
    if (p.actual != null) { mean += p.actual; return; }     // already played: known
    mean += p.proj;
    if (p.proj <= 0) return;
    const k = SCORE_SD[p.pos] || SCORE_SD_DEFAULT;
    const sd = (k.a + k.b * p.proj) * phase;
    v += sd * sd;
  });
  return { mean, sd: Math.sqrt(v) };
}

// Live week: who has already played, from the NFL schedule for THAT week (kickoff passed or game in/after
// progress), independent of which screen is open. Played starters stay in their slot at their real score;
// everyone else is still chosen from projections. Best ball counts every played player's real score instead.
// Returns null when no game has started, so the plain best-projected lineup is used.
function outlookLiveContext(row, pids, rp, bestBall, sched) {
  if (!row || !sched?.map) return null;
  const now = Date.now(), pp = row.players_points || {};
  const played = pid => {
    const t = lockTeamOfPid(pid), ko = sched.map[t], st = sched.states?.[t];
    return (ko != null && ko <= now) || st === 'in' || st === 'post';
  };
  const playedIds = (pids || []).filter(played);
  if (!playedIds.length) return null;
  const pts = pid => Number(pp[pid]) || 0;
  if (bestBall) {
    const actualMap = {};
    playedIds.forEach(pid => { actualMap[pid] = pts(pid); });
    return { actualMap };
  }
  const slots = (rp || []).filter(x => x !== 'BN' && x !== 'IR' && x !== 'TAXI');
  const locked = [];
  (row.starters || []).forEach((pid, i) => {
    if (!pid || pid === '0' || i >= slots.length || !played(pid)) return;
    locked.push({ pid, pos: _sleeperRawPlayers?.[pid]?.position || '?', slot: slots[i], proj: 0, actual: pts(pid) });
  });
  const lockedIds = new Set(locked.map(l => l.pid));
  // A player who already played from the bench can't be swapped in any more.
  return { locked, skipSet: new Set(playedIds.filter(pid => !lockedIds.has(pid))) };
}

async function outlookMatchups(lid, week, live) {
  const key = lid + ':' + week, hit = _outlookMatchCache[key];
  if (hit && Date.now() - hit.at < (live ? 60 * 1000 : 10 * 60 * 1000)) return hit.rows;   // live week: 1 min
  let rows = [];
  try { rows = await fetch(`https://api.sleeper.app/v1/league/${lid}/matchups/${week}`).then(r => r.json()); } catch(_) {}
  if (!Array.isArray(rows)) rows = [];
  _outlookMatchCache[key] = { rows, at: Date.now() };
  return rows;
}

// Order teams by wins; teams level on wins are split by head-to-head results among the tied teams
// (win % in the games they played each other, counting simulated future meetings), then by points for.
// A team that beat every other tied team and lost to none (top), or lost to all and beat none (bottom).
function outlookSweep(grp, hw) {
  const top = grp.find(m => grp.every(o => o === m || (hw(m, o) > 0 && hw(o, m) === 0)));
  const bottom = grp.find(m => grp.every(o => o === m || (hw(o, m) > 0 && hw(m, o) === 0)));
  return { top: top ?? null, bottom: bottom ?? null };
}
// Standard fantasy tiebreakers. Two tied teams: head-to-head if one has the better result, else season points for.
// Three or more: head-to-head only for a clean sweep (a team that beat all the others is seated first, one that lost
// to all of them goes last, then the rest are re-seeded the same way); otherwise season points for.
// League rulings that override the tiebreaker procedure: roster ids in the order they are seeded when tied with each other.
// Salmon Street: Travis (6), then Kai (11), then Stephen (2).
const OUTLOOK_MANUAL_ORDER = {};
// League rulings on how a tie of three or more is broken: 'record' = best record against the other tied teams is seated first, then the rest are re-seeded.
const OUTLOOK_TIE_RULE = { '1384280995540246528': 'record' };
let _outlookRule = null;
let _outlookManual = null;
function outlookOrder(idList, wins, fut, h2h, pf) {
  const sorted = [...idList].sort((x, y) => wins[y] - wins[x]);
  const out = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && wins[sorted[j + 1]] === wins[sorted[i]]) j++;
    const grp = sorted.slice(i, j + 1);
    const hw = (a, b) => (h2h[a]?.[b] || 0) + (fut[a + '|' + b] || 0);
    const resolve = g => {
      if (g.length <= 1) return g;
      if (g.length === 2) {
        const [a, b] = g, d = hw(a, b) - hw(b, a);
        return d > 0 ? [a, b] : d < 0 ? [b, a] : (pf[a] >= pf[b] ? [a, b] : [b, a]);
      }
      if (_outlookRule === 'record') {
        const pc = {}; g.forEach(m => { let w = 0, l = 0; g.forEach(o => { if (o !== m) { w += hw(m, o); l += hw(o, m); } }); pc[m] = w + l ? w / (w + l) : 0.5; });
        const best = Math.max(...g.map(m => pc[m])), tops = g.filter(m => pc[m] === best);
        if (tops.length === 1) return [tops[0], ...resolve(g.filter(x => x !== tops[0]))];
        return g.slice().sort((x, y) => pf[y] - pf[x]);
      }
      const sw = outlookSweep(g, hw);
      if (sw.top != null) return [sw.top, ...resolve(g.filter(x => x !== sw.top))];
      if (sw.bottom != null) return [...resolve(g.filter(x => x !== sw.bottom)), sw.bottom];
      return g.slice().sort((x, y) => pf[y] - pf[x]);
    };
    let res = resolve(grp);
    if (_outlookManual) {                      // league ruling: tied teams named in it keep the ruled order among themselves
      const slots = res.map((id, k) => _outlookManual.includes(id) ? k : -1).filter(k => k >= 0);
      if (slots.length > 1) {
        const ruled = res.filter(id => _outlookManual.includes(id)).sort((a, b) => _outlookManual.indexOf(a) - _outlookManual.indexOf(b));
        res = res.slice(); slots.forEach((k, n) => { res[k] = ruled[n]; });
      }
    }
    out.push(...res);
    i = j + 1;
  }
  return out;
}

const _outlookPastCache = {};   // finished weeks never change, so these are kept for the session and in localStorage
const PAST_MATCHUPS_LS = 'dr_past_matchups_v1';
function _pastLsRead() { try { return JSON.parse(localStorage.getItem(PAST_MATCHUPS_LS) || '{}'); } catch (_) { return {}; } }
async function outlookPastMatchups(lid, week) {
  const key = lid + ':' + week;
  if (_outlookPastCache[key]) return _outlookPastCache[key];
  const stored = _pastLsRead()[key];
  if (Array.isArray(stored) && stored.length) { _outlookPastCache[key] = stored; return stored; }
  let rows = [];
  try { rows = await fetch(`https://api.sleeper.app/v1/league/${lid}/matchups/${week}`).then(r => r.json()); } catch(_) {}
  if (!Array.isArray(rows)) rows = [];
  if (rows.length) {
    rows = rows.map(r => ({ roster_id: r.roster_id, matchup_id: r.matchup_id, points: r.points }));   // only what the head-to-head record needs
    _outlookPastCache[key] = rows;
    try { const all = _pastLsRead(); all[key] = rows; localStorage.setItem(PAST_MATCHUPS_LS, JSON.stringify(all)); } catch (_) {}
  }
  return rows;
}

// NFL tiebreaker seeding, one conference with several divisions. games: { a, b, pa, pb, proj?, winner? }
function outlookNflSeeding(ids, divisions, games, nPlayoff, nameOf) {
  const nm = id => nameOf(id), divOf = {};
  divisions.forEach(d => d.ids.forEach(id => { divOf[id] = d.n; }));
  const G = {}; ids.forEach(id => { G[id] = []; });
  games.forEach(g => {
    const win = g.proj ? g.winner : (g.pa > g.pb ? g.a : g.pb > g.pa ? g.b : null);
    G[g.a].push({ opp: g.b, f: g.pa, ag: g.pb, r: win === g.a ? 1 : win == null ? 0.5 : 0 });
    G[g.b].push({ opp: g.a, f: g.pb, ag: g.pa, r: win === g.b ? 1 : win == null ? 0.5 : 0 });
  });
  const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
  const rec = id => { const n = G[id].length, w = sum(G[id], x => x.r); return { w, n, p: n ? w / n : 0 }; };
  const PF = {}, PA = {}; ids.forEach(id => { PF[id] = sum(G[id], x => x.f); PA[id] = sum(G[id], x => x.ag); });
  const rPF = {}, rPA = {};
  [...ids].sort((x, y) => PF[y] - PF[x]).forEach((id, i) => { rPF[id] = i + 1; });
  [...ids].sort((x, y) => PA[x] - PA[y]).forEach((id, i) => { rPA[id] = i + 1; });
  const pct = rows => rows.length ? sum(rows, x => x.r) / rows.length : null;
  const fmt = (r, n) => { const w = Math.floor(r), t = (r - w) ? 1 : 0; return `${w}-${n - w - t}${t ? '-' + t : ''}`; };
  const commonRows = (m, c) => {
    const others = c.filter(x => x !== m);
    const sets = c.map(x => new Set(G[x].map(g => g.opp).filter(o => !c.includes(o))));
    const com = [...sets[0]].filter(o => sets.every(s => s.has(o)));
    return G[m].filter(g => com.includes(g.opp));
  };
  const comOK = c => c.every(m => commonRows(m, c).length >= 4);
  const STEP = {
    h2h: { name: 'Head-to-head', f: c => { const rows = m => G[m].filter(g => c.includes(g.opp)); if (c.every(m => !rows(m).length)) return null; const v = {}; c.forEach(m => { v[m] = pct(rows(m)); }); return { v, txt: m => { const r = rows(m); return fmt(sum(r, x => x.r), r.length); } }; } },
    divrec: { name: 'Division record', f: c => { const v = {}, rr = m => G[m].filter(g => divOf[g.opp] === divOf[m]); c.forEach(m => { v[m] = pct(rr(m)); }); return { v, txt: m => fmt(sum(rr(m), x => x.r), rr(m).length) }; } },
    common: { name: 'Common games', f: c => { if (!comOK(c)) return null; const v = {}; c.forEach(m => { v[m] = pct(commonRows(m, c)); }); return { v, txt: m => { const r = commonRows(m, c); return fmt(sum(r, x => x.r), r.length); } }; } },
    sov: { name: 'Strength of victory', f: c => { const v = {}, sv = m => { const o = G[m].filter(g => g.r === 1).map(g => g.opp); const n = sum(o, x => rec(x).n); return n ? sum(o, x => rec(x).w) / n : 0; }; c.forEach(m => { v[m] = sv(m); }); return { v, txt: m => (v[m] * 100).toFixed(1) + '%' }; } },
    sos: { name: 'Strength of schedule', f: c => { const v = {}, sv = m => { const o = G[m].map(g => g.opp); const n = sum(o, x => rec(x).n); return n ? sum(o, x => rec(x).w) / n : 0; }; c.forEach(m => { v[m] = sv(m); }); return { v, txt: m => (v[m] * 100).toFixed(1) + '%' }; } },
    rank: { name: 'Combined points scored / allowed ranking', f: c => { const v = {}; c.forEach(m => { v[m] = -(rPF[m] + rPA[m]); }); return { v, txt: m => `ranks ${rPF[m]} + ${rPA[m]} = ${rPF[m] + rPA[m]}` }; } },
    netc: { name: 'Net points in common games', f: c => { if (!comOK(c)) return null; const v = {}; c.forEach(m => { v[m] = sum(commonRows(m, c), x => x.f - x.ag); }); return { v, txt: m => (v[m] >= 0 ? '+' : '') + v[m].toFixed(1) }; } },
    neta: { name: 'Net points in all games', f: c => { const v = {}; c.forEach(m => { v[m] = PF[m] - PA[m]; }); return { v, txt: m => (v[m] >= 0 ? '+' : '') + v[m].toFixed(1) }; } },
  };
  const sweep = { name: 'Head-to-head sweep', sweep: true };
  const stepsFor = (kind, n) => kind === 'div' ? ['h2h', 'divrec', 'common', 'sov', 'sos', 'rank', 'netc', 'neta']
    : [n === 2 ? 'h2h' : 'sweep', 'common', 'sov', 'sos', 'rank', 'netc', 'neta'];
  let LOG = [];
  const pickTop = (c, kind) => {
    let cur = c.slice(), two = cur.length === 2, steps = stepsFor(kind, cur.length), idx = 0;
    while (cur.length > 1 && idx < steps.length) {
      const key = steps[idx];
      if (key === 'sweep') {
        const hw = (m, o) => { const r = G[m].filter(g => g.opp === o); return { w: sum(r, x => x.r), n: r.length }; };
        const top = cur.find(m => cur.every(o => o === m || (hw(m, o).n > 0 && hw(m, o).w === hw(m, o).n)));
        const bot = cur.find(m => cur.every(o => o === m || (hw(m, o).n > 0 && hw(m, o).w === 0)));
        if (top != null) { LOG.push(`Head-to-head sweep: ${nm(top)} beat every other tied team, so it is seated first.`); cur = [top]; break; }
        if (bot != null) { LOG.push(`Head-to-head sweep: ${nm(bot)} lost to every other tied team, so it is eliminated from this round.`); cur = cur.filter(x => x !== bot); if (cur.length === 2) { two = true; steps = stepsFor(kind, 2); idx = 0; continue; } }
        idx++; continue;
      }
      const s = STEP[key], res = s.f(cur);
      if (!res) { LOG.push(`${s.name}: not applicable (fewer than 4 common games or no games between them), skipped.`); idx++; continue; }
      const best = Math.max(...cur.map(m => res.v[m])), keep = cur.filter(m => Math.abs(res.v[m] - best) < 1e-9);
      if (keep.length === cur.length) { LOG.push(`${s.name}: ${cur.map(m => `${nm(m)} ${res.txt(m)}`).join(', ')}. Level, so the next step applies.`); idx++; continue; }
      LOG.push(`${s.name}: ${cur.map(m => `${nm(m)} ${res.txt(m)}`).join(', ')}. ${keep.length === 1 ? nm(keep[0]) + ' is ahead' : keep.map(nm).join(' and ') + ' stay tied'}.`);
      cur = keep;
      if (cur.length === 2 && !two) { two = true; steps = stepsFor(kind, 2); idx = 0; continue; }
      idx++;
    }
    if (cur.length > 1) { cur.sort((x, y) => PF[y] - PF[x]); LOG.push(`Still tied after every step: the NFL would use a coin toss. Season points for is used as a stand-in (${nm(cur[0])}).`); }
    return cur[0];
  };
  const breakTie = (group, kind) => {
    let rem = group.slice(); const out = [];
    while (rem.length > 1) {
      let cand = rem.slice();
      if (kind === 'wild') {
        const by = {}; cand.forEach(m => { (by[divOf[m]] ||= []).push(m); });
        cand = Object.values(by).map(ms => { if (ms.length === 1) return ms[0]; LOG.push(`${ms.map(nm).join(' and ')} are in the same division, so the division tiebreaker picks one first.`); return pickTop(ms, 'div'); });
      }
      const top = cand.length === 1 ? cand[0] : pickTop(cand, kind === 'wild' ? 'wild' : 'div');
      out.push(top); rem = rem.filter(x => x !== top);
    }
    return out.concat(rem);
  };
  const groupBy = (arr, key) => { const out = []; arr.forEach(x => { const l = out[out.length - 1]; if (l && Math.abs(key(l[0]) - key(x)) < 1e-9) l.push(x); else out.push([x]); }); return out; };
  const byRec = arr => arr.slice().sort((x, y) => rec(y).p - rec(x).p);
  const logs = [];
  const tied = (grp, kind, label) => { LOG = []; const o = breakTie(grp, kind); logs.push({ label, lines: LOG, group: grp, order: o }); return o; };
  const winners = divisions.map(d => {
    const srt = byRec(d.ids), top = srt.filter(x => Math.abs(rec(x).p - rec(srt[0]).p) < 1e-9);
    return top.length > 1 ? tied(top, 'div', `${d.name} title`)[0] : top[0];
  });
  const wOrd = [];
  groupBy(byRec(winners), rec_ => rec(rec_).p).forEach(g => { if (g.length > 1) wOrd.push(...tied(g, 'wild', 'Division winners seeded')); else wOrd.push(g[0]); });
  const pool = byRec(ids.filter(x => !winners.includes(x))), pOrd = [];
  groupBy(pool, x => rec(x).p).forEach(g => { if (g.length > 1 && wOrd.length + pOrd.length < nPlayoff + 1) pOrd.push(...tied(g, 'wild', `Tied at ${fmt(rec(g[0]).w, rec(g[0]).n)} for a wild card`)); else pOrd.push(...g); });
  const order = wOrd.concat(pOrd);
  const mk = (id, i) => { const r = rec(id), w = Math.floor(r.w), t = r.w - w ? 1 : 0; return { id, seed: i + 1, winner: winners.includes(id), div: divisions.find(d => d.n === divOf[id])?.name || '', w, l: r.n - w - t, t }; };
  return { seeds: order.slice(0, nPlayoff).map(mk), out: order.slice(nPlayoff, nPlayoff + 2).map((id, i) => mk(id, nPlayoff + i)), logs: logs.filter(l => l.group.some(g => order.indexOf(g) < nPlayoff + 1)) };
}

async function computeOutlook(lg) {
  await ensureSleeperDb();
  const myUid = await ensureMySleeperUserId();
  const lid = lg.league_id, ss = lg.settings || {};
  _outlookRule = OUTLOOK_TIE_RULE[lid] || null;
  _outlookManual = OUTLOOK_MANUAL_ORDER[lid] || null;
  const bestBall = ss.best_ball === 1;   // Sleeper auto-starts the optimal lineup: exactly what outlookBestLineup models
  const [rosters, users] = await Promise.all([
    fetch(`https://api.sleeper.app/v1/league/${lid}/rosters`).then(r => r.json()),
    fetch(`https://api.sleeper.app/v1/league/${lid}/users`).then(r => r.json()).catch(() => []),
  ]);
  const mine = (rosters || []).find(r => r.owner_id === myUid || (r.co_owners || []).includes(myUid));
  if (!mine) return { skip: 'Your team not found' };

  const median = ss.league_average_match === 1, gpw = median ? 2 : 1;
  const rec = r => ({ w: r.settings?.wins || 0, l: r.settings?.losses || 0, t: r.settings?.ties || 0,
                      pf: (r.settings?.fpts || 0) + (r.settings?.fpts_decimal || 0) / 100 });
  const played = Math.max(...rosters.map(r => { const c = rec(r); return c.w + c.l + c.t; }));
  const startWk = (ss.start_week || 1) + Math.round(played / gpw);
  const season = weeklyNflYear || new Date().getFullYear();
  const rp = lg.roster_positions || [];
  const scoringKey = lg.scoring_settings?.rec === 1 ? 'pts_ppr' : lg.scoring_settings?.rec === 0.5 ? 'pts_half_ppr' : 'pts_std';
  const liveWk = weeklyNflWeek;

  const ids = rosters.map(r => r.roster_id);
  // Divisions + head-to-head tiebreakers (only for leagues that set up divisions).
  const divOf = {}; ids.forEach(id => { divOf[id] = rosters.find(r => r.roster_id === id)?.settings?.division || 0; });
  const divisions = [];
  if ((ss.divisions || 0) > 1 && ids.every(id => divOf[id] > 0)) {
    for (let n = 1; n <= ss.divisions; n++) {
      const m = ids.filter(id => divOf[id] === n);
      if (m.length) divisions.push({ n, name: lg.metadata?.[`division_${n}`] || `Division ${n}`, ids: m });
    }
  }
  const hasDiv = divisions.length > 1;
  const nflGames = [];                    // every game: played ones with real scores, remaining ones with the projected winner
  const h2hBase = {};                      // h2hBase[a][b] = a's wins over b so far (tie = half a win each)
  ids.forEach(id => { h2hBase[id] = {}; });
  if (hasDiv) {
    const addH = (a, b, x) => { h2hBase[a][b] = (h2hBase[a][b] || 0) + x; };
    for (let pw = ss.start_week || 1; pw < startWk; pw++) {
      const prow = await outlookPastMatchups(lid, pw);
      const seen = new Set();
      prow.forEach(r => {
        if (r.matchup_id == null || seen.has(r.roster_id)) return;
        const o = prow.find(x => x.roster_id !== r.roster_id && x.matchup_id === r.matchup_id);
        if (!o) return;
        seen.add(r.roster_id); seen.add(o.roster_id);
        const pa = Number(r.points) || 0, pb = Number(o.points) || 0;
        if (pa === 0 && pb === 0) return;           // not played
        nflGames.push({ a: r.roster_id, b: o.roster_id, pa, pb });
        if (pa > pb) addH(r.roster_id, o.roster_id, 1);
        else if (pb > pa) addH(o.roster_id, r.roster_id, 1);
        else { addH(r.roster_id, o.roster_id, 0.5); addH(o.roster_id, r.roster_id, 0.5); }
      });
    }
  }
  const total = {};                      // roster_id → { curW, likely, exp, pf, games }
  ids.forEach(id => { const c = rec(rosters.find(r => r.roster_id === id));
                      total[id] = { curW: c.w + 0.5 * c.t, curL: c.l + 0.5 * c.t, pf: c.pf, likely: 0, exp: 0, games: 0 }; });
  const weeks = [], simGames = [];         // simGames: [aId, bId|null, pA]
  // Every team's week-by-week record of the same calculation (for the league-wide Playoff race view).
  const nameOf = id => {
    const r = rosters.find(x => x.roster_id === id), u = (users || []).find(x => x.user_id === r?.owner_id);
    return u?.metadata?.team_name || u?.display_name || `Team ${id}`;
  };
  const userOf = id => {                   // the manager's Sleeper username, shown under the team name
    const r = rosters.find(x => x.roster_id === id), u = (users || []).find(x => x.user_id === r?.owner_id);
    return u?.display_name || u?.username || '';
  };
  // Team names change week to week; the Sleeper username does not, so scenarios identify teams by "@username".
  const handleOf = id => { const u = userOf(id); return u ? '@' + u : nameOf(id); };
  const teamWk = {};                       // id → { w → { w, opp, p, pMed } }
  const wkEntry = (id, w) => ((teamWk[id] ||= {})[w] ||= { w, opp: null, p: null, pMed: null });
  const weekFlags = {};                    // w → { est, live, byeKnown }
  let lastKnown = {};                      // newest projection seen per player, for weeks not yet published
  // Lock in a finished week. Sleeper only adds a week to the standings after it closes, so until then the first
  // unrecorded week is still "open". Once its games are over (all final, or well past the last kickoff) it is
  // settled from the real scores: wins, losses, points for, head-to-head and the median game all come from
  // what actually happened, and the projection starts the week after.
  let firstWk = startWk, lockedWk = null;
  try {
    const sch = await fetchWeekKickoffs(startWk, season);
    const kos = Object.values(sch?.map || {}), sts = Object.values(sch?.states || {});
    const over = kos.length && ((sts.length && sts.every(x => x === 'post')) || Date.now() > Math.max(...kos) + 4 * 3600e3);
    const rows = over && startWk <= OUTLOOK_END_WEEK ? await outlookMatchups(lid, startWk, true) : [];
    if (rows.some(r => Number(r.points) > 0)) {
      const pts = id => Number(rows.find(r => r.roster_id === id)?.points) || 0;
      const win = id => { total[id].curW++; }, lose = id => { total[id].curL++; };
      const half = id => { total[id].curW += 0.5; total[id].curL += 0.5; };
      const seen = new Set();
      rows.forEach(r => {
        const o = rows.find(x => x.roster_id !== r.roster_id && x.matchup_id === r.matchup_id);
        if (r.matchup_id == null || !o || seen.has(r.roster_id)) return;
        seen.add(r.roster_id); seen.add(o.roster_id);
        const a = pts(r.roster_id), b = pts(o.roster_id), A = r.roster_id, B = o.roster_id;
        nflGames.push({ a: A, b: B, pa: a, pb: b });
        if (a > b) { win(A); lose(B); h2hBase[A][B] = (h2hBase[A][B] || 0) + 1; }
        else if (b > a) { win(B); lose(A); h2hBase[B][A] = (h2hBase[B][A] || 0) + 1; }
        else { half(A); half(B); h2hBase[A][B] = (h2hBase[A][B] || 0) + 0.5; h2hBase[B][A] = (h2hBase[B][A] || 0) + 0.5; }
      });
      if (median) {                                    // the extra game against the league median
        const sorted = ids.map(pts).sort((x, y) => x - y), n = sorted.length;
        const med = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
        ids.forEach(id => { const v = pts(id); if (v > med) win(id); else if (v < med) lose(id); else half(id); });
      }
      ids.forEach(id => { total[id].pf += pts(id); });
      firstWk = startWk + 1; lockedWk = startWk;
    }
  } catch(_) {}

  // Playoffs: Sleeper's standings stop counting after the regular season, so played games no longer move the week forward.
  // Walk through the finished playoff weeks using the NFL schedule instead; a week is done once the Tuesday after it has arrived.
  if (startWk > OUTLOOK_END_WEEK && firstWk === startWk) {
    try {
      let w = startWk;
      for (let hop = 0; hop < 4; hop++) {
        const sch = await fetchWeekKickoffs(w, season);
        const kos = Object.values(sch?.map || {});
        if (!(kos.length && Math.max(...kos) < getFantasyWeekStart())) break;
        w++;
      }
      firstWk = w;
    } catch(_) {}
  }

  // Healthy baseline per player: average of his positive projections over the last six weeks. The feed zeroes
  // players who are out, so this is what a player returning from injury is assumed to score.
  // Which slot each starter fills: positional slots first, anything beyond them is a flex.
  const slotMap = st => { const cap = {}, used = {}, out = {}; (rp || []).forEach(x => { cap[x] = (cap[x] || 0) + 1; });
    st.forEach(p => { used[p.pos] = (used[p.pos] || 0) + 1; out[p.pid] = used[p.pos] <= (cap[p.pos] || 0) ? p.pos : 'FLEX'; }); return out; };
  const whyRaw = {};                                  // your lineup, byes and outs for each week (for the "why" table)
  const baseline = {}, bCnt = {};
  for (let bw = Math.max(1, firstWk - 6); bw < firstWk; bw++) {
    try {
      Object.entries(adjustProjectionsForLeague(lg, await fetchWeekProjections(season, bw, scoringKey, lg)) || {}).forEach(([k, v]) => {
        if (v > 0) { baseline[k] = (baseline[k] || 0) + v; bCnt[k] = (bCnt[k] || 0) + 1; }
      });
    } catch(_) {}
  }
  Object.keys(baseline).forEach(k => { baseline[k] = Math.round(baseline[k] / bCnt[k] * 10) / 10; });
  try {                                    // seed from the week before, so players on bye in the first week still have a value
    lastKnown = { ...(adjustProjectionsForLeague(lg, await fetchWeekProjections(season, firstWk - 1, scoringKey, lg)) || {}) };
  } catch(_) {}

  for (let w = firstWk; w <= OUTLOOK_END_WEEK; w++) {
    const rows = await outlookMatchups(lid, w, w === startWk);
    let proj = adjustProjectionsForLeague(lg, await fetchWeekProjections(season, w, scoringKey, lg));
    let est = false;
    if (Object.keys(proj || {}).length < 100) { proj = lastKnown; est = true; }
    else Object.entries(proj).forEach(([k, v]) => { if (v > 0 || lastKnown[k] == null) lastKnown[k] = v; });
    if (!Object.keys(proj).length) continue;
    // NFL schedule for that week: teams without a game are on bye.
    let sched = null;
    try { sched = await fetchWeekKickoffs(w, season); } catch(_) {}
    const playing = sched?.map && Object.keys(sched.map).length ? new Set(Object.keys(sched.map)) : null;

    const byId = Object.fromEntries(rows.map(r => [r.roster_id, r]));
    const dist = {};
    let myBye = [], myIr = [], weekLive = false;
    rosters.forEach(r => {
      const row = byId[r.roster_id];
      const liveCtx = w === startWk ? outlookLiveContext(row, r.players, rp, bestBall, sched) : null;
      if (liveCtx) weekLive = true;
      const st = outlookBestLineup(r.players, rp, proj, w === startWk,
        { excl: new Set(r.taxi || []), playing, ref: lastKnown, week: w, startWk: firstWk, baseline, ...(liveCtx || {}) });
      dist[r.roster_id] = outlookDist(st, w);
      if (r.roster_id === mine.roster_id) whyRaw[w] = { pts: Object.fromEntries((r.players || []).map(pid => [pid, proj[pid]])), start: new Set(st.map(p => p.pid)), slot: slotMap(st), byeAll: st.byeAll || [], irAll: st.irAll || [], total: st.reduce((a, p) => a + (p.actual != null ? p.actual : p.proj), 0), opp: sched?.opp || {}, est };
      Object.assign(wkEntry(r.roster_id, w), { mean: dist[r.roster_id].mean, byeOut: st.byeOut || [], irOut: st.irOut || [] });
      if (r.roster_id === mine.roster_id) { myBye = st.byeOut || []; myIr = st.irOut || []; }
    });
    const means = ids.map(id => dist[id].mean).sort((a, b) => a - b);
    const medMean = means.length % 2 ? means[(means.length - 1) / 2] : (means[means.length / 2 - 1] + means[means.length / 2]) / 2;
    const avgSd = ids.reduce((a, id) => a + dist[id].sd, 0) / (ids.length || 1);

    const info = { w, est, opp: null, pWin: null, pMed: null, myMean: dist[mine.roster_id].mean, oppMean: null, byeKnown: !!playing, byeOut: myBye, irOut: myIr, live: weekLive };
    const done = new Set();
    rows.forEach(r => {
      if (r.matchup_id == null || done.has(r.roster_id)) return;
      const other = rows.find(x => x.roster_id !== r.roster_id && x.matchup_id === r.matchup_id);
      if (!other) return;
      done.add(r.roster_id); done.add(other.roster_id);
      const a = dist[r.roster_id], b = dist[other.roster_id];
      const sd = Math.sqrt(a.sd * a.sd + b.sd * b.sd);
      let pA = sd > 0 ? normalCdf((a.mean - b.mean) / sd) : (a.mean > b.mean ? 1 : a.mean < b.mean ? 0 : 0.5);
      // Your own game this week: use the Start/Sit weekly view's number (your lineup as slotted by your rankings,
      // locks and live scores included), so the two screens can never show different odds for the same game.
      let wkOverride = null;
      if (w === startWk && (r.roster_id === mine.roster_id || other.roster_id === mine.roster_id)) {
        try {
          const wd = allLeaguesCache[weeklyCacheKey(lid)];
          const h = wd?.loaded && wd.week === w ? weeklyH2H(lg, wd) : null;
          if (h && isFinite(h.winPct)) { pA = r.roster_id === mine.roster_id ? h.winPct : 1 - h.winPct; wkOverride = h; }
        } catch(_) {}
      }
      simGames.push([r.roster_id, other.roster_id, pA, w]);
      nflGames.push({ a: r.roster_id, b: other.roster_id, pa: a.mean, pb: b.mean, proj: true, winner: pA >= 0.5 ? r.roster_id : other.roster_id });
      Object.assign(wkEntry(r.roster_id, w),     { opp: nameOf(other.roster_id), oppId: other.roster_id, p: pA });
      Object.assign(wkEntry(other.roster_id, w), { opp: nameOf(r.roster_id),     oppId: r.roster_id,     p: 1 - pA });
      [[r.roster_id, pA], [other.roster_id, 1 - pA]].forEach(([id, p]) => {
        total[id].exp += p; total[id].games++; if (p >= 0.5) total[id].likely++;
      });
      if (r.roster_id === mine.roster_id || other.roster_id === mine.roster_id) {
        const oppId = r.roster_id === mine.roster_id ? other.roster_id : r.roster_id;
        const oppRoster = rosters.find(x => x.roster_id === oppId);
        const u = (users || []).find(x => x.user_id === oppRoster?.owner_id);
        info.opp = u?.metadata?.team_name || u?.display_name || `Team ${oppId}`;
        info.pWin = r.roster_id === mine.roster_id ? pA : 1 - pA;
        info.oppMean = dist[oppId].mean;
        if (wkOverride) { info.myMean = wkOverride.myScore; info.oppMean = wkOverride.oppScore; info.fromWeekly = true; }
      }
    });
    if (median) {
      ids.forEach(id => {
        const d = dist[id], sd = Math.sqrt(d.sd * d.sd + (0.35 * avgSd) ** 2);
        const p = sd > 0 ? normalCdf((d.mean - medMean) / sd) : (d.mean > medMean ? 1 : 0);
        simGames.push([id, null, p, w]);
        total[id].exp += p; total[id].games++; if (p >= 0.5) total[id].likely++;
        wkEntry(id, w).pMed = p;
        if (id === mine.roster_id) info.pMed = p;
      });
    }
    ids.forEach(id => { total[id].pf += dist[id].mean; });
    weekFlags[w] = { est, live: weekLive, byeKnown: !!playing };
    weeks.push(info);
  }

  // Simulate the remaining games.
  const nPlayoff = ss.playoff_teams || 6;
  let made = 0;
  const seeds = [];
  const seedCnt = {}; ids.forEach(id => { seedCnt[id] = new Array(ids.length + 2).fill(0); });
  const pow2 = 2 ** Math.ceil(Math.log2(Math.max(2, nPlayoff)));
  const byes = pow2 - nPlayoff;          // 6 teams -> 2 byes, 7 -> 1, 4 or 8 -> none
  const divWinCnt = {}; ids.forEach(id => { divWinCnt[id] = 0; });
  const pairCnt = {}, oppCnt = {}, allOrders = [];
  _outlookRule = OUTLOOK_TIE_RULE[lid] || null;
  _outlookManual = OUTLOOK_MANUAL_ORDER[lid] || null;      // re-set here: other leagues may have run while this one awaited
  const manualOrder = _outlookManual;
  const pfProj = {}; ids.forEach(id => { pfProj[id] = total[id].pf; });
  // One simulated finish. forceLoseId: every game (and median game) of that team is a loss, which is
  // how the worst case below is run. Returns the playoff order (qualifiers first, seeded) and division winners.
  // pins: { gameIndex: 'a' | 'b' } fixes that game's winner ('a' = first team listed; a median game has only 'a' = win).
  const playSeason = (pins = {}) => {
    const wins = {}; ids.forEach(id => wins[id] = total[id].curW);
    const fut = {};                                   // head-to-head wins from the simulated games
    simGames.forEach(([a, b, pA], i) => {
      const aWon = pins[i] ? pins[i] === 'a' : Math.random() < pA;
      if (b == null) { if (aWon) wins[a]++; return; }
      if (aWon) { wins[a]++; fut[a + '|' + b] = (fut[a + '|' + b] || 0) + 1; }
      else      { wins[b]++; fut[b + '|' + a] = (fut[b + '|' + a] || 0) + 1; }
    });
    let order, winners = [];
    if (hasDiv) {
      // Division winners are guaranteed a spot; the remaining spots go to the best other records;
      // all qualifiers are seeded by overall record (tiebreak: head-to-head, then points for).
      const overall = outlookOrder(ids, wins, fut, h2hBase, pfProj);
      winners = divisions.map(d => outlookOrder(d.ids, wins, fut, h2hBase, pfProj)[0]);
      const wSet = new Set(winners);
      let spots = nPlayoff - wSet.size;
      const field = overall.filter(id => wSet.has(id) || (spots-- > 0));
      const fSet = new Set(field);
      order = [...field, ...overall.filter(id => !fSet.has(id))];
    } else {
      order = [...ids].sort((x, y) => (wins[y] - wins[x]) || (total[y].pf - total[x].pf));
    }
    return { wins, fut, order, winners };
  };
  const myId = mine.roster_id;
  // Your own games, with the pins for "lose out" / "win out".
  const myGameIdx = simGames.map((g, i) => (g[0] === myId || g[1] === myId) ? i : -1).filter(i => i >= 0);
  const pinsFor = win => Object.fromEntries(myGameIdx.map(i => [i, (simGames[i][0] === myId) === win ? 'a' : 'b']));
  for (let i = 0; i < OUTLOOK_SIMS; i++) {
    const { order, winners } = playSeason();
    winners.forEach(id => { divWinCnt[id]++; });
    const idx = order.indexOf(mine.roster_id);
    if (idx < nPlayoff) made++;
    seeds.push(idx + 1);
    allOrders.push(order.slice(0, nPlayoff));
    order.forEach((id, i) => { seedCnt[id][i + 1]++; });
    // First-round pairings: best remaining seed hosts the worst (3v6, 4v5 with two byes).
    for (let k = 0; byes + k < nPlayoff - 1 - k; k++) {
      const h = order[byes + k], l = order[nPlayoff - 1 - k];
      pairCnt[h + '|' + l] = (pairCnt[h + '|' + l] || 0) + 1;
      if (h === mine.roster_id) oppCnt[l] = (oppCnt[l] || 0) + 1;
      else if (l === mine.roster_id) oppCnt[h] = (oppCnt[h] || 0) + 1;
    }
  }

  // ── Worst case: you win nothing more ──
  // Same simulation with all of your remaining games forced to losses. Records, per rival, how often they
  // reach or pass your win total and how often they finish ahead of you after tiebreakers, plus which
  // combinations of rivals reaching your total decide it.
  let worst = null;
  const myGames = total[myId].games;
  if (myGames > 0) {
    const losePins = pinsFor(false);
    let wMade = 0, wDiv = 0;
    const wSeed = new Array(ids.length + 2).fill(0);
    const reach = {}, above = {}, tied = {}, ahead = {};
    ids.forEach(id => { reach[id] = above[id] = tied[id] = ahead[id] = 0; });
    const pat = new Map();                              // "ids that reach your wins" → { n, made }
    for (let i = 0; i < OUTLOOK_SIMS; i++) {
      const { wins, order, winners } = playSeason(losePins);
      const idx = order.indexOf(myId), mw = wins[myId], ok = idx < nPlayoff;
      if (ok) wMade++;
      if (winners.includes(myId)) wDiv++;
      wSeed[idx + 1]++;
      const reached = [];
      order.forEach((id, pos) => {
        if (id === myId) return;
        if (wins[id] >= mw) { reach[id]++; reached.push(id); }
        if (wins[id] > mw) above[id]++; else if (wins[id] === mw) tied[id]++;
        if (pos < idx) ahead[id]++;
      });
      const key = reached.sort((a, b) => a - b).join(',');
      const e = pat.get(key) || { n: 0, made: 0, ids: reached };
      e.n++; if (ok) e.made++;
      pat.set(key, e);
    }
    const N = OUTLOOK_SIMS, myW = total[myId].curW;
    const rivalIds = ids.filter(id => id !== myId && reach[id] / N >= 0.03)
      .sort((a, b) => (reach[b] - reach[a]) || (ahead[b] - ahead[a])).slice(0, 6);
    const rset = new Set(rivalIds);
    const meetWeeks = (a, b) => Object.values(teamWk[a] || {}).filter(x => x.oppId === b).map(x => x.w);
    const rivals = rivalIds.map(id => ({
      id, name: nameOf(id), user: userOf(id), curW: total[id].curW, curL: total[id].curL, games: total[id].games,
      need: Math.max(0, Math.ceil(myW - total[id].curW)),
      pReach: reach[id] / N, pAbove: above[id] / N, pTied: tied[id] / N, pAhead: ahead[id] / N,
      h2h: { w: h2hBase[myId]?.[id] || 0, l: h2hBase[id]?.[myId] || 0 },
      pfDiff: pfProj[myId] - pfProj[id],
      meets: rivalIds.filter(o => o !== id && o > id).map(o => ({ name: handleOf(o), weeks: meetWeeks(id, o) })).filter(m => m.weeks.length),
    }));
    // Collapse the patterns onto the main rivals so the table stays readable.
    const merged = new Map();
    pat.forEach(e => {
      const k = e.ids.filter(id => rset.has(id)).sort((a, b) => a - b).join(',');
      const m = merged.get(k) || { n: 0, made: 0, ids: e.ids.filter(id => rset.has(id)) };
      m.n += e.n; m.made += e.made; merged.set(k, m);
    });
    const scenarios = [...merged.values()].sort((a, b) => b.n - a.n).slice(0, 7)
      .map(m => ({ names: m.ids.map(handleOf), p: m.n / N, make: m.made / m.n }));
    let seedMode = 1; wSeed.forEach((c, s) => { if (c > wSeed[seedMode]) seedMode = s; });
    let madeSeedMode = null, best = -1;
    for (let s = 1; s <= nPlayoff; s++) if (wSeed[s] > best) { best = wSeed[s]; madeSeedMode = s; }
    worst = {
      prob: wMade / N, divWin: hasDiv ? wDiv / N : null, myW, myL: total[myId].curL + myGames, games: myGames,
      seedIfIn: wMade ? madeSeedMode : null, rivals, scenarios,
    };
  }
  const prob = made / OUTLOOK_SIMS;   // same figure as teams[mine].prob

  // Seed from the same simulations as the odds, so the two can never disagree: the median finish,
  // with the 10th-90th percentile as the range. Ranked by wins; points-for only breaks ties.
  // Every team gets the same treatment, then the league is ranked once so seeds are unique (1..N):
  // by median finish, then average finish. Your own pill uses this same ranking.
  const stat = {};
  ids.forEach(id => {
    const cnt = seedCnt[id], n = OUTLOOK_SIMS;
    let cum = 0, med = null, lo = null, hi = null, mean = 0, madeN = 0, byeN = 0;
    for (let s = 1; s <= ids.length; s++) {
      cum += cnt[s]; mean += s * cnt[s];
      if (s <= nPlayoff) madeN += cnt[s];
      if (s <= byes) byeN += cnt[s];
      if (lo == null && cum >= 0.1 * n) lo = s;
      if (med == null && cum >= 0.5 * n) med = s;
      if (hi == null && cum >= 0.9 * n) hi = s;
    }
    stat[id] = { med, lo, hi, mean: mean / n, prob: madeN / n, byeProb: byes > 0 ? byeN / n : 0 };
  });
  // Displayed seed: ranked on projected WHOLE wins (a partial win can't happen), with the real tiebreakers
  // (head-to-head, then points for); in divisional leagues division winners are guaranteed a spot first.
  // Playoff odds and ranges still come from the simulations.
  const pw = {}; ids.forEach(id => { pw[id] = Math.round(total[id].curW + total[id].exp); });
  // Remaining head-to-head meetings between the tied teams count too: the favourite in each is assumed to win it.
  const projFut = {};
  ids.forEach(a => Object.values(teamWk[a] || {}).forEach(x => { if (x.oppId != null && x.p != null && x.p > 0.5) projFut[a + '|' + x.oppId] = (projFut[a + '|' + x.oppId] || 0) + 1; }));
  const h2hProj = {}; ids.forEach(a => { h2hProj[a] = {}; ids.forEach(b => { if (a !== b) h2hProj[a][b] = (h2hBase[a][b] || 0) + (projFut[a + '|' + b] || 0); }); });
  const projOverall = outlookOrder(ids, pw, projFut, h2hBase, pfProj);
  let ranked = projOverall;
  if (hasDiv) {
    const wSet = new Set(divisions.map(d => outlookOrder(d.ids, pw, projFut, h2hBase, pfProj)[0]));
    let spots = nPlayoff - wSet.size;
    const field = projOverall.filter(id => wSet.has(id) || (spots-- > 0));
    const fSet = new Set(field);
    ranked = [...field, ...projOverall.filter(id => !fSet.has(id))];
  }
  const seedOf = {}; ranked.forEach((id, i) => { seedOf[id] = i + 1; });
  // Today's standings with the tiebreakers applied, for the division leaders and "who holds the H2H" notes.
  const curWins = {}, pfNow = {};
  ids.forEach(id => { curWins[id] = total[id].curW; pfNow[id] = rec(rosters.find(r => r.roster_id === id)).pf; });
  const divRank = {}, divName = {};
  const divInfo = divisions.map(d => {
    const ord = outlookOrder(d.ids, curWins, {}, h2hBase, pfNow);
    ord.forEach((id, i) => { divRank[id] = i + 1; divName[id] = d.name; });
    return { n: d.n, name: d.name, order: ord };
  });
  const tie = {};                          // id → how a record tie with the neighbour above/below is being broken
  if (hasDiv) {
    const cur = outlookOrder(ids, curWins, {}, h2hBase, pfNow);
    for (let i = 1; i < cur.length; i++) {
      const a = cur[i - 1], b = cur[i];
      if (curWins[a] !== curWins[b]) continue;
      const wa = h2hBase[a][b] || 0, wb = h2hBase[b][a] || 0;
      const how = wa > wb ? 'h2h' : (wa === wb && wa + wb > 0 ? 'split' : (wa === wb ? 'none' : 'h2h'));
      tie[a] = { vs: nameOf(b), state: wa > wb ? 'holds' : 'pf', how, w: wa, l: wb };
      tie[b] = { vs: nameOf(a), state: wa > wb ? 'trails' : 'pf', how, w: wb, l: wa };
    }
  }
  const teams = ranked.map(id => {
    const t = total[id], st = stat[id], wk = Object.values(teamWk[id] || {}).sort((a, b) => a.w - b.w);
    const pDiv = hasDiv ? divWinCnt[id] / OUTLOOK_SIMS : null;
    return {
      id, name: nameOf(id), user: userOf(id), mine: id === mine.roster_id, seed: seedOf[id], seedLo: st.lo, seedHi: st.hi,
      prob: st.prob, byeProb: st.byeProb, cur: { w: t.curW, l: t.curL }, likely: t.likely, games: t.games,
      exp: Math.round(t.exp * 100) / 100,
      finalW: t.curW + t.exp, finalL: t.curL + (t.games - t.exp), weeks: wk,
      divName: divName[id] || null, divRank: divRank[id] || null, pDiv,
      pWild: hasDiv ? Math.max(0, st.prob - pDiv) : null, tie: tie[id] || null,
    };
  });
  const seed = seedOf[mine.roster_id], seedLo = stat[mine.roster_id].lo, seedHi = stat[mine.roster_id].hi;
  const byeProb = stat[mine.roster_id].byeProb;
  const me = total[mine.roster_id];
  const gamesLeft = me.games;
  // First-round win odds: first playoff week's projections under THIS league's scoring, best lineup per team
  // (byes and injuries applied), same normal model as the regular-season games.
  const pwk = Number(lg.settings?.playoff_week_start) || (OUTLOOK_END_WEEK + 1);
  const nRounds = Math.max(1, Math.ceil(Math.log2(Math.max(2, nPlayoff))));
  const champWk = pwk + nRounds - 1;
  const rosteredAll = new Set(rosters.flatMap(r => r.players || []));
  const dW = {}; let est15 = false; let optRaw = null;
  for (let w = pwk; w <= champWk; w++) {
    const d = dW[w] = {};
    try {
      let pj = adjustProjectionsForLeague(lg, await fetchWeekProjections(season, w, scoringKey, lg)) || {};
      if (Object.keys(pj).length < 100) { pj = lastKnown; est15 = true; }
      let sc = null; try { sc = await fetchWeekKickoffs(w, season); } catch(_) {}
      const pl = sc?.map && Object.keys(sc.map).length ? new Set(Object.keys(sc.map)) : null;
          if (Object.keys(pj).length) rosters.forEach(r => {
        const st = outlookBestLineup(r.players, rp, pj, false, { excl: new Set(r.taxi || []), playing: pl, ref: lastKnown, week: w, startWk: firstWk, baseline });
        // An empty K or DEF slot is assumed filled by the best free agent (picked up in time), as in the weekly view.
        ['K', 'DEF'].forEach(pos => {
          if (!(rp || []).includes(pos) || st.some(p => p.pos === pos)) return;
          let best = null;
          Object.keys(pj).forEach(pid => {
            if (rosteredAll.has(pid) || _sleeperRawPlayers?.[pid]?.position !== pos) return;
            const team = lockTeamOfPid(pid); if (pl && team && !pl.has(team)) return;
            if (!best || pj[pid] > best.proj) best = { pid, pos, proj: pj[pid], fa: true };
          });
          if (best) st.push(best);
        });
        d[r.roster_id] = outlookDist(st, w);
        if (r.roster_id === mine.roster_id) whyRaw[w] = { pts: Object.fromEntries((r.players || []).map(pid => [pid, pj[pid]])), start: new Set(st.map(p => p.pid)), slot: slotMap(st), byeAll: st.byeAll || [], irAll: st.irAll || [], total: st.reduce((a, p) => a + p.proj, 0), opp: sc?.opp || {}, est: w === pwk ? est15 : true };
        // Labelled lineup for the head-to-head view: positional slots first, anything beyond them is a flex.
        const cap = {}; (rp || []).forEach(x => { cap[x] = (cap[x] || 0) + 1; });
        const used = {}, ord = { QB: 0, RB: 1, WR: 2, TE: 3, FLEX: 4, K: 5, DEF: 6 };
        d[r.roster_id].lineup = st.map(p => {
          used[p.pos] = (used[p.pos] || 0) + 1;
          const slot = used[p.pos] <= (cap[p.pos] || 0) ? p.pos : 'FLEX';
          const nt = p.pos === 'DEF' ? p.pid : lockTeamOfPid(p.pid); return { slot, pos: p.pos, name: (sleeperFullName(p.pid, sleeperById[p.pid]) || p.pid) + (p.fa ? ' (waiver)' : ''), proj: p.proj, team: nt || '', opp: (sc?.opp && nt && sc.opp[nt]) || null };
        }).sort((a, b) => (ord[a.slot] - ord[b.slot]) || (b.proj - a.proj));
        if (r.roster_id === mine.roster_id && w === Math.max(pwk, firstWk)) {
          try {
            const lopts = { excl: new Set(r.taxi || []), playing: pl, ref: lastKnown, week: w, startWk: firstWk, baseline };
            const tot = L => L.reduce((a, p) => a + p.proj, 0);
            const raw0 = outlookBestLineup(r.players, rp, pj, false, lopts), rawIds = new Set(raw0.map(p => p.pid)), rawTot = tot(raw0);
            const myDef = st.find(p => p.pos === 'DEF'), myQb = st.filter(p => p.pos === 'QB');
            const by = { QB: [], SK: [], DEF: [] };
            Object.keys(pj).forEach(pid => {
              if (rosteredAll.has(pid) || !(pj[pid] > 0)) return;
              const pos = _sleeperRawPlayers?.[pid]?.position;
              if (pos === 'QB') by.QB.push(pid); else if (pos === 'RB' || pos === 'WR' || pos === 'TE') by.SK.push(pid); else if (pos === 'DEF') by.DEF.push(pid);
            });
            const top = (a, n) => a.sort((x, y) => pj[y] - pj[x]).slice(0, n);
            const mk = (pid, pos, gain, rep) => { const team = pos === 'DEF' ? pid : lockTeamOfPid(pid);
              return { pid, pos, name: sleeperFullName(pid, sleeperById[pid]) || pid, team: team || '', opp: (sc?.opp && team && sc.opp[team]) || null, proj: pj[pid], gain, replaces: rep }; };
            const rows = [];
            top(by.SK, 14).forEach(pid => {
              const ns = outlookBestLineup([...r.players, pid], rp, pj, false, lopts);
              if (!ns.some(p => p.pid === pid)) return;
              const g = tot(ns) - rawTot, ids = new Set(ns.map(p => p.pid));
              const out = raw0.find(p => !ids.has(p.pid));
              if (g > 0.05) rows.push(mk(pid, _sleeperRawPlayers[pid].position, g, out ? (sleeperFullName(out.pid, sleeperById[out.pid]) || out.pid) : null));
            });
            const defs = top(by.DEF, 3).map(pid => mk(pid, 'DEF', myDef ? pj[pid] - myDef.proj : null, myDef ? (sleeperFullName(myDef.pid, sleeperById[myDef.pid]) || myDef.pid) + (myDef.fa ? ' (assumed waiver pickup)' : '') : null));
            const qbs = top(by.QB, 2).map(pid => {
              const ns = outlookBestLineup([...r.players, pid], rp, pj, false, lopts);
              const starts = ns.some(p => p.pid === pid), out = raw0.find(p => !new Set(ns.map(q => q.pid)).has(p.pid));
              return mk(pid, 'QB', starts ? tot(ns) - rawTot : null, starts && out ? (sleeperFullName(out.pid, sleeperById[out.pid]) || out.pid) : null);
            });
            optRaw = { wk: w, skill: rows.sort((a, b) => b.gain - a.gain).slice(0, 6), defs, qbs, myQb: myQb.map(p => ({ name: sleeperFullName(p.pid, sleeperById[p.pid]) || p.pid, proj: p.proj })), myDef: myDef ? { name: sleeperFullName(myDef.pid, sleeperById[myDef.pid]) || myDef.pid, proj: myDef.proj, fa: !!myDef.fa } : null };
          } catch (_) {}
        }
      });

    } catch(_) {}
  }
  const d15 = dW[pwk] || {};
  const winP = (a, b) => {
    const x = d15[a], y = d15[b]; if (!x || !y) return null;
    const sd = Math.sqrt(x.sd * x.sd + y.sd * y.sd);
    return sd > 0 ? normalCdf((x.mean - y.mean) / sd) : 0.5;
  };
  // ── Playoffs through the championship week: each simulated regular-season finish is played out round by
  // round (fixed bracket: 1 v 8, 4 v 5, 2 v 7, 3 v 6; byes where seeds are missing) using that week's projected
  // lineups. Weeks without published projections reuse the first playoff week's.
  const winPW = (w, a, b) => {
    const D = (dW[w] && dW[w][a] && dW[w][b]) ? dW[w] : d15, x = D[a], y = D[b]; if (!x || !y) return 0.5;
    const sd = Math.sqrt(x.sd * x.sd + y.sd * y.sd);
    return sd > 0 ? normalCdf((x.mean - y.mean) / sd) : 0.5;
  };
  let bracket = [1]; while (bracket.length < 2 ** nRounds) { const n = bracket.length * 2; bracket = bracket.flatMap(x => [x, n + 1 - x]); }
  const adv = {}, finalCnt = {}; ids.forEach(id => { adv[id] = new Array(nRounds).fill(0); });
  const mid = mine.roster_id, myR = Array.from({ length: nRounds }, () => ({ play: 0, bye: 0, opp: {} }));
  allOrders.forEach(ord => {
    let cur = bracket.map(sd => ord[sd - 1] ?? null);
    for (let r = 0; r < nRounds; r++) {
      const nxt = [];
      for (let i = 0; i < cur.length; i += 2) {
        const a = cur[i], b = cur[i + 1]; let win;
        if (a === mid || b === mid) {                       // your path: a game, or a bye
          if (a == null || b == null) myR[r].bye++;
          else { myR[r].play++; const o2 = a === mid ? b : a; myR[r].opp[o2] = (myR[r].opp[o2] || 0) + 1; }
        }
        if (a == null) win = b; else if (b == null) win = a;
        else {
          win = Math.random() < winPW(pwk + r, a, b) ? a : b;
          if (r === nRounds - 1) { const k = Math.min(a, b) + '|' + Math.max(a, b); finalCnt[k] = (finalCnt[k] || 0) + 1; }
        }
        if (win != null) adv[win][r]++;
        nxt.push(win);
      }
      cur = nxt;
    }
  });
  const N3 = allOrders.length || 1;
  // Your playoff path, round by round: the opponent you most often meet GIVEN that you are in that game (so week 16 assumes
  // you won week 15, week 17 assumes you won week 16), your win chance against him, and how often you are there at all.
  let po = myR.map((x, r) => {
    const top = Object.entries(x.opp).sort((p, q) => q[1] - p[1])[0], oid = top ? +top[0] : null, w = pwk + r;
    return { w, pPlay: x.play / N3, pBye: x.bye / N3, oppId: oid, opp: oid != null ? nameOf(oid) : null, pOpp: top ? top[1] / x.play : 0,
      pWin: oid != null ? winPW(w, mid, oid) : null,
      myLU: (dW[w]?.[mid] || d15[mid])?.lineup, theirLU: oid != null ? (dW[w]?.[oid] || d15[oid])?.lineup : null,
      myMean: (dW[w]?.[mid] || d15[mid])?.mean, oppMean: oid != null ? (dW[w]?.[oid] || d15[oid])?.mean : null,
      sd: oid != null ? Math.sqrt(((dW[w]?.[mid] || d15[mid])?.sd || 0) ** 2 + ((dW[w]?.[oid] || d15[oid])?.sd || 0) ** 2) : 0 };
  });
  // "Why" table: each of your players week by week: projection, opponent, and whether he starts, sits, is on bye or out.
  const why = (() => {
    const weeks = Object.keys(whyRaw).map(Number).sort((a, b) => a - b);
    if (!weeks.length) return null;
    const POS = { QB: 0, RB: 1, WR: 2, TE: 3 }, rows = [];
    (mine.players || []).forEach(pid => {
      const pos = _sleeperRawPlayers?.[pid]?.position; if (!(pos in POS)) return;
      const cells = {}; let best = 0, show = false;
      weeks.forEach(w => {
        const R = whyRaw[w], raw = R.pts[pid], base = baseline[pid] || lastKnown[pid] || 0;
        const v = raw != null && raw > 0 ? raw : base;
        const st = R.start.has(pid) ? 'start' : R.irAll.includes(pid) ? 'out' : R.byeAll.includes(pid) ? 'bye' : 'bench';
        cells[w] = { v: Math.round(v * 10) / 10, st, opp: R.opp[lockTeamOfPid(pid)] || null, slot: null };
        best = Math.max(best, v); cells[w].slot = R.slot[pid] || null;
      });
      rows.push({ pid, pos, name: sleeperFullName(pid, sleeperById[pid]) || pid, team: lockTeamOfPid(pid), best, cells });
    });
    rows.sort((a, b) => POS[a.pos] - POS[b.pos] || b.best - a.best);
    const notes = {};                                  // what changed since the previous column
    weeks.forEach((w, i) => {
      if (!i) return;
      const back = [], gone = [];
      rows.forEach(r => {
        const a = r.cells[weeks[i - 1]].st, b = r.cells[w].st, last = r.name.split(' ').slice(-1)[0];
        if ((a === 'out' || a === 'bye') && b !== 'out' && b !== 'bye') back.push(last);
        if ((b === 'out' || b === 'bye') && a !== 'out' && a !== 'bye') gone.push(last);
      });
      notes[w] = [back.length ? 'back: ' + back.join(', ') : '', gone.length ? 'out/bye: ' + gone.join(', ') : ''].filter(Boolean).join(' · ');
    });
    return { weeks, rows, total: Object.fromEntries(weeks.map(w => [w, Math.round(whyRaw[w].total * 10) / 10])), notes, est: Object.fromEntries(weeks.map(w => [w, !!whyRaw[w].est])) };
  })();
  let title = {
    pwk, champWk, rounds: nRounds,
    teams: ids.map(id => ({ id, name: nameOf(id), user: userOf(id), mine: id === mine.roster_id, made: stat[id].prob,
      inFinal: nRounds > 1 ? adv[id][nRounds - 2] / N3 : stat[id].prob, champ: adv[id][nRounds - 1] / N3,
      rounds: adv[id].map(c => c / N3) })).sort((a, b) => b.champ - a.champ),
    finals: Object.entries(finalCnt).map(([k, n]) => { const [a, b] = k.split('|').map(Number); return { a, b, p: n / N3 }; }).sort((x, y) => y.p - x.p).slice(0, 4),
  };
  // ── Real bracket: once the playoffs are underway, the actual matchups replace the seed-based projection ──
  let bracketStatus = null;
  try {
    if (pwk && firstWk >= pwk) {
      const br = await completeBracket(lid, pwk, await fetchPlayoffBrackets(lid), firstWk);
      bracketStatus = poStatusFor(lg, { myRosterId: mine.roster_id, rosters, users }, firstWk, br);
      const path = br.w.filter(m => m.p == null || m.p === 1);
      if (path.length && path.some(m => m.r === 1 && m.w != null) && firstWk > pwk) {
        const NS = 3000, byM = Object.fromEntries(path.map(m => [m.m, m]));
        const inBr = new Set(); br.w.forEach(m => { if (m.t1 != null) inBr.add(m.t1); if (m.t2 != null) inBr.add(m.t2); });
        const champ = {}, fin = {}, myPlay = {}, myOpp = {};
        const order = path.slice().sort((a, b) => a.r - b.r || a.m - b.m), finalM = path.find(m => m.p === 1);
        for (let i = 0; i < NS; i++) {
          const res = {};
          const team = (slot, from) => slot != null ? slot : (from ? (from.w != null ? res[from.w]?.w : res[from.l]?.l) ?? null : null);
          order.forEach(m => {
            const a = team(m.t1, m.t1_from), b = team(m.t2, m.t2_from);
            let w = null, l = null;
            if (m.w != null) { w = m.w; l = m.l; }
            else if (a != null && b != null) { w = Math.random() < winPW(pwk + m.r - 1, a, b) ? a : b; l = w === a ? b : a; }
            res[m.m] = { w, l };
            if (a === mid || b === mid) { const o2 = a === mid ? b : a; myPlay[m.r] = (myPlay[m.r] || 0) + 1; if (o2 != null) (myOpp[m.r] ||= {})[o2] = (myOpp[m.r][o2] || 0) + 1; }
            if (m === finalM) { if (a != null) fin[a] = (fin[a] || 0) + 1; if (b != null) fin[b] = (fin[b] || 0) + 1; if (w != null) champ[w] = (champ[w] || 0) + 1; }
          });
        }
        title = { ...title, live: true,
          teams: ids.map(id => ({ id, name: nameOf(id), user: userOf(id), mine: id === mid, made: inBr.has(id) ? 1 : 0, inFinal: (fin[id] || 0) / NS, champ: (champ[id] || 0) / NS, rounds: [] }))
            .sort((a, b) => b.champ - a.champ) };
        po = Array.from({ length: nRounds }, (_, r) => {
          const rr = r + 1, w = pwk + r, opps = myOpp[rr] || {}, top = Object.entries(opps).sort((p, q) => q[1] - p[1])[0], oid = top ? +top[0] : null;
          const played = myPlay[rr] || 0;
          return { w, pPlay: played / NS, pBye: 0, oppId: oid, opp: oid != null ? nameOf(oid) : null, pOpp: top && played ? top[1] / played : 0,
            pWin: oid != null ? winPW(w, mid, oid) : null,
            myLU: (dW[w]?.[mid] || d15[mid])?.lineup, theirLU: oid != null ? (dW[w]?.[oid] || d15[oid])?.lineup : null,
            myMean: (dW[w]?.[mid] || d15[mid])?.mean, oppMean: oid != null ? (dW[w]?.[oid] || d15[oid])?.mean : null,
            sd: oid != null ? Math.sqrt(((dW[w]?.[mid] || d15[mid])?.sd || 0) ** 2 + ((dW[w]?.[oid] || d15[oid])?.sd || 0) ** 2) : 0 };
        });
      }
    }
  } catch (_) {}
  return {
    startWk: firstWk, lockedWk,
    injured: (mine.players || []).filter(pid => (OUTLOOK_MISS[outlookStatus(pid)] || _retWeeks[pid] != null) && (baseline[pid] || lastKnown[pid] || 0) >= 5)
      .map(pid => ({ pid, name: sleeperFullName(pid, sleeperById[pid]) || pid, status: outlookStatus(pid), def: outlookDefaultRet(pid, startWk) })),
    teams, weekFlags, hasDiv, worst, h2h: hasDiv ? h2hProj : null, pf: pfProj, title, po, why, opt: optRaw, bracket: bracketStatus, manual: manualOrder, tieRule: OUTLOOK_TIE_RULE[lid] || null, nfl: (hasDiv && !median && divisions.length > 1 && nflGames.length) ? (() => { try { const r = outlookNflSeeding(ids, divisions, nflGames, nPlayoff, nameOf); r.nProj = nflGames.filter(g => g.proj).length; r.names = Object.fromEntries(ids.map(id => [id, nameOf(id)])); return r; } catch (e) { return null; } })() : null,
    r1: {
      wk: pwk, est: est15,
      // Projected bracket from the displayed seeds: best remaining seed plays the worst (3v6, 4v5 with two byes).
      proj: (() => { const out = []; for (let k = 0; byes + k < nPlayoff - 1 - k; k++) out.push({ h: ranked[byes + k], l: ranked[nPlayoff - 1 - k], hs: byes + k + 1, ls: nPlayoff - k }); return out; })()
        .map(x => ({ ...x, p: (pairCnt[x.h + '|' + x.l] || 0) / OUTLOOK_SIMS, win: winP(x.h, x.l), hm: d15[x.h]?.mean, lm: d15[x.l]?.mean })),
      opps: (() => {
        const all = Object.entries(oppCnt).map(([id, n]) => ({ id: +id, p: n / OUTLOOK_SIMS })).sort((a, b) => b.p - a.p);
        const pr = (() => { for (let k = 0; byes + k < nPlayoff - 1 - k; k++) { const h = ranked[byes + k], l = ranked[nPlayoff - 1 - k]; if (h === mine.roster_id) return l; if (l === mine.roster_id) return h; } return null; })();
        const list = pr != null ? [{ id: pr, p: oppCnt[pr] ? oppCnt[pr] / OUTLOOK_SIMS : 0, projected: true }, ...all.filter(x => x.id !== pr)] : all;
        return list.slice(0, 5).map((x, i) => ({ ...x, sd: Math.sqrt((d15[mine.roster_id]?.sd || 0) ** 2 + (d15[x.id]?.sd || 0) ** 2), win: winP(mine.roster_id, x.id), me: d15[mine.roster_id]?.mean, them: d15[x.id]?.mean,
          ...(i < 2 ? { myLU: d15[mine.roster_id]?.lineup, theirLU: d15[x.id]?.lineup } : {}) }));
      })(),
      pairs: Object.entries(pairCnt).map(([k, n]) => { const [h, l] = k.split('|').map(Number); return { h, l, p: n / OUTLOOK_SIMS, win: winP(h, l), hm: d15[h]?.mean, lm: d15[l]?.mean }; })
        .sort((a, b) => b.p - a.p).slice(0, 8),
    },
    divisions: divInfo.map(d => ({ name: d.name, order: d.order.map(id => ({ id, name: nameOf(id) })) })),
    at: Date.now(), startWk: firstWk, lockedWk, median, bestBall, nTeams: ids.length, nPlayoff, prob, tier: outlookTier(seed, prob, nPlayoff),
    cur: { w: me.curW, l: me.curL }, likely: me.likely, exp: me.exp, gamesLeft,
    // Whole-number projected record: current wins + expected wins, rounded (.5 and up rounds up).
    projW: Math.round(me.curW + me.exp), projL: Math.round(me.curW + me.curL + gamesLeft) - Math.round(me.curW + me.exp),
    live: weeks.some(x => x.live),
    seed, seedLo, seedHi, byes, byeProb, weeks, anyEst: weeks.some(x => x.est), noGames: !weeks.length,
  };
}

function ensureOutlook(lg) {
  const lid = lg.league_id, hit = _outlookCache[lid];
  if (_outlookPending[lid]) return hit || null;
  if (hit && Date.now() - hit.at < (hit.live ? 5 * 60 * 1000 : OUTLOOK_TTL_MS)) return hit;   // games in progress: 5 min
  _outlookPending[lid] = true;
  computeOutlook(lg)
    .then(res => { _outlookCache[lid] = { at: Date.now(), ...res }; })
    .catch(e => { console.error('[Outlook]', lg.name, e); _outlookCache[lid] = { at: Date.now(), skip: 'Could not load' }; })
    .finally(() => {
      delete _outlookPending[lid]; rebuildSummaryBar('ls'); rebuildSummaryBar('ws');
      if (ldBoardMode === 'race' && leagueMeta?.league_id === lid) renderLeagueDetail();   // race view open: refresh it
    });
  return hit || null;
}

// While games are in progress, keep the outlook current without a manual sync: each minute, any league
// whose cached outlook is live and older than 5 minutes is recomputed from fresh Sleeper data.
setInterval(() => {
  if (document.hidden) return;
  if (!Object.values(_outlookCache).some(o => o && o.live)) return;
  (leagueList || []).forEach(lg => ensureOutlook(lg));
}, 60 * 1000);

function toggleOutlook(lid, ev) {
  ev?.stopPropagation();
  if (outlookExpanded.has(lid)) outlookExpanded.delete(lid); else outlookExpanded.add(lid);
  rebuildSummaryBar('ls'); rebuildSummaryBar('ws');
}

function ordinalSeed(n) { return '#' + n; }
const fmtRec = (w, l) => `${Number.isInteger(w) ? w : w.toFixed(1)}-${Number.isInteger(l) ? l : l.toFixed(1)}`;

// Win probability → dark red … amber … dark green. Below 20% is full red, above 80% full green.
function winProbHue(p) { return Math.round(120 * Math.min(1, Math.max(0, (p - 0.2) / 0.6))); }
function winProbBox(p, top, sub, tip) {
  if (p == null) return `<span class="po-box none" title="${escHtml(tip || '')}"><b>—</b><i>${sub}</i></span>`;
  const h = winProbHue(p);
  return `<span class="po-box" style="background:hsl(${h},55%,22%);border-color:hsl(${h},60%,36%);color:hsl(${h},75%,82%)" title="${escHtml(tip || '')}">`
       + `<b>${top}</b><i>${sub}</i></span>`;
}

function outlookPctText(prob) { return prob >= 0.995 ? '99%+' : prob < 0.005 ? '<1%' : Math.round(prob * 100) + '%'; }

// Column 1: overall status — tier chip with playoff odds, then projected record and seed.
function buildOutlookStatusCell(lg) {
  const o = _outlookCache[lg.league_id];
  if (!o) return `<td class="sb-loading">Projecting…</td>`;
  if (o.skip) return `<td class="sb-loading" title="${escHtml(o.skip)}">—</td>`;
  if (o.bracket && !o.bracket.none) {                       // playoffs are underway: show where you are in the bracket
    const b = o.bracket, col = b.group === 'win' ? '#e6b422' : b.group === 'con' ? '#60a5fa' : b.group === 'loser' ? '#a78bfa' : '#64748b';
    const cur = (o.po || []).find(p => p.w === o.startWk);
    const winTxt = b.group === 'win' && cur && cur.pWin != null && cur.pPlay > 0.95 ? ` · <b style="color:#cbd5e1">${Math.round(cur.pWin * 100)}%</b> to win` : '';
    return `<td class="po-status"><span class="po-chip" style="color:${col};border-color:${col}88;background:${col}1f;font-weight:800">${escHtml(b.label)}</span>
      <div class="po-sub">${escHtml(b.detail)}${winTxt}<br><span style="color:#64748b">${escHtml(({ win: 'Winners bracket', con: 'Consolation game', loser: "Loser's bracket", out: 'Not playing for the title' })[b.group] || '')} · week ${o.startWk}</span></div></td>`;
  }
  const rec = o.noGames ? `final ${fmtRec(o.cur.w, o.cur.l)}` : `proj ${fmtRec(o.projW, o.projL)}`;
  const range = `#${o.seed}`;
  const rangeTip = o.seedLo === o.seedHi ? '' : ` Likely range: #${o.seedLo} to #${o.seedHi}.`;
  const hasBye = o.byes > 0 && o.seed <= o.byes;
  const byePill = hasBye ? `<span class="po-bye" title="Projected top-${o.byes} seed: first-round bye (week 15 off)">★ BYE</span>` : '';
  const byeOdds = o.byes > 0 && o.byeProb >= 0.05
    ? ` · <span style="color:#e6b422">${outlookPctText(o.byeProb)} bye</span>` : '';
  return `<td class="po-status" title="Updated ${new Date(o.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${o.live ? ' · games in progress, refreshes every 5 minutes' : ''}"><span class="po-chip${hasBye ? ' po-gold' : ''}" style="color:${o.tier.color};border-color:${o.tier.color};background:#0d1117"
      title="Status comes from projected seed (top ${Math.ceil(o.nPlayoff / 2)} = Contender, rest of the top ${o.nPlayoff} = In the mix); outside the playoffs it comes from the odds.${rangeTip}">${o.tier.label} · seed ${range}${byePill}</span>
    <div class="po-sub"><b style="color:#cbd5e1">${outlookPctText(o.prob)}</b> to make playoffs (top ${o.nPlayoff}/${o.nTeams})${byeOdds} · ${rec}</div></td>`;
}

// Column 2: one equal-width box per remaining week.
function buildOutlookCell(lg) {
  const o = _outlookCache[lg.league_id];
  if (!o) return `<td class="sb-loading">Projecting…</td>`;
  if (o.skip) return `<td class="sb-loading" title="${escHtml(o.skip)}">—</td>`;
  const regBox = x => {
    const lines = [];
    lines.push(x.opp ? `Week ${x.w}: ${Math.round((x.pWin ?? 0) * 100)}% to beat ${x.opp}` : `Week ${x.w}: no opponent`);
    if (x.oppMean != null) lines.push(`Projected ${x.myMean.toFixed(0)} to ${x.oppMean.toFixed(0)}`);
    if (o.median && x.pMed != null) lines.push(`${Math.round(x.pMed * 100)}% to beat the league median`);
    if (x.byeOut?.length) lines.push('On bye: ' + x.byeOut.slice(0, 6).join(', '));
    if (x.irOut?.length)  lines.push('On IR (not counted): ' + x.irOut.slice(0, 6).join(', '));
    if (!x.byeKnown) lines.push('NFL schedule unavailable, byes not applied');
    if (x.est) lines.push('Projections for this week are not published yet: latest known values used');
    const mark = (x.est || !x.byeKnown) ? '*' : '';
    if (x.fromWeekly) lines.push('Same lineups and odds as the weekly Start/Sit view');
    if (x.live) lines.push('Live: players whose games have started count at their actual score so far');
    const top = x.pWin != null ? Math.round(x.pWin * 100) + '%' : '—';
    const sub = `Wk${x.w}${mark}${x.live ? ' ●' : ''}` + (o.median ? ` · ${x.pMed != null ? 'med ' + Math.round(x.pMed * 100) + '%' : 'med —'}` : '');
    return winProbBox(x.pWin, top, sub, lines.join('\n'));
  };
  // Rolling window: the next 3 weeks from the first unfinished one, regular season then playoff rounds, nothing past the title game.
  const mineT = (o.teams || []).find(t => t.mine), projBye = !!(mineT && o.byes > 0 && mineT.seed <= o.byes);
  const poBox = x => {
    const lab = `Wk${x.w}★`;
    if (x.pBye > 0.5 || (projBye && x.w === o.title?.pwk)) return winProbBox(null, '—', lab + ' bye', `Week ${x.w}: projected first-round bye (seed #${mineT?.seed}); you get one in ${outlookPctText(x.pBye)} of simulations`);
    if (x.pPlay < 0.05 || x.opp == null) return winProbBox(null, '—', lab, `Week ${x.w}: you reach this round in only ${outlookPctText(x.pPlay)} of simulations`);
    const first = x.w === o.title?.pwk;
    const lines = [`Week ${x.w} (playoffs): ${Math.round(x.pWin * 100)}% to beat ${x.opp}`,
      first ? `Most likely opponent from the projected seeds (${outlookPctText(x.pOpp)} of simulations where you play)`
            : `Assumes you advance: most likely opponent in that round (${outlookPctText(x.pOpp)})`,
      `${outlookPctText(x.pPlay)} chance you are in this game`];
    if (x.myMean != null && x.oppMean != null) lines.push(`Projected ${x.myMean.toFixed(0)} to ${x.oppMean.toFixed(0)}`);
    return winProbBox(x.pWin, Math.round(x.pWin * 100) + '%', lab, lines.join('\n')).replace('class="po-box"', 'class="po-box po-elim"');
  };
  const items = [...o.weeks.map(x => ({ w: x.w, html: regBox(x) })),
                 ...(o.po || []).filter(x => x.w >= o.startWk).map(x => ({ w: x.w, html: poBox(x) }))]
    .sort((p, q) => p.w - q.w).slice(0, 3);
  const boxes = items.map(x => x.html).join('');
  const note = o.noGames || !o.weeks.length ? '' : `<div class="po-sub">likely W ${o.likely}/${o.gamesLeft} · exp ${o.exp.toFixed(1)}${o.median ? ' · each week = 2 games' : ''}</div>`;
  return `<td class="po-cell"><div class="po-boxes">${boxes || '<span class="sb-loading">No games left</span>'}</div>${note}</td>`;
}

// Championship column: the big picture through the title game, from the same 3,000 simulated seasons.
function buildTitleCell(lg) {
  const o = _outlookCache[lg.league_id];
  if (!o) return `<td class="sb-loading">Projecting…</td>`;
  if (o.skip || !o.title) return `<td class="sb-loading">—</td>`;
  const t = o.title, me = t.teams.find(x => x.mine), fav = t.teams[0];
  const h = winProbHue(Math.min(1, (me?.champ || 0) * 3));        // 33%+ title odds reads as green
  const tip = `Playoffs run weeks ${t.pwk}–${t.champWk} (${t.rounds} round${t.rounds > 1 ? 's' : ''}). Title odds are from the same simulations as the seed, played out with each week's projected lineups.`;
  return `<td class="po-status" title="${escHtml(tip)}"><span class="po-chip" style="color:hsl(${h},75%,72%);border-color:hsl(${h},60%,36%);background:#0d1117">🏆 ${outlookPctText(me?.champ || 0)} title</span>
    <div class="po-sub">${outlookPctText(me?.inFinal || 0)} reach the final · fav: <b style="color:#cbd5e1">${escHtml(fav.mine ? 'you' : fav.name)}</b> ${outlookPctText(fav.champ)}</div></td>`;
}

function buildOutlookDetailRow() { return ''; }

// Seed sort: same projected seed -> alphabetical (the table's name tiebreak). Top-2 seeds form one
// group; inside it, leagues that actually carry a bye come first and no-bye leagues drop to the
// bottom, so the gold-ring run is unbroken. Every other seed sorts by itself.
function outlookSortKey(o) {
  if (o.seed <= 2) return (o.byes > 0 && o.seed <= o.byes ? 0 : 50) + o.seed;
  return o.seed * 100;
}

function rebuildSummaryBar(mode) {
  const barId = mode === 'ls' ? 'ls-summary-bar' : 'ws-summary-bar';
  const bar = document.getElementById(barId);
  if (!bar || !leagueList.length) return;

  const allSorted = [...leagueList].sort((a, b) => a.name.localeCompare(b.name));
  const visible = allSorted.filter(lg => !hiddenSummaryLeagues.has(lg.league_id));
  const hiddenCount = allSorted.length - visible.length;

  // Compute every cell's value once, so the sort and the rendering can never disagree.
  const built = visible.map(lg => {
    const data = mode === 'ws' ? allLeaguesCache[weeklyCacheKey(lg.league_id)]
                               : allLeaguesCache[lg.league_id];
    // Every cell is computed defensively: one league with odd data should degrade to
    // a blank cell, never take the table down with it.
    const guard = (what, fn, fallback) => {
      try { return fn(); }
      catch(e) { console.error(`[Summary] ${what} failed for ${lg.name}:`, e); return fallback; }
    };
    const issues = guard('issues', () => mode === 'ls' ? detectSeasonIssues(lg, data)
                                                       : detectWeeklyIssues(lg, data), []);
    const st     = guard('standing', () => mode === 'ls' ? myTierStanding(lg, data)
                                                         : myWeeklyStanding(lg, data), null);
    const h2h    = mode === 'ws' && data?.loaded
      ? guard('matchup', () => weeklyH2H(lg, data), null) : null;
    ensureOutlook(lg);
    const po = _outlookCache[lg.league_id] || null;
    return { lg, data, issues, st, h2h, po };
  });

  if (built.some(r => r.po?.bracket && !r.po.bracket.none) && summarySort[mode]?.key === 'league' && !localStorage.getItem('dr_bracket_sort_seen')) {
    summarySort[mode] = { key: 'status', dir: 1 };
    try { localStorage.setItem('dr_summary_sort', JSON.stringify(summarySort)); localStorage.setItem('dr_bracket_sort_seen', '1'); } catch(_) {}
  }
  const sortKey = summarySort[mode]?.key || 'league';
  const sortDir = summarySort[mode]?.dir || 1;
  const sortVal = r => sortKey === 'league'   ? r.lg.name.toLowerCase()
                     : sortKey === 'standing' ? (r.st?.rank ?? null)
                     : sortKey === 'h2h'      ? (r.h2h?.winPct ?? null)
                     : sortKey === 'odds'     ? (r.po && !r.po.skip ? r.po.prob : null)
                     : sortKey === 'outlook'  ? (r.po && !r.po.skip ? outlookSortKey(r.po) : null)
                     : sortKey === 'status'   ? (r.po && !r.po.skip ? (r.po.bracket && !r.po.bracket.none ? r.po.bracket.order : 20 + outlookSortKey(r.po) / 100) : null)
                     : sortKey === 'issues'   ? (r.issues ? r.issues.length : null)
                     : null;
  built.sort((a, b) => {
    const av = sortVal(a), bv = sortVal(b);
    // Unknowns always sink, whichever way the column is pointing — a league that is
    // still loading should never top an ascending win-probability sort.
    if (av == null && bv == null) return a.lg.name.localeCompare(b.lg.name);
    if (av == null) return 1;
    if (bv == null) return -1;
    const c = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
    return c * sortDir || a.lg.name.localeCompare(b.lg.name);
  });

  const nCols = mode === 'ws' ? 7 : 6;
  const rows = built.map(({ lg, data, issues, st, h2h }) => {
    const lid     = lg.league_id;
    const onClick = mode === 'ls' ? `scrollToLeagueCard('${lid}')` : `scrollToWeeklyCard('${lid}')`;
    const kd      = buildKDefFlags(lg);
    const standingCell = buildStandingCell(st);
    let issueCell;
    if (issues === null) {
      issueCell = `<td class="sb-loading">Loading…</td>`;
    } else if (issues.length === 0) {
      issueCell = `<td class="sb-ok">✓</td>`;
    } else {
      // Group "better X on waivers" into one compact line
      const waiverIssues = issues.filter(i => i.startsWith('better ') && i.endsWith(' on waivers'));
      const otherIssues  = issues.filter(i => !waiverIssues.includes(i));
      const waiverParts  = waiverIssues.map(i => i.replace('better ','').replace(' on waivers',''));
      const waiverLine   = waiverParts.length ? [`waivers: ${waiverParts.join(', ')}`] : [];
      const allLines     = [...otherIssues, ...waiverLine];
      issueCell = `<td class="sb-issue">${allLines.map(i => `⚠ ${i}`).join('<br>')}</td>`;
    }
    const h2hCell = mode === 'ws' ? buildH2HCell(h2h, !!data?.loaded) : '';
    return `<tr class="sb-row" onclick="${onClick}">
      <td><span class="sb-league-name" title="${escHtml(lg.name)}">${escHtml(lg.name)}</span>${kd ? `<span style="margin-left:5px">${kd}</span>` : ''}<button class="sb-hide-btn" onclick="toggleSummaryLeague('${lid}',event)" title="Hide from summary">×</button></td>
      ${standingCell}
      ${h2hCell}
      ${buildOutlookStatusCell(lg)}
      ${buildOutlookCell(lg)}
      ${buildTitleCell(lg)}
      ${issueCell}
    </tr>${buildOutlookDetailRow(lg, nCols)}`;
  }).join('');

  const showAllFooter = hiddenCount > 0
    ? `<div class="sb-show-all" onclick="hiddenSummaryLeagues.clear();localStorage.removeItem('dr_hidden_summary');rebuildSummaryBar('ls');rebuildSummaryBar('ws')">Show ${hiddenCount} hidden league${hiddenCount>1?'s':''}</div>`
    : '';
  const th = (key, label, tip) => {
    const on = sortKey === key;
    const arrow = on ? (sortDir > 0 ? '▲' : '▼') : '⇅';
    return `<th class="sb-th${on ? ' sorted' : ''}" onclick="setSummarySort('${mode}','${key}')" `
         + `title="${escHtml(tip)}">${label}<span class="sb-arrow">${arrow}</span></th>`;
  };
  bar.innerHTML = `<div class="summary-bar"><table>
    <thead><tr>
      ${th('league', 'League', 'Sort by league name')}
      ${th('standing', mode === 'ls' ? 'My roster' : 'My lineup',
           mode === 'ls' ? 'Sort by roster rank — best first' : 'Sort by lineup rank — best first')}
      ${mode === 'ws' ? th('h2h', "This week's matchup",
           'Sort by win probability — worst matchups first, so the ones worth working on come to the top') : ''}
      <th class="sb-th" title="Sort the playoff outlook by projected seed (best first) or by odds of making the playoffs (highest first)">Playoff outlook
        <span class="sb-sortlink${sortKey === 'outlook' ? ' on' : ''}" onclick="setSummarySort('${mode}','outlook')">seed ${sortKey === 'outlook' ? (sortDir > 0 ? '▲' : '▼') : '⇅'}</span>
        <span class="sb-sortlink${sortKey === 'odds' ? ' on' : ''}" onclick="setSummarySort('${mode}','odds')">odds ${sortKey === 'odds' ? (sortDir > 0 ? '▲' : '▼') : '⇅'}</span>
        <span class="sb-sortlink${sortKey === 'status' ? ' on' : ''}" onclick="setSummarySort('${mode}','status')" title="Winners-bracket games first, then placement games, loser's bracket and leagues that are out">bracket ${sortKey === 'status' ? (sortDir > 0 ? '▲' : '▼') : '⇅'}</span></th>
      <th class="sb-th" title="Win probability for each remaining week">Rest of season</th>
      <th class="sb-th" title="Chance to win the fantasy championship, from 3,000 simulated seasons through the final playoff week">Championship</th>
      ${th('issues', 'Issues', 'Sort by number of flagged issues — most first')}
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>${showAllFooter}</div>`;
}

// ── Main renderer: one card per league ──
function refreshSleeperRosters(mode) {
  const btnId = mode === 'ls' ? 'ls-refresh-btn' : 'ws-refresh-btn';
  const btn = document.getElementById(btnId);
  if (btn) { btn.textContent = '↻ Syncing…'; btn.disabled = true; }
  allLeaguesCache = {};
  Object.keys(_outlookCache).forEach(k => delete _outlookCache[k]);
  Object.keys(_outlookMatchCache).forEach(k => delete _outlookMatchCache[k]);
  Object.keys(_defCache).forEach(k => delete _defCache[k]); _teamScoring = null;   // defense streaming re-reads rosters and scoring
  // A sync must reach every input: projections, league-scored projections, NFL schedule and game states.
  [_projCache, _rawProjCache, _leagueProjCache, _weekKoCache].forEach(c => Object.keys(c).forEach(k => delete c[k]));
  try { localStorage.removeItem(KICKOFF_LS_KEY); } catch(_) {}
  const done = () => { if (btn) { btn.textContent = '↻ Sync Rosters'; btn.disabled = false; } };
  if (mode === 'ls') {
    renderLeagueSummary();
    // re-enable after a beat (loads are async)
    setTimeout(done, 1500);
  } else {
    renderWeeklySummary();
    setTimeout(done, 1500);
  }
}

function renderLeagueSummary() {
  const list = document.getElementById('ls-leagues-list');
  if (!list) return;
  if (!leagueList.length) { list.innerHTML = '<div class="ls-lc-loading">No leagues found. Connect your Sleeper account on the Leagues screen.</div>'; return; }

  const allSorted = [...leagueList].sort((a, b) => a.name.localeCompare(b.name));
  const sorted = allSorted.filter(lg => !hiddenSummaryLeagues.has(lg.league_id));
  const hiddenCount = allSorted.length - sorted.length;

  // Skeleton pass: render all league cards with loading state immediately
  list.innerHTML = sorted.map(lg => {
    const cached = allLeaguesCache[lg.league_id];
    return buildLeagueCardHtml(lg, cached || null, true);
  }).join('');

  // Async: load each league's data (skip if already cached)
  ensureMySleeperUserId().then(myUid => {
    ensureSleeperDb().then(() => {
      sorted.forEach((lg, i) => {
        if (allLeaguesCache[lg.league_id]?.loaded) {
          const el = list.children[i];
          if (el) el.outerHTML = buildLeagueCardHtml(lg, allLeaguesCache[lg.league_id], false);
        } else {
          loadOneLeagueSummary(lg, myUid, i);
        }
      });
      rebuildSummaryBar('ls');
    });
  });
}

// ── Load roster + users + projections + rankings for one league, then update its card ──
async function loadOneLeagueSummary(lg, myUid, cardIndex) {
  try {
    const season     = new Date().getFullYear();
    const scoringKey = lg.scoring_settings?.rec === 1 ? 'pts_ppr' : lg.scoring_settings?.rec === 0.5 ? 'pts_half_ppr' : 'pts_std';
    const [wk, rosterRes, userRes] = await Promise.all([
      resolveNflWeek(),
      fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/rosters`),
      fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/users`),
    ]);
    const rosters    = await rosterRes.json();
    const users      = await userRes.json();
    const week       = wk.week;

    const projections = adjustProjectionsForLeague(lg,
      await fetchWeekProjections(weeklyNflYear || season, week, scoringKey, lg));

    // Load rankings from Supabase for this league
    let csvPlayers = [];
    if (currentUser && lg.league_id) {
      try {
        const { data } = await sb.from('league_rankings')
          .select('csv_data, updated_at')
          .eq('user_id', currentUser.id)
          .eq('league_id', lg.league_id)
          .single();
        if (data?.csv_data) {
          csvPlayers = await new Promise(resolve => parseCSVText(data.csv_data, resolve, true));
        }
      } catch(_) {}
    }

    // Identify my roster
    let myRosterId = null;
    if (myUid) {
      const myRoster = rosters.find(r => r.owner_id === myUid);
      if (myRoster) myRosterId = myRoster.roster_id;
    }

    const cacheEntry = { rosters, users, projections, csvPlayers, myRosterId, loaded: true };
    allLeaguesCache[lg.league_id] = cacheEntry;

    // Update just this league's card in the DOM
    const list = document.getElementById('ls-leagues-list');
    if (list && list.children[cardIndex]) {
      const tmp = document.createElement('div');
      tmp.innerHTML = buildLeagueCardHtml(lg, cacheEntry, false);
      list.children[cardIndex].replaceWith(tmp.firstElementChild);
    }
    rebuildSummaryBar('ls');
  } catch(e) {
    const list = document.getElementById('ls-leagues-list');
    if (list && list.children[cardIndex]) {
      list.children[cardIndex].querySelector('.ls-lc-loading').textContent = 'Failed to load: ' + e.message;
    }
    rebuildSummaryBar('ls');
  }
}

// ── Build one league card's HTML ──
function buildLeagueCardHtml(lg, data, isLoading) {
  const scoring = lg.scoring_settings?.rec === 1 ? 'PPR' : lg.scoring_settings?.rec === 0.5 ? '½PPR' : 'Std';
  const meta    = `${lg.total_rosters || '?'}-team · ${scoring}`;
  const lid     = lg.league_id;
  const collapsed = collapsedLeagues.has(lid);
  const collapseBtn = `<button class="lc-collapse-btn" onclick="toggleLeagueCollapse('${lid}')" title="${collapsed ? 'Show league' : 'Hide league'}">${collapsed ? '▶ Show' : '▼ Hide'}</button>`;

  let body = '';
  if (!collapsed) {
    const loadingBody = `<div class="ls-lc-loading">Loading roster data…</div>`;
    body = loadingBody;
    if (data?.loaded) {
      const mySection    = buildLcMyTeam(lg, data);
      const alertSection  = buildLcUpgradeAlert(lg, data);
      const waiverSection = buildLcWaiver(data);
      body = mySection + alertSection + (waiverSection ? `<div class="ls-lc-divider"></div>${waiverSection}` : '');
    }
  }

  return `<div class="ls-league-card${data?.myRosterId ? ' my-league' : ''}" data-lid="${lid}">
    <div class="ls-lc-header">
      <span class="ls-lc-icon">🏆</span>
      <span class="ls-lc-name" title="${escHtml(lg.name)}">${escHtml(lg.name)}</span>
      ${buildStandingChip(myTierStanding(lg, data))}
      <span class="ls-lc-meta">${meta}</span>
      ${buildKDefFlags(lg)}
      ${collapseBtn}
      <button class="ls-lc-open" onclick="loadLeagueDetail(${JSON.stringify(lg).replace(/"/g,'&quot;')})">Open →</button>
    </div>
    ${body}
  </div>`;
}

// ── "My Team" section within a league card ──
function buildLcMyTeam(lg, data) {
  const { rosters, users, projections, csvPlayers, myRosterId } = data;
  if (!myRosterId) return '<div class="ls-lc-loading">Your team not found in this league.</div>';

  const myRoster = rosters.find(r => r.roster_id === myRosterId);
  if (!myRoster) return '<div class="ls-lc-loading">Roster data unavailable.</div>';

  // Get team name
  const myUser   = users.find(u => u.user_id === myRoster.owner_id);
  const teamName = myUser?.metadata?.team_name || myUser?.display_name || 'My Team';

  // Build per-player display objects directly — no global state swap needed
  const players = (myRoster.players || []).map(pid => {
    const norm  = sleeperById[pid];
    const sInfo = norm ? sleeperByName[norm] : null;
    const name  = sleeperFullName(pid, norm);
    let rank = null, tier = null;
    if (norm && csvPlayers.length) {
      const csvP = csvPlayers.find(p => {
        const pn = normName(p.name);
        return pn === norm || NAME_ALIASES[pn] === norm || pn === NAME_ALIASES[norm];
      });
      if (csvP) { rank = csvP.ov; tier = csvP.tier; }
    }
    return { pid, name, pos: sInfo?.pos || _sleeperRawPlayers?.[pid]?.position || '?',
             rank, tier: tier ?? null, projPts: projections[pid] ?? null, team: sInfo?.team || '' };
  });

  if (!players.length) {
    return `<div class="ls-lc-section"><div class="ls-lc-section-title">★ ${escHtml(teamName)}</div><div class="ls-lc-loading">No roster data.</div></div>`;
  }

  // Full starting lineup via actual league roster positions
  const rosterPositions = lg.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN'];
  const slotted  = assignSlots(players, rosterPositions);
  const starters = slotted.filter(p => !p.bench && p.pos !== 'DEF');

  if (!starters.length && !csvPlayers.length) {
    return `<div class="ls-lc-section"><div class="ls-lc-section-title">★ ${escHtml(teamName)}</div><div class="ls-lc-loading">Upload rankings CSV in the league detail view to see player analysis.</div></div>`;
  }

  // Tier counts across full roster for header badges
  const tc = { 1:0, 2:0, 3:0 };
  players.forEach(p => { if (p.tier && p.tier <= 3) tc[p.tier]++; });
  const tierHtml = [1,2,3].map(t => tc[t] ? `<span class="ls-tier-chip" style="background:${tierHsl(t)};color:#fff">T${t}×${tc[t]}</span>` : '').join('');

  // Avg rank of ranked starters (excl K)
  const rankedStarters = starters.filter(p => p.rank != null && p.pos !== 'K');
  const avgRank = rankedStarters.length
    ? Math.round(rankedStarters.reduce((s, p) => s + p.rank, 0) / rankedStarters.length)
    : null;

  // Projected total across starters
  const projTotal = starters.reduce((s, p) => s + (p.projPts || 0), 0);


  const displayList = starters.length ? starters : players.sort((a,b) => (a.rank??9999)-(b.rank??9999)).slice(0, 9);
  const rows = displayList.map(playerRow).join('');

  return `<div class="ls-lc-section">
    <div class="ls-lc-section-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
      <span>★ ${escHtml(teamName)}</span>
      ${tierHtml}
      ${avgRank != null ? `<span style="font-size:10px;font-weight:600;color:#64748b">avg rk #${avgRank}</span>` : ''}
      ${projTotal > 0 ? `<span style="font-size:10px;color:#4b5563;margin-left:auto">proj ${projTotal.toFixed(1)}</span>` : ''}
    </div>
    ${rows}
  </div>`;
}

// ── Deep position colors for tier chips (saturated for legibility on dark bg) ──
const POS_CHIP_COLOR = {
  QB:  '#6d28d9', // deep violet
  RB:  '#166534', // deep green
  WR:  '#1e40af', // deep blue
  TE:  '#92400e', // deep amber
  K:   '#374151', // dark gray
  DEF: '#1e3a5f', // deep navy
};
function posChipColor(pos) { return POS_CHIP_COLOR[pos] || '#374151'; }

// ── Positional row style helper ──
const POS_STYLE = {
  QB: { border:'#818cf8', bg:'rgba(129,140,248,0.08)' },
  RB: { border:'#34d399', bg:'rgba(52,211,153,0.08)'  },
  WR: { border:'#60a5fa', bg:'rgba(96,165,250,0.08)'  },
  TE: { border:'#f59e0b', bg:'rgba(245,158,11,0.08)'  },
  K:  { border:'#94a3b8', bg:'rgba(148,163,184,0.05)' },
};
function posRowStyle(pos) {
  const s = POS_STYLE[pos];
  return s ? `border-left:3px solid ${s.border};background:${s.bg};padding-left:6px;` : '';
}
function posTextColor(pos) {
  return (POS_STYLE[pos]?.border) || '#94a3b8';
}

function playerRow(p) {
  const dn = displayName(p.name);
  // Left badge: colored tier chip if tiered, else rank in bright text, else dot
  let badge;
  if (p.tier != null) {
    badge = `<span style="font-size:10px;font-weight:800;color:#fff;background:${posChipColor(p.pos)};border-radius:4px;padding:1px 5px;min-width:22px;text-align:center;flex-shrink:0">T${p.tier}</span>`;
  } else if (p.rank != null) {
    badge = `<span class="ls-p-rank" style="color:#cbd5e1;font-weight:700">#${p.rank}</span>`;
  } else {
    badge = `<span class="ls-p-rank" style="color:#374151">·</span>`;
  }
  // Slot label (if present — starters only)
  const slotLabel = p.slot && p.slot !== 'BN' ? `<span style="font-size:9px;color:#4b5563;flex-shrink:0">${p.slot === 'SUPER_FLEX' ? 'SF' : p.slot}</span>` : '';
  return `<div class="ls-player-row" style="${posRowStyle(p.pos)}">
    ${badge}
    <span class="ls-p-name" title="${escHtml(dn)}" style="color:${p.seasonOnly ? '#94a3b8' : '#f1f5f9'}">${escHtml(dn)}</span>
    <span class="ls-p-pos" style="color:${posTextColor(p.pos)};font-weight:700">${p.pos}</span>
    ${slotLabel}
    ${buildEnvBar(getImplied(p.team))}
    <span class="ls-p-proj" style="color:#94a3b8">${p.projPts != null ? p.projPts : ''}</span>
  </div>`;
}

// ── Shared K/DEF roster note ──
// playersList: array of objects with { pos, name } (already resolved)
// rosterPositions: lg.roster_positions array
// ── League-level K / DEF slot flags (shown in card header) ──
function buildKDefFlags(lg) {
  const pos = lg.roster_positions || [];
  const chips = [];
  if (pos.includes('K'))   chips.push(`<span style="font-size:9px;font-weight:700;color:#94a3b8;background:#1e2530;border:1px solid #374151;border-radius:3px;padding:1px 5px">K</span>`);
  if (pos.includes('DEF')) chips.push(`<span style="font-size:9px;font-weight:700;color:#94a3b8;background:#1e2530;border:1px solid #374151;border-radius:3px;padding:1px 5px">D</span>`);
  return chips.join('');
}

// ── Unranked-on-roster / ranked-on-waivers alert ──
function buildLcUpgradeAlert(lg, data) {
  const { rosters, csvPlayers, myRosterId } = data;
  if (!myRosterId || !csvPlayers.length) return '';

  const myRoster = rosters.find(r => r.roster_id === myRosterId);
  if (!myRoster) return '';

  // Build rostered lookup (all teams) for waiver availability check
  const rosteredPids  = new Set();
  const rosteredNorms = new Set();
  rosters.forEach(r => (r.players || []).forEach(pid => {
    rosteredPids.add(pid);
    const norm = sleeperById[pid];
    if (norm) { rosteredNorms.add(norm); const al = NAME_ALIASES[norm]; if (al) rosteredNorms.add(al); }
  }));

  function isRosteredCsv(p) {
    const norm  = normName(p.name);
    const sInfo = sleeperByName[norm] || (NAME_ALIASES[norm] ? sleeperByName[NAME_ALIASES[norm]] : null);
    if (sInfo?.id && rosteredPids.has(sInfo.id)) return true;
    if (rosteredNorms.has(norm)) return true;
    const al = NAME_ALIASES[norm];
    return !!(al && rosteredNorms.has(al));
  }

  // Collect unranked skill players on MY roster, split by bucket
  const buckets = { QB: [], Flex: [] };
  (myRoster.players || []).forEach(pid => {
    const norm  = sleeperById[pid];
    const sInfo = norm ? sleeperByName[norm] : null;
    const pos   = sInfo?.pos || _sleeperRawPlayers?.[pid]?.position || '?';
    const bucket = pos === 'QB' ? 'QB' : ['RB','WR','TE'].includes(pos) ? 'Flex' : null;
    if (!bucket) return;
    let rank = null;
    if (norm) {
      const csvP = csvPlayers.find(p => {
        const pn = normName(p.name);
        return pn === norm || NAME_ALIASES[pn] === norm || pn === NAME_ALIASES[norm];
      });
      if (csvP) rank = csvP.ov;
    }
    if (rank == null) {
      const dn = sleeperFullName(pid, norm);
      buckets[bucket].push(dn);
    }
  });

  // Sort alphabetically
  buckets.QB.sort();
  buckets.Flex.sort();

  // Count ranked waiver options per bucket
  const waiverRanked = { QB: 0, Flex: 0 };
  csvPlayers.forEach(p => {
    if (isRosteredCsv(p)) return;
    if (p.pos === 'QB') waiverRanked.QB++;
    else if (['RB','WR','TE'].includes(p.pos)) waiverRanked.Flex++;
  });

  // Build display rows: min(unranked, ranked waiver, 5) per bucket
  const rows = [];
  ['QB','Flex'].forEach(bucket => {
    const unranked = buckets[bucket];
    const avail    = waiverRanked[bucket];
    const showN    = Math.min(unranked.length, avail, 5);
    if (showN === 0) return;
    const names = unranked.slice(0, showN).map(n => escHtml(displayName(n))).join(', ');
    rows.push(`<div style="display:flex;align-items:baseline;gap:8px;margin-top:4px">
      <span style="font-size:10px;font-weight:700;color:#f59e0b;flex-shrink:0;min-width:28px">${bucket}</span>
      <span style="color:#e2c97e;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${names}</span>
      <span style="color:#78716c;font-size:10px;flex-shrink:0">${avail} ranked avail.</span>
    </div>`);
  });

  if (!rows.length) return '';

  return `<div style="margin:6px 0 2px;padding:6px 10px;background:rgba(245,158,11,0.08);border-left:3px solid #f59e0b;border-radius:4px;font-size:11px;line-height:1.4">
    <span style="color:#fbbf24;font-weight:600">⚠ Unranked on roster with ranked waiver options:</span>
    ${rows.join('')}
  </div>`;
}

// ── Waiver section within a league card ──
function buildLcWaiver(data) {
  const { rosters, projections, csvPlayers } = data;
  if (!csvPlayers.length) return '';

  const rosteredPids  = new Set();
  const rosteredNorms = new Set();
  rosters.forEach(r => (r.players || []).forEach(pid => {
    rosteredPids.add(pid);
    const norm = sleeperById[pid];
    if (norm) { rosteredNorms.add(norm); const al = NAME_ALIASES[norm]; if (al) rosteredNorms.add(al); }
  }));
  function isRosteredW(csvName, sInfo) {
    if (sInfo?.id && rosteredPids.has(sInfo.id)) return true;
    const n = normName(csvName); if (rosteredNorms.has(n)) return true;
    const al = NAME_ALIASES[n]; return al ? rosteredNorms.has(al) : false;
  }

  const avail = csvPlayers.map(p => {
    if (!['QB','RB','WR','TE'].includes(p.pos)) return null;
    const norm  = normName(p.name);
    const sInfo = sleeperByName[norm] || (NAME_ALIASES[norm] ? sleeperByName[NAME_ALIASES[norm]] : null);
    if (isRosteredW(p.name, sInfo)) return null;
    const pid = sInfo?.id;
    return { name: p.name, pos: p.pos || '?', rank: p.ov, tier: p.tier ?? null, projPts: pid ? (projections[pid] ?? null) : null, team: sInfo?.team || '' };
  }).filter(Boolean);

  const topQB   = avail.filter(p => p.pos === 'QB').slice(0, 2);
  const topFlex = avail.filter(p => p.pos !== 'QB').slice(0, 3);

  if (!topQB.length && !topFlex.length) return '';

  return `<div class="ls-lc-section">
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <div>
        <div class="ls-lc-section-title">⚡ Top QB</div>
        ${topQB.length ? topQB.map(playerRow).join('') : '<div class="ls-lc-loading">None available</div>'}
      </div>
      <div>
        <div class="ls-lc-section-title">⚡ Top Flex</div>
        ${topFlex.length ? topFlex.map(playerRow).join('') : '<div class="ls-lc-loading">None available</div>'}
      </div>
    </div>
  </div>`;
}

// ── Legacy per-team render helpers (kept for league-detail screen usage) ──
function renderSummaryWaiver() {}  // now handled per-league in buildLcWaiver
function renderSummaryTeams()  {}  // now handled per-league in buildLcMyTeam

// ═══════════════════════════════════════════════════════════════════
// ── WEEKLY START/SIT ────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════

let weeklyQbMap      = {};  // normName → {rank,tier,name,team,opp,total,matchup}
let weeklyRbMap      = {};  // normName → {rank,tier,name,team,opp,total,matchup}
let weeklyWrMap      = {};  // normName → {rank,tier,name,team,opp,total,matchup}
let weeklyTeMap      = {};  // normName → {rank,tier,name,team,opp,total,matchup}
let weeklyDefMap     = {};  // teamAbbr → {rank,tier,name,opp,spread}
let weeklyKMap       = {};  // teamAbbr → {rank,name,lastNorm,team,projection,opp}
let weeklyFlexMap    = {};  // normName → {rank,pos,name,team,opp,total,matchup}
let weeklyNflWeek    = null;
let weeklyNflYear    = new Date().getFullYear();
let weeklyHasRankings = false;
let hiddenSummaryLeagues = new Set(JSON.parse(localStorage.getItem('dr_hidden_summary') || '[]'));
function toggleSummaryLeague(lid, ev) {
  ev?.stopPropagation?.();
  if (hiddenSummaryLeagues.has(lid)) hiddenSummaryLeagues.delete(lid);
  else hiddenSummaryLeagues.add(lid);
  try { localStorage.setItem('dr_hidden_summary', JSON.stringify([...hiddenSummaryLeagues])); } catch(_) {}
  // Rebuild both independently: a failure in one table must not stop the other from
  // reflecting the change the user just made.
  safeRebuildSummaryBar('ls');
  safeRebuildSummaryBar('ws');
}

function safeRebuildSummaryBar(mode) {
  try { rebuildSummaryBar(mode); }
  catch(e) { console.error(`[Summary] ${mode} table failed to render:`, e); }
}
let weeklySeasonPlayers = []; // season-long rankings from half-ppr.csv / full-season upload
// Previous-upload snapshots for rank-change highlighting
let weeklyPrevFlexMap = {}; let weeklyPrevQbMap = {}; let weeklyPrevRbMap = {};
let weeklyPrevWrMap  = {}; let weeklyPrevTeMap = {}; let weeklyPrevDefMap = {};
let weeklyPrevKMap   = {}; let weeklyPrevSeasonMap = {}; // normName → prevOv
const WEEKLY_CACHE_VERSION = 2;  // bump when the shape of any weekly map changes
// Game-start lock data — kickoff times + live game state per NFL week.
// Persisted to localStorage so a failed ESPN call never silently disables every lock.
let weeklyGameKickoffs        = {}; // Sleeper-canonical teamAbbr → kickoff timestamp ms
let weeklyGameStates          = {}; // teamAbbr → 'pre' | 'in' | 'post' (as of last fetch)
let weeklyGameOpp             = {}; // teamAbbr → the team they face that week

let weeklyGameKickoffFetchedAt = 0;
let weeklyGameKickoffsForWeek  = null; // which NFL week the cached kickoffs belong to
const GAME_KICKOFF_TTL_MS      = 2 * 60 * 60 * 1000; // 2h
const KICKOFF_LS_KEY           = 'dr_game_kickoffs';
const _weekKoCache = {};  // "year:week" → { map, states, at }

// Kickoffs + game states for ONE specific week, cached per week so the week resolver
// can look at several weeks without re-hitting the network. Never throws.
async function fetchWeekKickoffs(week, year) {
  const key = `${year}:${week}`;
  const hit = _weekKoCache[key];
  if (hit && Date.now() - hit.at < GAME_KICKOFF_TTL_MS) return hit;
  const fromLs = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(KICKOFF_LS_KEY) || 'null');
      if (raw && raw.week === week && raw.year === year && raw.map && Object.keys(raw.map).length) {
        return { map: raw.map, states: raw.states || {}, opp: raw.opp || {}, at: raw.at || 0 };
      }
    } catch(_) {}
    return null;
  };
  const fresh = fromLs();
  if (fresh && Date.now() - fresh.at < GAME_KICKOFF_TTL_MS) { _weekKoCache[key] = fresh; return fresh; }
  try {
    // ESPN's season parameter is `dates`, not `year`.
    const qs = (week && year) ? `?seasontype=2&week=${week}&dates=${year}` : '';
    const d  = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard${qs}`).then(r => r.json());
    const map = {}, states = {}, opp = {};
    (d?.events || []).forEach(ev => {
      const kickoffMs = ev.date ? new Date(ev.date).getTime() : null;
      if (!kickoffMs) return;
      const st = ev.status?.type?.state || null; // 'pre' | 'in' | 'post'
      const sides = (ev.competitions?.[0]?.competitors || [])
        .map(c => toSleeperAbbr(c.team?.abbreviation || '')).filter(Boolean);
      sides.forEach((abbr, i) => {
        map[abbr] = kickoffMs;
        if (st) states[abbr] = st;
        if (sides.length === 2) opp[abbr] = sides[1 - i];   // who they play that week
      });
    });
    if (Object.keys(map).length) {
      const rec = { map, states, opp, at: Date.now() };
      _weekKoCache[key] = rec;
      return rec;
    }
  } catch(_) {}
  return fresh || fromLs();   // stale copy beats no locks at all
}

// Install one week's kickoffs as the active lock data.
async function fetchGameKickoffs(week, year) {
  const rec = await fetchWeekKickoffs(week, year);
  if (!rec) return;
  weeklyGameKickoffs         = rec.map;
  weeklyGameStates           = rec.states;
  weeklyGameOpp              = rec.opp || {};
  weeklyGameKickoffsForWeek  = week ?? null;
  weeklyGameKickoffFetchedAt = rec.at;
  try { localStorage.setItem(KICKOFF_LS_KEY, JSON.stringify({ week, year, map: rec.map, states: rec.states, opp: rec.opp || {}, at: rec.at })); } catch(_) {}
}

// ── Weekly projections ────────────────────────────────────────────
// Sleeper serves projections from more than one host/shape depending on the endpoint,
// and none of them are contractual. Try each in turn and normalise: some return an
// object keyed by player_id, others an array of { player_id, stats }.
// Empty is a legitimate answer early in a week — callers must cope with no projections.
const _projCache = {};   // "season:week:scoringKey" → { map, at, ok }
const PROJ_TTL_MS = 30 * 60 * 1000;

function _normaliseProjections(raw, scoringKey) {
  const out = {};
  const take = (pid, stats) => {
    if (!pid || !stats) return;
    const pts = stats[scoringKey] ?? stats.pts_half_ppr ?? stats.pts_ppr ?? stats.pts_std ?? null;
    if (pts != null) out[pid] = Math.round(pts * 10) / 10;
  };
  if (Array.isArray(raw))      raw.forEach(r => take(r?.player_id ?? r?.playerId, r?.stats ?? r));
  else if (raw && typeof raw === 'object') Object.entries(raw).forEach(([pid, v]) => take(pid, v?.stats ?? v));
  return out;
}

// Raw projected stat lines (pid → stats), kept so each league can score them with ITS rules.
const _rawProjCache = {};   // "season:week" → { stats, at }
function _extractRawStats(raw) {
  const out = {};
  const take = (pid, stats) => { if (pid && stats && typeof stats === 'object') out[pid] = stats; };
  if (Array.isArray(raw)) raw.forEach(r => take(r?.player_id ?? r?.playerId, r?.stats ?? r));
  else if (raw && typeof raw === 'object') Object.entries(raw).forEach(([pid, v]) => take(pid, v?.stats ?? v));
  return out;
}

// Score a raw stat line with a league's scoring_settings. Returns null when the stat line
// carries nothing we can score (caller keeps Sleeper's pts_* total instead).
const _SCORE_SKIP = /^(pts_|gp$|gs$|gms_active|off_snp|tm_off_snp|tm_def_snp|tm_st_snp|st_snp|def_snp|rank_|adp_)/;
function scoreStatsForLeague(lg, pid, stats) {
  const ss = lg?.scoring_settings;
  if (!ss || !stats) return null;
  const pos = _sleeperRawPlayers?.[pid]?.position;
  const isDef = pos === 'DEF' || pos === 'DST', isK = pos === 'K';   // DEF: the feed's pts_allow_* / yds_allow_* bracket flags score against the league's own brackets, like Sleeper's app
  // The feed's def_pr_yd is really kick + punt return yards together (def_kr_yd + pr_yd), which double counts the kick
  // returns and inflates every defense by ~4 points here. The true punt-return yardage is pr_yd.
  if (isDef && stats.pr_yd != null) stats = { ...stats, def_pr_yd: stats.pr_yd };
  let pts = 0, used = 0;
  Object.keys(stats).forEach(k => {
    if (_SCORE_SKIP.test(k) && !/^pts_allow_/.test(k)) return;   // pts_allow_* are bracket flags, not totals
    if (isK && /^fgmiss_/.test(k) && Number(ss.fgmiss)) return;   // counted once, below
    const w = Number(ss[k]), v = Number(stats[k]);
    if (!isFinite(w) || !isFinite(v) || !w || !v) return;
    pts += v * w; used++;
  });
  if (isK && Number(ss.fgmiss)) {
    const miss = Object.keys(stats).filter(k => /^fgmiss_/.test(k)).reduce((a, k) => a + (Number(stats[k]) || 0), 0)
              || Math.max(0, (Number(stats.fga) || 0) - (Number(stats.fgm) || 0));
    pts += miss * Number(ss.fgmiss);
  }
  // Position-specific reception premiums (TEP etc.) when the feed doesn't break them out itself.
  const prem = { TE: 'bonus_rec_te', RB: 'bonus_rec_rb', WR: 'bonus_rec_wr' }[pos];
  if (prem && Number(ss[prem]) && stats[prem] == null && Number(stats.rec)) pts += Number(stats.rec) * Number(ss[prem]);
  if (!used) return null;
  // Guard against a schema mismatch (skill positions): if the league-scored total is wildly off Sleeper's own total
  // for the same scoring type, trust Sleeper's number instead. K and DEF legitimately differ by league.
  const base = stats[{ 1: 'pts_ppr', 0.5: 'pts_half_ppr', 0: 'pts_std' }[ss.rec]];
  if (!isDef && !isK && base >= 4 && (pts < 0.55 * base || pts > 1.8 * base)) return null;
  return Math.round(pts * 10) / 10;
}

const _leagueProjCache = {};  // "season:week:league" → { map, at }
async function fetchWeekProjections(season, week, scoringKey, lg) {
  const base = await _fetchWeekProjectionsBase(season, week, scoringKey);
  if (!lg?.scoring_settings) return base;
  const raw = _rawProjCache[`${season}:${week}`]?.stats;
  if (!raw) return base;
  const ck = `${season}:${week}:${lg.league_id}`;
  const hit = _leagueProjCache[ck];
  if (hit && Date.now() - hit.at < PROJ_TTL_MS) return hit.map;
  const map = { ...base };
  Object.entries(raw).forEach(([pid, st]) => { const v = scoreStatsForLeague(lg, pid, st); if (v != null) map[pid] = v; });
  _leagueProjCache[ck] = { map, at: Date.now() };
  return map;
}

async function _fetchWeekProjectionsBase(season, week, scoringKey) {
  const key = `${season}:${week}:${scoringKey}`;
  const hit = _projCache[key];
  if (hit && Date.now() - hit.at < PROJ_TTL_MS && hit.ok) return hit.map;
  const qs  = '?season_type=regular&order_by=ppr';
  const urls = [
    `https://api.sleeper.com/projections/nfl/${season}/${week}${qs}`,
    `https://api.sleeper.app/projections/nfl/${season}/${week}${qs}`,
    `https://api.sleeper.app/v1/projections/nfl/${season}/${week}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const json = await res.json();
      const map = _normaliseProjections(json, scoringKey);
      if (Object.keys(map).length) {
        _rawProjCache[`${season}:${week}`] = { stats: _extractRawStats(json), at: Date.now() };
        _projCache[key] = { map, at: Date.now(), ok: true };
        return map;
      }
    } catch(_) { /* try the next shape */ }
  }
  _projCache[key] = { map: {}, at: Date.now(), ok: false };
  console.warn(`[DraftRoom] no projections available for ${season} wk${week}`);
  return {};
}

// ══ Which week is on screen ═══════════════════════════════════════════════
// weeklyNflWeek is the LIVE week (Tuesday→Monday, resolved against the real
// schedule). weeklyViewWeek is what the user is looking at, which may be any
// week 1-14. Weeks 15-17 are excluded on purpose: playoff matchups don't exist
// yet, so a head-to-head for them would be invented.
const VIEW_WEEK_MIN = 1, VIEW_WEEK_MAX = 14;
let weeklyViewWeek = null;                    // null = follow the live week
const viewWeek = () => weeklyViewWeek ?? weeklyNflWeek ?? 1;
// 'past'  — played out; use real results
// 'current' — your uploaded rankings, kickoff locks, live scoring
// 'future' — Sleeper projections stand in for rankings
function weekRegime(w) {
  const v = w ?? viewWeek();
  if (weeklyNflWeek == null) return 'current';
  return v < weeklyNflWeek ? 'past' : v > weeklyNflWeek ? 'future' : 'current';
}
const isLiveWeek = () => weekRegime() === 'current';

// ── Which NFL week are we actually planning for? ──────────────────────────
// Sleeper's display_week lags: on the Tuesday after a slate it still reports the week
// that just finished. Fantasy lineups reset Tuesday, so from Tuesday morning the week
// we care about is the NEXT one. Rather than trusting the label, check the schedule:
// if every kickoff in the reported week happened before this Tuesday, that week is done.
let _weekResolvedAt = 0;
const WEEK_RESOLVE_TTL_MS = 10 * 60 * 1000;
async function resolveNflWeek(force = false) {
  const now = Date.now();
  if (!force && weeklyNflWeek && now - _weekResolvedAt < WEEK_RESOLVE_TTL_MS) {
    return { week: weeklyNflWeek, year: weeklyNflYear };
  }
  let week = weeklyNflWeek || 1, year = weeklyNflYear;
  try {
    const st = await fetch('https://api.sleeper.app/v1/state/nfl').then(r => r.json());
    week = st?.display_week || st?.week || week;
    if (st?.season) year = parseInt(st.season) || year;
  } catch(_) {}
  // Walk forward past any week whose games are all in the past. Two hops is plenty
  // (it only ever needs one) and bounds us against odd schedule data.
  for (let hop = 0; hop < 2 && week < 18; hop++) {
    const rec = await fetchWeekKickoffs(week, year);
    if (!rec || !Object.keys(rec.map).length) break;   // no schedule — trust the label
    const lastKickoff = Math.max(...Object.values(rec.map));
    if (lastKickoff >= getFantasyWeekStart()) break;    // this week still has games ahead
    week++;                                             // whole week finished before Tuesday
  }
  weeklyNflWeek = week; weeklyNflYear = year; _weekResolvedAt = now;
  await fetchGameKickoffs(week, year);                  // make it the active lock data
  return { week, year };
}

// Returns the Unix ms timestamp for the most recent Tuesday at 00:00 local time.
// Fantasy lineups reset each Tuesday — any kickoff before this is last week's game.
function getFantasyWeekStart() {
  const now = new Date();
  // getDay(): 0=Sun 1=Mon 2=Tue 3=Wed 4=Thu 5=Fri 6=Sat
  // Days elapsed since last Tuesday: Tue=0, Wed=1, Thu=2, Fri=3, Sat=4, Sun=5, Mon=6
  const daysSinceTue = (now.getDay() + 5) % 7;
  const tue = new Date(now);
  tue.setDate(now.getDate() - daysSinceTue);
  tue.setHours(0, 0, 0, 0); // midnight local
  return tue.getTime();
}

// The earliest kickoff in any NFL week is Thursday night, so nothing can legitimately
// be locked before Thursday 00:00 local. This is the hard Tuesday-morning reset: it holds
// even when last week's scoreboard states or stat lines are still sitting in cache.
function getFantasyWeekLockFloor() {
  const d = new Date(getFantasyWeekStart());
  d.setDate(d.getDate() + 2); // Tuesday 00:00 → Thursday 00:00 local
  return d.getTime();
}

// A team with no game on the schedule that week is on bye. This is the most
// reliable signal in the forward-looking view — no projection inference needed.
function isTeamOnBye(abbr) {
  if (!abbr) return false;
  if (!Object.keys(weeklyGameKickoffs).length) return false;   // no schedule loaded
  return !(abbr in weeklyGameKickoffs);
}

// True if this team's game has already kicked off AND belongs to the current fantasy week.
// Every lock signal must pass the week window first — a cached 'post' from last Monday
// is not evidence about this week.
function teamGameStarted(abbr) {
  if (!abbr) return false;
  // Viewing another week: the clock is irrelevant. A past week has finished, a
  // future one has not started, regardless of what today's date says.
  const regime = weekRegime();
  if (regime === 'past')   return !isTeamOnBye(abbr);
  if (regime === 'future') return false;
  if (Date.now() < getFantasyWeekLockFloor()) return false; // Tue/Wed: nothing has played yet
  const ko = weeklyGameKickoffs[abbr];
  if (ko == null) return false;                  // no game on the schedule (bye / no data)
  if (ko < getFantasyWeekStart()) return false;  // kickoff was last week — ignore
  if (Date.now() >= ko) return true;
  // Kickoff still ahead by our clock but ESPN says live/final — trust ESPN over a skewed
  // local clock, but only for a game inside this week's window.
  const st = weeklyGameStates[abbr];
  return st === 'in' || st === 'post';
}

// ── Is this player flagged as out? ────────────────────────────
// This is a FLAG — it drives the red IR / OUT chip and the ✕ on a player. It does not
// by itself keep him out of a lineup: see playerSidelined() below. Questionable is
// deliberately NOT here — those players usually play.
const OUT_INJURY_STATUS = new Set(['Out','Doubtful','IR','PUP','NA','Suspended','DNR']);
const OUT_ROSTER_STATUS = new Set(['Inactive','Injured Reserve','Physically Unable to Perform',
                                   'Non Football Injury','Suspended','Practice Squad']);
function playerOutThisWeek(pid) {
  const raw = _sleeperRawPlayers?.[pid];
  if (!raw) return false;
  return OUT_INJURY_STATUS.has(String(raw.injury_status || ''))
      || OUT_ROSTER_STATUS.has(String(raw.status || ''));
}

// Does a player hold ANY weekly rank (QB / flex / positional / K / DEF)?
function hasWeeklyRank(p) {
  return p.flexRank != null || p.posRank != null || p.qbRank != null
      || p.defRank != null  || p.kRank != null;
}

// Kept out of the lineup for status reasons: on a bye (no game, no points), or flagged out
// with no weekly rank to say otherwise. A flagged player WHO IS RANKED is slotted by that
// rank and keeps his projection — your rankings already bake in whether he is elevated
// from IR by gametime, so the flag stays on screen but no longer overrides them.
function playerSidelined(p) {
  return !!p.bye || (!!p.out && !hasWeeklyRank(p));
}

// ── Does this league actually score the position? ──────────────────────
// A league can keep a kicker slot but zero out every kicking stat, making the
// position cosmetic. Sleeper's pre-computed pts_* totals don't know that, so a
// cosmetic kicker would otherwise inflate both lineups' projections.
const K_SCORING_KEYS = ['fgm','fgm_0_19','fgm_20_29','fgm_30_39','fgm_40_49','fgm_50p',
                        'fgm_yds','fgm_pct','xpm','fgmiss','xpmiss'];
function leagueScoresPosition(lg, pos) {
  const ss = lg?.scoring_settings;
  if (!ss || pos !== 'K') return true;                 // unknown, or not a kicker
  return K_SCORING_KEYS.some(k => Math.abs(Number(ss[k]) || 0) > 0);
}

// Return a projections map adjusted for this league's quirks. Never mutates the
// shared cached map — fetchWeekProjections hands the same object to every league.
function adjustProjectionsForLeague(lg, projections) {
  if (leagueScoresPosition(lg, 'K')) return projections;
  const out = { ...projections };
  let zeroed = 0;
  Object.keys(out).forEach(pid => {
    if (_sleeperRawPlayers?.[pid]?.position === 'K') { out[pid] = 0; zeroed++; }
  });
  if (zeroed) console.log(`[Projections] ${lg?.name || lg?.league_id}: kickers score nothing here, `
                        + `zeroed ${zeroed} projection(s)`);
  return out;
}

// Sleeper abbreviation for a player id (DEF ids are the abbreviation itself).
function lockTeamOfPid(pid) {
  const t = sleeperByName[sleeperById[pid]]?.team || _sleeperRawPlayers?.[pid]?.team || '';
  if (t) return toSleeperAbbr(String(t).toUpperCase());
  return /^[A-Z]{2,3}$/.test(String(pid)) ? toSleeperAbbr(String(pid)) : '';
}

// True if THIS player's game is underway or finished, from any signal we have.
// Kickoff data is authoritative when we have it. The Sleeper stat-line fallback exists
// only for the case where ESPN gave us nothing — and it is week-gated, because last
// week's points are non-zero all Tuesday morning.
function playerGameStarted(pid, playersPoints, matchupWeek) {
  const regime = weekRegime();
  if (regime === 'future') return false;          // nothing has kicked off yet
  const team = lockTeamOfPid(pid);
  if (teamGameStarted(team)) return true;
  if (regime === 'past') {
    const pts = playersPoints?.[pid];
    return typeof pts === 'number' && pts !== 0;  // a stat line proves he played
  }
  if (Date.now() < getFantasyWeekLockFloor()) return false;        // Tue/Wed: hard reset
  if (matchupWeek != null && weeklyNflWeek != null
      && matchupWeek !== weeklyNflWeek) return false;              // stat line is from another week
  if (team && weeklyGameKickoffs[team] != null) return false;      // kickoff data already answered
  const pts = playersPoints?.[pid];
  return typeof pts === 'number' && pts !== 0;
}

// Per-league collapse state — persisted across sessions
let collapsedLeagues = new Set(
  (() => { try { return JSON.parse(localStorage.getItem('dr_collapsed_leagues') || '[]'); } catch(_) { return []; } })()
);
function toggleLeagueCollapse(leagueId) {
  if (collapsedLeagues.has(leagueId)) collapsedLeagues.delete(leagueId);
  else collapsedLeagues.add(leagueId);
  try { localStorage.setItem('dr_collapsed_leagues', JSON.stringify([...collapsedLeagues])); } catch(_) {}
  // Re-render just this card in-place (no full list rebuild)
  const card = document.querySelector(`[data-lid="${leagueId}"]`);
  if (!card) return;
  const lg = leagueList.find(l => l.league_id === leagueId);
  if (!lg) return;
  const tmp  = document.createElement('div');
  // Detect context by which list the card lives in
  const inWeekly = !!card.closest('#ws-leagues-list');
  const data = (inWeekly ? allLeaguesCache[weeklyCacheKey(leagueId)]
                         : allLeaguesCache[leagueId]) || null;
  tmp.innerHTML = inWeekly
    ? buildWeeklyLeagueCardHtml(lg, data, !data?.loaded)
    : buildLeagueCardHtml(lg, data, !data?.loaded);
  card.replaceWith(tmp.firstElementChild);
}

// Which NFL week the currently-loaded weekly maps belong to.
// MUST be declared before loadWeeklyCached() below: that function assigns it on its
// first line, and a `let` declared afterwards puts it in the temporal dead zone, so
// the assignment threw a ReferenceError straight into the empty catch and every
// restored map was silently dropped. That is why rankings had to be re-uploaded
// on every visit.
let weeklyMapsWeek = null;
let weeklyRanksSavedAt = 0;   // when the loaded rankings were uploaded (ms, for sync)

// Persist/restore from localStorage
(function loadWeeklyCached() {
  try {
    const raw = localStorage.getItem('dr_weekly_rankings');
    if (!raw) return;
    const { v, wk, at, qb, rb, wr, te, def, k, flex } = JSON.parse(raw);
    weeklyMapsWeek = wk ?? null;
    weeklyRanksSavedAt = at || 0;
    // v2 re-keyed the kicker map from last name to team abbreviation. Older payloads hold
    // unusable kicker keys, but every other map is still fine — drop only the kickers.
    const staleK = v !== WEEKLY_CACHE_VERSION;
    weeklyQbMap   = qb   || {};
    weeklyRbMap   = rb   || {};
    weeklyWrMap   = wr   || {};
    weeklyTeMap   = te   || {};
    weeklyDefMap  = def  || {};
    weeklyKMap    = staleK ? {} : (k || {});
    weeklyFlexMap = flex || {};
    weeklyHasRankings = Object.keys(weeklyFlexMap).length > 0 || Object.keys(weeklyQbMap).length > 0;
    if (staleK) saveWeeklyCached();  // re-stamp so this only happens once
    if (weeklyHasRankings) snapshotUploadedRanks();
  } catch(_) {}
  // Restore season-long rankings
  try {
    const sp = localStorage.getItem('dr_season_players');
    if (sp) weeklySeasonPlayers = JSON.parse(sp) || [];
  } catch(_) {}
})();

// ══ Cross-device ranking storage ══════════════════════════════════
// localStorage is per-browser, so a file uploaded on the laptop never reaches the
// phone. Rankings live in two dedicated tables keyed to the signed-in account:
//   weekly_rankings (user_id, season, week)  — the start/sit file
//   season_rankings (user_id, season)        — the season-long file
// See supabase_rankings_migration.sql. Until that migration is run, weekly files
// fall back to the reserved league_id they used to be parked under, and anything
// found there is copied up to the new table on first read.
const TBL_WEEKLY = 'weekly_rankings';
const TBL_SEASON = 'season_rankings';
const weeklySyncKey = (season, week) => `_weekly:${season}:${week}`;
// Weekly cache entries are per league AND per week; the season view keys by league
// id alone, so the two never collide in allLeaguesCache.
const weeklyCacheKey = (lid, wk) => `${lid}@w${wk ?? viewWeek()}`;
const _tableMissing = {};   // table name → true once we learn it isn't there yet

// PostgREST reports an absent table a couple of different ways.
function isMissingTable(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg  = String(err.message || '').toLowerCase();
  return code === '42P01' || code === 'PGRST205'
      || msg.includes('does not exist') || msg.includes('could not find the table');
}
function warnMigration(table) {
  if (_tableMissing[table]) return;
  _tableMissing[table] = true;
  console.warn(`[Rankings] table "${table}" not found — run supabase_rankings_migration.sql. `
             + `Falling back to the legacy location for now.`);
}

async function saveWeeklyRankingsRemote(csvText) {
  if (!currentUser || !weeklyNflWeek) return;
  const stamp = new Date(weeklyRanksSavedAt || Date.now()).toISOString();
  if (!_tableMissing[TBL_WEEKLY]) {
    const { error } = await sb.from(TBL_WEEKLY).upsert({
      user_id: currentUser.id, season: weeklyNflYear, week: weeklyNflWeek,
      csv_data: csvText, updated_at: stamp,
    }, { onConflict: 'user_id,season,week' });
    if (!error) { console.log(`[Rankings] weekly wk${weeklyNflWeek} saved to your account`); return; }
    if (!isMissingTable(error)) { console.warn('[Rankings] weekly save failed:', error.message); return; }
    warnMigration(TBL_WEEKLY);
  }
  const { error } = await sb.from('league_rankings').upsert({
    user_id: currentUser.id, league_id: weeklySyncKey(weeklyNflYear, weeklyNflWeek),
    csv_data: csvText, updated_at: stamp,
  }, { onConflict: 'user_id,league_id' });
  if (error) console.warn('[Rankings] weekly fallback save failed:', error.message);
}

// Pull this week's rankings from the account if they're newer than what's local.
// Returns true if the in-memory maps were replaced.
async function loadWeeklyRankingsRemote() {
  if (!currentUser || !weeklyNflWeek) return false;
  let row = null, fromLegacy = false;
  try {
    if (!_tableMissing[TBL_WEEKLY]) {
      const { data, error } = await sb.from(TBL_WEEKLY)
        .select('csv_data, updated_at')
        .eq('user_id', currentUser.id).eq('season', weeklyNflYear).eq('week', weeklyNflWeek)
        .maybeSingle();
      if (error && !isMissingTable(error)) { console.warn('[Rankings] weekly load failed:', error.message); return false; }
      if (error) warnMigration(TBL_WEEKLY); else row = data || null;
    }
    if (!row) {
      // Either the table isn't there yet, or it is but this week still lives in
      // the old reserved row. Read it, and copy it up if we can.
      const { data } = await sb.from('league_rankings')
        .select('csv_data, updated_at')
        .eq('user_id', currentUser.id)
        .eq('league_id', weeklySyncKey(weeklyNflYear, weeklyNflWeek))
        .maybeSingle();
      if (data?.csv_data) { row = data; fromLegacy = true; }
    }
    if (!row?.csv_data) return false;

    const remoteAt = Date.parse(row.updated_at) || 0;
    const localOk  = weeklyHasRankings && weeklyMapsWeek === weeklyNflWeek;
    if (localOk && remoteAt <= weeklyRanksSavedAt) return false;   // local is current
    return await new Promise(resolve => {
      parseWeeklyAllCsv(row.csv_data, maps => {
        applyWeeklyMaps(maps, remoteAt);
        console.log(`[Rankings] weekly wk${weeklyNflWeek} restored from your account`
                  + (fromLegacy ? ' (legacy row)' : ''));
        // Migrate on read so the old row stops being the source of truth.
        if (fromLegacy && !_tableMissing[TBL_WEEKLY]) saveWeeklyRankingsRemote(row.csv_data);
        resolve(true);
      });
    });
  } catch(e) { console.warn('[Rankings] weekly sync failed:', e.message); return false; }
}

// ── Season-long rankings ────────────────────────────────────────
let seasonRanksSavedAt = (() => { try { return +(localStorage.getItem('dr_season_at') || 0); } catch(_) { return 0; } })();

async function saveSeasonRankingsRemote(csvText) {
  if (!currentUser) return;
  if (_tableMissing[TBL_SEASON]) return;      // nothing to fall back to; stays local
  const { error } = await sb.from(TBL_SEASON).upsert({
    user_id: currentUser.id, season: weeklyNflYear,
    csv_data: csvText, updated_at: new Date(seasonRanksSavedAt || Date.now()).toISOString(),
  }, { onConflict: 'user_id,season' });
  if (!error) { console.log('[Rankings] season list saved to your account'); return; }
  if (isMissingTable(error)) warnMigration(TBL_SEASON);
  else console.warn('[Rankings] season save failed:', error.message);
}

async function loadSeasonRankingsRemote() {
  if (!currentUser || _tableMissing[TBL_SEASON]) return false;
  try {
    const { data, error } = await sb.from(TBL_SEASON)
      .select('csv_data, updated_at')
      .eq('user_id', currentUser.id).eq('season', weeklyNflYear)
      .maybeSingle();
    if (error) { if (isMissingTable(error)) warnMigration(TBL_SEASON);
                 else console.warn('[Rankings] season load failed:', error.message); return false; }
    if (!data?.csv_data) return false;
    const remoteAt = Date.parse(data.updated_at) || 0;
    if (weeklySeasonPlayers.length && remoteAt <= seasonRanksSavedAt) return false;
    return await new Promise(resolve => {
      parseCSVText(data.csv_data, players => {
        if (!players.length) return resolve(false);
        weeklySeasonPlayers = players;
        seasonRanksSavedAt  = remoteAt;
        Object.values(allLeaguesCache).forEach(e => { if (e) delete e._standing; });
        try {
          localStorage.setItem('dr_season_players', JSON.stringify(players.slice(0, 500)));
          localStorage.setItem('dr_season_at', String(remoteAt));
        } catch(_) {}
        updateWeeklySeasonStatus();
        console.log(`[Rankings] season list restored from your account (${players.length} players)`);
        resolve(true);
      }, true);
    });
  } catch(e) { console.warn('[Rankings] season sync failed:', e.message); return false; }
}

// Install a freshly parsed set of maps. Shared by the file upload and the sync pull
// so both paths synthesize flex ranks and stamp the save time identically.
function applyWeeklyMaps(maps, savedAt) {
  if (weeklyHasRankings) {
    weeklyPrevQbMap   = weeklyQbMap;   weeklyPrevRbMap  = weeklyRbMap;
    weeklyPrevWrMap   = weeklyWrMap;   weeklyPrevTeMap  = weeklyTeMap;
    weeklyPrevDefMap  = weeklyDefMap;  weeklyPrevKMap   = weeklyKMap;
    weeklyPrevFlexMap = weeklyFlexMap;
  }
  weeklyQbMap   = maps.qbMap;
  weeklyRbMap   = maps.rbMap;
  weeklyWrMap   = maps.wrMap;
  weeklyTeMap   = maps.teMap;
  weeklyDefMap  = maps.defMap;
  weeklyKMap    = maps.kMap;
  weeklyFlexMap = synthesizeFlexRanks(maps.flexMap,
                    { RB: maps.rbMap, WR: maps.wrMap, TE: maps.teMap });
  weeklyMapsWeek      = weeklyNflWeek ?? weeklyMapsWeek;
  weeklyRanksSavedAt  = savedAt || Date.now();
  weeklyRanksSource   = 'upload';
  snapshotUploadedRanks();
  Object.values(allLeaguesCache).forEach(e => { if (e) delete e._wkStanding; });
  weeklyHasRankings = Object.keys(weeklyFlexMap).length > 0 || Object.keys(weeklyQbMap).length > 0;
  saveWeeklyCached();
  updateWeeklyUploadStatus();
}

// ══ Ranks for a week with no ranking file ════════════════════════════════
// Everything downstream of the rankings consumes RANKS, not points: slotting,
// startable share, standings, the head-to-head model. So for a week you haven't
// ranked, sort Sleeper's projections and emit ranks in that order. "Best
// remaining rank at each slot" then means "most projected points at each slot",
// and the entire pipeline works untouched.
//
// These never overwrite your uploaded file. The upload is snapshotted and
// restored whenever you step back to the live week.
let weeklyRanksSource = 'upload';     // 'upload' | 'projection' | 'none'
let uploadedWeeklyRanks = null;       // your current-week file, held aside
const _synthRankCache = {};           // "week:scoring" → maps

function snapshotUploadedRanks() {
  uploadedWeeklyRanks = { qb: weeklyQbMap, rb: weeklyRbMap, wr: weeklyWrMap, te: weeklyTeMap,
                          def: weeklyDefMap, k: weeklyKMap, flex: weeklyFlexMap,
                          week: weeklyMapsWeek, at: weeklyRanksSavedAt };
}

function sleeperFullName(pid, norm) {
  // Sleeper's team-defense records carry first_name/last_name ("Seattle"/"Seahawks")
  // but no full_name, so ensureSleeperDb's `if (!p.full_name) continue` skips them and
  // sleeperById never gets an entry. Rebuild the name the way the ranking CSV spells it
  // ("Seattle Seahawks") so projected weeks read the same as uploaded ones.
  const byName = norm ? sleeperByName[norm]?.fullName : null;
  if (byName) return byName;
  const raw = _sleeperRawPlayers?.[pid];
  if (raw) {
    if (raw.full_name) return raw.full_name;
    const built = [raw.first_name, raw.last_name].filter(Boolean).join(' ').trim();
    if (built) return built;
  }
  return norm ? toTitleCase(norm) : String(pid);
}

function synthRanksFromProjections(projections, week) {
  const rows = [];
  Object.entries(projections || {}).forEach(([pid, pts]) => {
    if (!(pts > 0)) return;                                   // bye or no projection
    const pos  = sleeperByName[sleeperById[pid]]?.pos || _sleeperRawPlayers?.[pid]?.position;
    if (!pos) return;
    const norm = sleeperById[pid];
    const team = toSleeperAbbr(sleeperByName[norm]?.team || _sleeperRawPlayers?.[pid]?.team || '');
    rows.push({ pid, norm, pos, team, pts, name: sleeperFullName(pid, norm) });
  });
  const tierOf = r => Math.min(9, Math.ceil(r / 12));
  const mk = (filter, keyFn) => {
    const out = {};
    rows.filter(filter).sort((a, b) => b.pts - a.pts).forEach((r, i) => {
      const key = keyFn(r); if (!key || out[key]) return;
      out[key] = { rank: i + 1, tier: tierOf(i + 1), name: r.name, pos: r.pos, team: r.team,
                   opp: weeklyGameOpp[r.team] || '', total: null, matchup: null,
                   projected: true, projPts: r.pts };
    });
    return out;
  };
  const isFlex = r => ['RB','WR','TE'].includes(r.pos);
  return {
    qbMap:   mk(r => r.pos === 'QB', r => r.norm),
    rbMap:   mk(r => r.pos === 'RB', r => r.norm),
    wrMap:   mk(r => r.pos === 'WR', r => r.norm),
    teMap:   mk(r => r.pos === 'TE', r => r.norm),
    flexMap: mk(isFlex,              r => r.norm),
    defMap:  mk(r => r.pos === 'DEF', r => r.team || r.pid),
    kMap:    mk(r => r.pos === 'K',   r => r.team),
    source:  'projection', week,
  };
}

// Put the right rank set behind the globals for the week being viewed.
function activateRanksForWeek(week, projections, scoringKey) {
  if (week === weeklyNflWeek) {
    if (uploadedWeeklyRanks) {
      ({ qb: weeklyQbMap, rb: weeklyRbMap, wr: weeklyWrMap, te: weeklyTeMap,
         def: weeklyDefMap, k: weeklyKMap, flex: weeklyFlexMap } = uploadedWeeklyRanks);
      weeklyMapsWeek      = uploadedWeeklyRanks.week;
      weeklyRanksSavedAt  = uploadedWeeklyRanks.at;
      weeklyHasRankings   = Object.keys(weeklyFlexMap).length > 0 || Object.keys(weeklyQbMap).length > 0;
      weeklyRanksSource   = 'upload';
      return;
    }
    // No file for the live week — fall through and project it like any other.
  }
  const key = `${week}:${scoringKey || 'pts_half_ppr'}`;
  const m = _synthRankCache[key] || (_synthRankCache[key] = synthRanksFromProjections(projections, week));
  weeklyQbMap = m.qbMap; weeklyRbMap = m.rbMap; weeklyWrMap = m.wrMap; weeklyTeMap = m.teMap;
  weeklyDefMap = m.defMap; weeklyKMap = m.kMap; weeklyFlexMap = m.flexMap;
  weeklyMapsWeek    = week;
  weeklyHasRankings = Object.keys(weeklyFlexMap).length > 0;
  weeklyRanksSource = weeklyHasRankings ? 'projection' : 'none';
}

function saveWeeklyCached() {
  try { localStorage.setItem('dr_weekly_rankings', JSON.stringify({ v: WEEKLY_CACHE_VERSION, wk: weeklyMapsWeek, at: weeklyRanksSavedAt, qb: weeklyQbMap, rb: weeklyRbMap, wr: weeklyWrMap, te: weeklyTeMap, def: weeklyDefMap, k: weeklyKMap, flex: weeklyFlexMap })); } catch(e) { console.warn('[Rankings] could not save weekly maps to localStorage:', e?.message); }
}

// Matchup scale: 1 = best matchup (easiest), 32 = worst (hardest)
function matchupColor(m) {
  if (m == null) return '#374151';
  if (m <= 10) return '#22c55e';   // great: opponent D is bottom-10 vs pos
  if (m <= 21) return '#eab308';   // neutral
  return '#ef4444';                 // tough: opponent D is top-10 vs pos
}
function matchupLabel(m) {
  if (m == null) return '?';
  if (m <= 10) return 'Easy';
  if (m <= 21) return 'Neutral';
  return 'Tough';
}

// Name lookup in weekly maps (tries norm + aliases)
// Kickers are keyed by team, not by name (the source file gives last names only).
function teamOfPid(pid) {
  const norm  = sleeperById[pid];
  const sInfo = norm ? sleeperByName[norm] : null;
  const raw   = sInfo?.team || _sleeperRawPlayers?.[pid]?.team || '';
  return raw ? toSleeperAbbr(String(raw).toUpperCase()) : null;
}
function lookupWeeklyK(pidOrTeam) {
  if (!pidOrTeam) return null;
  const direct = weeklyKMap[toSleeperAbbr(String(pidOrTeam).toUpperCase())];
  if (direct) return direct;
  const t = teamOfPid(pidOrTeam);
  return t ? (weeklyKMap[t] || null) : null;
}
// Set of team abbreviations whose kicker is already on someone's roster.
function rosteredKickerTeams(rosters) {
  const set = new Set();
  (rosters || []).forEach(r => (r.players || []).forEach(pid => {
    const norm = sleeperById[pid];
    const pos  = (norm ? sleeperByName[norm]?.pos : null) || _sleeperRawPlayers?.[pid]?.position;
    if (pos !== 'K') return;
    const t = teamOfPid(pid);
    if (t) set.add(t);
  }));
  return set;
}
// The source gives "Aubrey"; prefer Sleeper's full name for that team's kicker when we have it.
function kickerDisplayName(entry) {
  if (!entry) return '';
  for (const [key, info] of Object.entries(sleeperByName)) {
    if (info.pos !== 'K' || !info.team) continue;
    if (toSleeperAbbr(info.team.toUpperCase()) !== entry.team) continue;
    if (key.split(' ').slice(-1)[0] === entry.lastNorm) return info.fullName || entry.name;
  }
  return `${entry.name} (${entry.team})`;
}

function lookupWeekly(name, norm, map) {
  if (!map) return null;
  const n = normName(name);
  return map[n]
      || (norm ? map[norm] : null)
      || (NAME_ALIASES[n] ? map[NAME_ALIASES[n]] : null)
      || (norm && NAME_ALIASES[norm] ? map[NAME_ALIASES[norm]] : null)
      || null;
}

// NFL team full name → Sleeper abbreviation (for DEF lookup)
const NFL_TEAM_FULL_TO_ABBR = {
  'Arizona Cardinals':'ARI','Atlanta Falcons':'ATL','Baltimore Ravens':'BAL',
  'Buffalo Bills':'BUF','Carolina Panthers':'CAR','Chicago Bears':'CHI',
  'Cincinnati Bengals':'CIN','Cleveland Browns':'CLE','Dallas Cowboys':'DAL',
  'Denver Broncos':'DEN','Detroit Lions':'DET','Green Bay Packers':'GB',
  'Houston Texans':'HOU','Indianapolis Colts':'IND','Jacksonville Jaguars':'JAC',
  'Kansas City Chiefs':'KC','Las Vegas Raiders':'LV','Los Angeles Chargers':'LAC',
  'Los Angeles Rams':'LAR','Miami Dolphins':'MIA','Minnesota Vikings':'MIN',
  'New England Patriots':'NE','New Orleans Saints':'NO','New York Giants':'NYG',
  'New York Jets':'NYJ','Philadelphia Eagles':'PHI','Pittsburgh Steelers':'PIT',
  'San Francisco 49ers':'SF','Seattle Seahawks':'SEA','Tampa Bay Buccaneers':'TB',
  'Tennessee Titans':'TEN','Washington Commanders':'WAS'
};

// Parse all.csv: wide format with QB/RB/WR/TE/DEF/FLEX/K column groups in each row
function parseWeeklyAllCsv(text, callback) {
  Papa.parse(text, { header: true, skipEmptyLines: true, complete: result => {
    const qbMap = {}, rbMap = {}, wrMap = {}, teMap = {}, defMap = {}, kMap = {}, flexMap = {};
    const g = (r, n) => (r[n] || '').trim();
    result.data.forEach(r => {
      const qbName = g(r,'QB Player'); if (qbName) {
        const key = normName(qbName); if (key)
          qbMap[key] = { rank: parseInt(g(r,'QB Rank'))||99, tier: parseInt(g(r,'QB Tier'))||5, name: qbName,
            team: g(r,'QB Team').toUpperCase(), opp: g(r,'QB Opponent').toUpperCase(),
            total: parseFloat(g(r,'QB Total'))||null, matchup: parseInt(g(r,'QB Matchup'))||null };
      }
      const rbName = g(r,'RB Player'); if (rbName) {
        const key = normName(rbName); if (key)
          rbMap[key] = { rank: parseInt(g(r,'RB Rank'))||999, tier: parseInt(g(r,'RB Tier'))||9, name: rbName,
            team: g(r,'RB Team').toUpperCase(), opp: g(r,'RB Opponent').toUpperCase(),
            total: parseFloat(g(r,'RB Total'))||null, matchup: parseInt(g(r,'RB Matchup'))||null };
      }
      const wrName = g(r,'WR Player'); if (wrName) {
        const key = normName(wrName); if (key)
          wrMap[key] = { rank: parseInt(g(r,'WR Rank'))||999, tier: parseInt(g(r,'WR Tier'))||9, name: wrName,
            team: g(r,'WR Team').toUpperCase(), opp: g(r,'WR Opponent').toUpperCase(),
            total: parseFloat(g(r,'WR Total'))||null, matchup: parseInt(g(r,'WR Matchup'))||null };
      }
      const teName = g(r,'TE Player'); if (teName) {
        const key = normName(teName); if (key)
          teMap[key] = { rank: parseInt(g(r,'TE Rank'))||999, tier: parseInt(g(r,'TE Tier'))||9, name: teName,
            team: g(r,'TE Team').toUpperCase(), opp: g(r,'TE Opponent').toUpperCase(),
            total: parseFloat(g(r,'TE Total'))||null, matchup: parseInt(g(r,'TE Matchup'))||null };
      }
      const defTeam = g(r,'DEF Team'); if (defTeam) {
        const raw  = NFL_TEAM_FULL_TO_ABBR[defTeam] || defTeam.toUpperCase();
        const abbr = toSleeperAbbr(raw);   // normalize JAX→JAC, WSH→WAS, etc.
        defMap[abbr] = { rank: parseInt(g(r,'DEF Rank'))||32, tier: parseInt(g(r,'DEF Tier'))||5,
          name: defTeam, opp: g(r,'DEF Opponent').toUpperCase(), spread: parseFloat(g(r,'DEF Spread'))||null };
      }
      const flexName = g(r,'FLEX Player'); if (flexName) {
        const key = normName(flexName); if (key)
          flexMap[key] = { rank: parseInt(g(r,'FLEX Rank'))||999, pos: g(r,'FLEX Pos').toUpperCase(), name: flexName,
            team: g(r,'FLEX Team').toUpperCase(), opp: g(r,'FLEX Opponent').toUpperCase(),
            total: parseFloat(g(r,'FLEX Total'))||null, matchup: parseInt(g(r,'FLEX Matchup'))||null };
      }
      // The K Player column carries a LAST NAME ONLY ("Aubrey", "Bass", "Loop"), so it can
      // never be matched against Sleeper's full names. Kickers are one per team, so key this
      // map by team abbreviation the same way DEF is — no name matching involved.
      const kName = g(r,'K Player'); if (kName) {
        const kAbbr = toSleeperAbbr(g(r,'K Team').toUpperCase());
        if (kAbbr)
          kMap[kAbbr] = { rank: parseInt(g(r,'K Rank'))||32, name: kName, lastNorm: normName(kName),
            team: kAbbr, projection: parseFloat(g(r,'K Projection'))||null,
            opp: g(r,'K Opponent').toUpperCase() };
      }
    });
    callback({ qbMap, rbMap, wrMap, teMap, defMap, kMap, flexMap });
  }});
}

// ── Flex ranks for players the FLEX list doesn't reach ─────────────────────
// The FLEX column is a top-N merge of RB/WR/TE, but the positional columns run deeper
// (e.g. RB to 50 while only RB1–36 reach the flex 100). Those deeper players had no flex
// rank at all, so a weak starter silently vanished from the team average instead of
// dragging it down. Give each one an estimated flex rank.
//
// Method: past the cut, one positional step is worth SEVERAL flex steps, because the
// other positions are interleaving. Measure each position's local slope from the last
// few of its players that DID make the flex list, extrapolate, then re-rank the whole
// overflow into one sequence continuing the flex list. That keeps positional order,
// interleaves positions correctly, and leaves no ties.
const SYNTH_SLOPE_WINDOW = 10;
function synthesizeFlexRanks(flexMap, posMaps) {
  const N = Object.keys(flexMap || {}).length;
  if (!N) return flexMap;
  const out = { ...flexMap };
  const overflow = [];

  ['RB','WR','TE'].forEach(pos => {
    const map = posMaps[pos] || {};
    // (positional rank → flex rank) for this position's players that made the flex list
    const paired = [];
    Object.entries(map).forEach(([key, e]) => {
      const fe = flexMap[key];
      if (fe?.rank != null && e?.rank != null) paired.push([e.rank, fe.rank]);
    });
    if (paired.length < 2) return;                  // can't fit a slope; leave them unranked
    paired.sort((a, b) => a[0] - b[0]);
    const tail  = paired.slice(-SYNTH_SLOPE_WINDOW);
    const dPos  = tail[tail.length - 1][0] - tail[0][0];
    const dFlex = tail[tail.length - 1][1] - tail[0][1];
    const slope = dPos > 0 ? Math.max(1, dFlex / dPos) : 1;
    const [lastPos, lastFlex] = paired[paired.length - 1];

    Object.entries(map).forEach(([key, e]) => {
      if (out[key] || e?.rank == null) return;      // already has a real flex rank
      overflow.push({ key, pos, e, est: lastFlex + slope * (e.rank - lastPos) });
    });
  });

  // One merged sequence continuing the real list — dense, no ties.
  overflow.sort((a, b) => a.est - b.est);
  overflow.forEach((o, i) => {
    out[o.key] = {
      rank: N + 1 + i, pos: o.pos, name: o.e.name,
      team: o.e.team || '', opp: o.e.opp || '',
      total: o.e.total ?? null, matchup: o.e.matchup ?? null,
      posRank: o.e.rank, synthetic: true,
    };
  });
  if (overflow.length) {
    console.log(`[Weekly] estimated flex rank for ${overflow.length} deep positional player(s) `
              + `(#${N + 1}–#${N + overflow.length})`);
  }
  return out;
}

// ── Keep the uploaded weekly file itself, not just the maps built from it ──────────────────────
// The processed maps live in localStorage tied to a cache version, and a full or unavailable localStorage fails silently.
// The raw CSV is small, so it is also kept in IndexedDB (and localStorage as a second copy) and re-parsed on load when the
// maps are missing or belong to another week. Code changes to the map shape then never force a re-upload.
const WEEKLY_CSV_LS = 'dr_weekly_csv_v1';
async function persistWeeklyCsvLocal(csvText) {
  const rec = { season: weeklyNflYear, week: weeklyNflWeek, at: weeklyRanksSavedAt || Date.now(), csv: csvText };
  let ok = false;
  try { await _idbSet('weekly_csv', rec); ok = true; } catch (_) {}
  try { localStorage.setItem(WEEKLY_CSV_LS, JSON.stringify(rec)); ok = true; } catch (_) {}
  if (!ok) showToast('Could not keep your rankings file in this browser (storage full or blocked)');
  return ok;
}
async function restoreWeeklyCsvLocal() {
  if (!weeklyNflWeek || (weeklyHasRankings && weeklyMapsWeek === weeklyNflWeek)) return false;
  let rec = null;
  try { rec = await _idbGet('weekly_csv'); } catch (_) {}
  if (!rec) { try { rec = JSON.parse(localStorage.getItem(WEEKLY_CSV_LS) || 'null'); } catch (_) {} }
  if (!rec?.csv || rec.week !== weeklyNflWeek || rec.season !== weeklyNflYear) return false;
  return await new Promise(resolve => parseWeeklyAllCsv(rec.csv, maps => {
    applyWeeklyMaps(maps, rec.at);
    console.log(`[Rankings] weekly wk${weeklyNflWeek} restored from this browser's saved file`);
    resolve(true);
  }));
}

function onWeeklyAllUpload(evt) {
  const file = evt.target.files?.[0]; evt.target.value = ''; if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const csvText = e.target.result;
    parseWeeklyAllCsv(csvText, async maps => {
      // Keep kickoff/lock data fresh on every upload.
      if (weeklyNflWeek) { try { await fetchGameKickoffs(weeklyNflWeek, weeklyNflYear); } catch(_) {} }
      // Rankings evolve through the week — the newest upload always wins outright.
      // Players who already played need no carried-forward rank: they are locked from
      // Sleeper/ESPN and rendered with their actual score instead.
      applyWeeklyMaps(maps, Date.now());
      persistWeeklyCsvLocal(csvText);
      saveWeeklyRankingsRemote(csvText);     // follow the account to other devices
      if (weeklyHasRankings) { renderWeeklySummary(); rebuildSummaryBar("ws"); }
    });
  };
  reader.readAsText(file);
}

function onWeeklySeasonUpload(evt) {
  const file = evt.target.files?.[0]; evt.target.value = ''; if (!file) return;
  const statusEl = document.getElementById('ws-season-status');
  if (statusEl) { statusEl.textContent = 'Parsing…'; statusEl.className = 'ls-upload-status'; }
  const reader = new FileReader();
  reader.onload = e => {
    parseCSVText(e.target.result, players => {
      if (!players.length) {
        if (statusEl) statusEl.textContent = 'No players found in file';
        return;
      }
      // Snapshot before overwriting
      if (weeklySeasonPlayers.length) {
        weeklyPrevSeasonMap = {};
        weeklySeasonPlayers.forEach(sp => { weeklyPrevSeasonMap[normName(sp.name)] = sp.ov; });
      }
      weeklySeasonPlayers = players;
      seasonRanksSavedAt  = Date.now();
      Object.values(allLeaguesCache).forEach(e => { if (e) delete e._standing; });
      try {
        localStorage.setItem('dr_season_players', JSON.stringify(players.slice(0, 500)));
        localStorage.setItem('dr_season_at', String(seasonRanksSavedAt));
      } catch(_) {}
      saveSeasonRankingsRemote(e.target.result);   // follow the account to other devices
      updateWeeklySeasonStatus();
      if (weeklyHasRankings) { renderWeeklySummary(); rebuildSummaryBar("ws"); }
    }, true);
  };
  reader.readAsText(file);
}

function updateWeeklySeasonStatus() {
  const el = document.getElementById('ws-season-status'); if (!el) return;
  if (weeklySeasonPlayers.length) {
    el.textContent = `✓ ${weeklySeasonPlayers.length} players (season)`;
    el.className   = 'ls-upload-status ok';
  } else {
    el.textContent = 'No season rankings loaded';
    el.className   = 'ls-upload-status';
  }
}

function updateWeeklyUploadStatus() {
  const el = document.getElementById('ws-upload-status'); if (!el) return;
  if (weeklyHasRankings) {
    const parts = [
      Object.keys(weeklyQbMap).length   ? `${Object.keys(weeklyQbMap).length} QB`    : '',
      Object.keys(weeklyFlexMap).length ? `${Object.keys(weeklyFlexMap).length} Flex` : '',
      Object.keys(weeklyDefMap).length  ? `${Object.keys(weeklyDefMap).length} DEF`   : '',
      Object.keys(weeklyKMap).length    ? `${Object.keys(weeklyKMap).length} K`       : '',
    ].filter(Boolean);
    // Only nag about a stale file on the live week — on any other week the ranks
    // are projection-derived by design, which the mode badge already says.
    if (!isLiveWeek()) {
      el.textContent = weeklyRanksSource === 'projection'
        ? `Week ${viewWeek()} ranked from Sleeper projections`
        : `✓ ${parts.join(' · ')}`;
      el.className = 'ls-upload-status';
      return;
    }
    const stale = weeklyMapsWeek != null && weeklyNflWeek != null && weeklyMapsWeek !== weeklyNflWeek;
    el.textContent = stale
      ? `⚠ Rankings are from week ${weeklyMapsWeek} — upload week ${weeklyNflWeek}`
      : `✓ ${parts.join(' · ')}`;
    el.className   = stale ? 'ls-upload-status' : 'ls-upload-status ok';
  } else {
    el.textContent = 'Upload weekly rankings CSV to see recommendations';
    el.className   = 'ls-upload-status';
  }
}

// Assign slots using weekly rank (positional first, then FLEX by overall rank)
function assignWeeklySlots(players, rosterPositions, lockedSlotMap) {
  // lockedSlotMap: {pid → slot} — starters whose game has already started; keep them in-place
  lockedSlotMap = lockedSlotMap || {};
  const avail = players.map(p => ({ ...p }));
  const used  = new Set();
  const starters = [];

  // Pre-place locked starters in their actual Sleeper slots
  avail.forEach(p => {
    const slot = lockedSlotMap[p.pid];
    if (slot != null) { used.add(p.pid); p.slot = slot; p.bench = false; starters.push(p); }
  });

  // Track how many of each slot remain open after locked pre-placement
  const remainingBySlot = {};
  (rosterPositions || []).forEach(s => { if (s !== 'BN' && s !== 'IR') remainingBySlot[s] = (remainingBySlot[s] || 0) + 1; });
  Object.values(lockedSlotMap).forEach(s => { if (remainingBySlot[s] != null) remainingBySlot[s]--; });

  // Null-aware sort: ranked players always beat unranked; among equal nulls use fallback key
  function pickBest(pred, rankKey, fallbackKey) {
    const cands = avail.filter(p => !used.has(p.pid) && pred(p));
    if (!cands.length) return null;
    cands.sort((a, b) => {
      // Kept out for the week (bye, or flagged out with no weekly rank) — never preferred.
      // A flagged player who IS ranked competes on rank like anyone else.
      const aSide = playerSidelined(a), bSide = playerSidelined(b);
      if (aSide !== bSide) return aSide ? 1 : -1;
      const aR = a[rankKey], bR = b[rankKey];
      if (aR != null && bR != null) return aR - bR;
      if (aR != null) return -1;
      if (bR != null) return 1;
      if (fallbackKey) {
        const aF = a[fallbackKey], bF = b[fallbackKey];
        if (aF != null && bF != null) return aF - bF;
        if (aF != null) return -1;
        if (bF != null) return 1;
      }
      // Nobody here is ranked (common for QBs in superflex — the QB list only runs
      // ~25 deep). A real manager starts whoever is projected highest, so do that
      // rather than falling back on roster order.
      return (b.projPts ?? 0) - (a.projPts ?? 0);
    });
    used.add(cands[0].pid); return cands[0];
  }

  (rosterPositions || []).forEach(slot => {
    if (slot === 'BN' || slot === 'IR') return;
    if ((remainingBySlot[slot] || 0) <= 0) return; // filled by locked player
    remainingBySlot[slot]--;
    let p = null;
    if      (slot === 'QB')         p = pickBest(p => p.pos === 'QB',                         'qbRank');
    else if (slot === 'RB')         p = pickBest(p => p.pos === 'RB',                         'flexRank', 'posRank');
    else if (slot === 'WR')         p = pickBest(p => p.pos === 'WR',                         'flexRank', 'posRank');
    else if (slot === 'TE')         p = pickBest(p => p.pos === 'TE',                         'flexRank', 'posRank');
    else if (slot === 'K')          p = pickBest(p => p.pos === 'K',                           'kRank');
    else if (slot === 'DEF')        p = pickBest(p => p.pos === 'DEF',                         'defRank');
    else if (slot === 'FLEX')       p = pickBest(p => ['RB','WR','TE'].includes(p.pos),        'flexRank', 'posRank');
    else if (slot === 'SUPER_FLEX') {
      // A superflex is a QB slot until you genuinely run out of QBs. Only QBs with
      // a real projection count — one on bye, or carrying no projection, is not an
      // option, however he is ranked. (A QB flagged out but holding a weekly rank
      // counts too: his rank says he plays.) A flex player fills in only when no
      // such QB remains, even if he would project higher.
      // Safeguard: if NOTHING on this roster has a projection (API gap), fall back
      // to plain rank-based QB priority rather than handing the slot to a flex.
      const anyProjection = avail.some(x => (x.projPts ?? 0) > 0);
      p = anyProjection
        ? pickBest(x => x.pos === 'QB' && ((x.projPts ?? 0) > 0 || (x.out && !playerSidelined(x))), 'qbRank')
        : pickBest(x => x.pos === 'QB', 'qbRank');
      if (!p) p = pickBest(x => ['RB','WR','TE'].includes(x.pos), 'flexRank', 'posRank');
    }
    else if (slot === 'REC_FLEX')   p = pickBest(p => ['WR','TE'].includes(p.pos),             'flexRank', 'posRank');
    else if (slot === 'WRRB_FLEX')  p = pickBest(p => ['WR','RB'].includes(p.pos),             'flexRank', 'posRank');
    if (p) { p.slot = slot; p.bench = false; starters.push(p); }
  });
  avail.filter(p => !used.has(p.pid)).forEach(p => { p.slot = 'BN'; p.bench = true; starters.push(p); });
  return starters;
}

// Return set of PIDs for bench players that rank better than a starter they can actually replace.
// A bench player only gets flagged if there's a worse-ranked starter occupying a slot they're eligible for.
const FLEX_SLOTS = new Set(['FLEX','SUPER_FLEX','REC_FLEX','WRRB_FLEX']);
function getUpgradePids(slotted) {
  const starters = slotted.filter(p => !p.bench);
  const upgrades = new Set();

  slotted.filter(p => p.bench).forEach(bp => {
    if (bp.gameStarted) return; // can't swap in — game already started
    if (bp.pos === 'QB') {
      if (bp.qbRank == null) return;
      const canReplace = starters.some(s => s.pos === 'QB' && !s.locked && (s.qbRank ?? 999) > (bp.qbRank ?? 9999));
      if (canReplace) upgrades.add(bp.pid);
      return;
    }
    if (bp.pos === 'DEF') {
      if (bp.defRank == null) return;
      const canReplace = starters.some(s => s.pos === 'DEF' && !s.locked && (s.defRank ?? 999) > (bp.defRank ?? 9999));
      if (canReplace) upgrades.add(bp.pid);
      return;
    }
    if (bp.pos === 'K') {
      if (bp.kRank == null) return;
      const canReplace = starters.some(s => s.pos === 'K' && !s.locked && (s.kRank ?? 999) > (bp.kRank ?? 9999));
      if (canReplace) upgrades.add(bp.pid);
      return;
    }
    if (!['RB','WR','TE'].includes(bp.pos) || (bp.flexRank == null && bp.posRank == null)) return;
    // Can replace a same-position starter in a positional slot (RB/WR/TE)
    // Prefer flexRank comparison; fall back to posRank vs posRank for positional-only players
    const posReplace = starters.some(s => {
      if (s.pos !== bp.pos || FLEX_SLOTS.has(s.slot)) return false;
      if (s.locked) return false; // already played — cannot be swapped out
      if (s.flexRank == null && s.posRank == null) return true; // unranked starter is replaceable
      if (bp.flexRank != null && s.flexRank != null) return s.flexRank > bp.flexRank;
      if (bp.posRank != null && s.posRank != null) return s.posRank > bp.posRank;
      return false;
    });
    if (posReplace) { upgrades.add(bp.pid); return; }
    // Can replace the occupant of a flex slot if bench player ranks better than that specific occupant
    const flexReplace = starters.some(s =>
      FLEX_SLOTS.has(s.slot) &&
      !s.locked &&
      ['RB','WR','TE'].includes(s.pos) &&
      (s.flexRank ?? 999) > (bp.flexRank ?? 9999)
    );
    if (flexReplace) upgrades.add(bp.pid);
  });
  return upgrades;
}

/// Build rank chip: colored by position. QB → tier chip (only if ranked); flex → rank # with pos color.
// Matchup quality is visible from the ENV bar color; chip = quick pos + rank ID.
function buildWeeklyRankChip(p) {
  const posBg = POS_CHIP_COLOR[p.pos] || '#374151';
  const dash  = `<span style="min-width:38px;font-size:11px;color:#374151;flex-shrink:0">—</span>`;

  // Outlined season chip — same style as waiver season section
  const seasonFallback = (() => {
    if (p.seasonOv == null) return null;
    const ov = p.seasonOv, tier = p.seasonTier ?? null;
    const chipBg = posBg + '55';
    const inner = tier != null
      ? `<span style="padding:2px 5px;font-size:10px;font-weight:800;color:#fff">T${tier}</span><span style="width:1px;background:rgba(255,255,255,0.25);align-self:stretch"></span><span style="padding:2px 5px;font-size:10px;font-weight:800;color:#e2e8f0">#${ov}</span>`
      : `<span style="padding:2px 6px;font-size:10px;font-weight:800;color:#fff">#${ov}</span>`;
    return `<span style="display:inline-flex;align-items:center;background:${chipBg};border:1px solid ${posBg};border-radius:4px;overflow:hidden;flex-shrink:0;min-width:${tier != null ? 52 : 36}px" title="Season rank #${ov}${tier ? ' · Tier '+tier : ''} (no weekly rank)">${inner}</span>`;
  })();

  // Split chip: "TX | #Y" — tier left, rank right, shared background
  const splitChip = (tier, rank, tip) => {
    const tierPart = tier != null ? `<span style="padding:2px 5px;font-size:10px;font-weight:800;color:#fff">T${tier}</span>` : '';
    const divider  = tier != null && rank != null ? `<span style="width:1px;background:rgba(255,255,255,0.3);align-self:stretch"></span>` : '';
    const rankPart = rank != null ? `<span style="padding:2px 5px;font-size:10px;font-weight:800;color:rgba(255,255,255,0.82)">#${rank}</span>` : '';
    return `<span style="display:inline-flex;align-items:center;background:${posBg};border-radius:4px;overflow:hidden;flex-shrink:0;min-width:52px" title="${tip}">${tierPart}${divider}${rankPart}</span>`;
  };
  // Solo chip (K — no tier): plain #rank
  const soloChip = (label, tip) =>
    `<span style="display:inline-flex;align-items:center;background:${posBg};border-radius:4px;overflow:hidden;flex-shrink:0;min-width:36px" title="${tip}"><span style="padding:2px 6px;font-size:10px;font-weight:800;color:#fff">${label}</span></span>`;

  if (p.pos === 'QB') {
    if (p.qbRank == null) return seasonFallback ?? dash;
    const tier = p.qbTier ?? null;
    const matchTip = p.matchup != null ? ` · matchup ${p.matchup}/32 (${matchupLabel(p.matchup)})` : '';
    return splitChip(tier, p.qbRank, `QB${tier ? ` Tier ${tier}` : ''} · Rank #${p.qbRank}${matchTip}`);
  }
  if (p.pos === 'DEF') {
    if (p.defRank == null) return seasonFallback ?? dash;
    const tier = p.defTier ?? null;
    const spreadStr = p.defSpread != null ? ` · spread ${p.defSpread > 0 ? '+' : ''}${p.defSpread}` : '';
    return splitChip(tier, p.defRank, `DEF Rank #${p.defRank}${tier ? ` · Tier ${tier}` : ''}${p.opp ? ` · vs ${p.opp}` : ''}${spreadStr}`);
  }
  if (p.pos === 'K') {
    if (p.kRank == null) return seasonFallback ?? dash;
    return soloChip(`#${p.kRank}`, `K Rank #${p.kRank}${p.kProjection != null ? ` · Proj ${p.kProjection.toFixed(1)}` : ''}${p.opp ? ` · vs ${p.opp}` : ''}`);
  }
  // RB / WR / TE — show flex rank for easy cross-position comparison; pos tier/rank in tooltip
  const flexRank = p.flexRank;
  if (flexRank == null && p.posRank == null) return seasonFallback ?? dash;
  const matchTip = p.matchup != null ? ` · vs ${p.opp||'?'} matchup ${p.matchup}/32 (${matchupLabel(p.matchup)})` : '';
  const posTip   = p.posRank != null ? ` · ${p.pos}${p.posTier ? ` T${p.posTier}` : ''} #${p.posRank}` : '';
  if (flexRank != null) {
    // "~" marks a rank we estimated because this player sits past the end of the
    // FLEX list — real enough to rank against, but not sourced.
    const est = p.flexSynthetic ? '~' : '';
    const tip = p.flexSynthetic
      ? `Flex ~#${flexRank} (estimated — beyond the FLEX list)${posTip}${matchTip}`
      : `Flex #${flexRank}${posTip}${matchTip}`;
    return soloChip(`${est}#${flexRank}`, tip);
  }
  // Has positional rank only (not in flex map) — show "POS#N" explicitly
  const tip = `${p.pos}${p.posTier ? ` T${p.posTier}` : ''} #${p.posRank}${matchTip}`;
  return soloChip(`${p.pos}#${p.posRank}`, tip);
}

// ── Rank vs projection sanity check ───────────────────────────────
// Your rankings and Sleeper's projections are independent opinions. When they
// disagree sharply it usually means one of them is stale, and that's worth seeing:
//   · well ranked but barely projected  → probably hurt, benched, or on bye
//   · unranked but heavily projected     → the ranking file missed a real starter
// Returns a short note, or '' when the two broadly agree.
const SANITY_STARTABLE_RANK = 40;   // "your rankings say startable"
const SANITY_LOW_PROJ       = 4;    // points
const SANITY_HIGH_PROJ      = 12;
function rankProjectionMismatch(p) {
  if (p.locked || p.gameStarted || p.out) return '';         // already explained
  const proj = p.projPts;
  if (proj == null) return '';                                // nothing to compare
  const rank = p.qbRank ?? (p.flexSynthetic ? null : p.flexRank);
  if (rank != null && rank <= SANITY_STARTABLE_RANK && proj < SANITY_LOW_PROJ) {
    return `Ranked #${rank} but projected only ${proj.toFixed(1)} — check he is playing`;
  }
  if (rank == null && proj >= SANITY_HIGH_PROJ) {
    return `Projected ${proj.toFixed(1)} but missing from your rankings`;
  }
  return '';
}

// Weekly player row
// Today's kickoff windows across the whole NFL slate: kickoffs less than 90 minutes apart share a window. Earlier windows get
// warmer colors, later ones cooler (gold, lime, cyan, indigo), and the first window keeps the original gold. At most 4 windows.
const TODAY_WINDOW_COLORS = [[230, 180, 34], [132, 204, 22], [34, 211, 238], [129, 140, 248]];
function todayWindowIndex(ko) {
  const day = new Date().toDateString();
  const times = [...new Set(Object.values(weeklyGameKickoffs).filter(t => t != null && new Date(t).toDateString() === day))].sort((a, b) => a - b);
  let idx = -1, last = null, found = 0;
  times.forEach(t => { if (last == null || t - last >= 90 * 60 * 1000) idx++; last = t; if (t === ko) found = idx; });
  return Math.min(found, TODAY_WINDOW_COLORS.length - 1);
}
// { ko, rgb } when this player's team plays TODAY (local calendar day) and the game is not final yet, else null.
function playsTodayKickoff(pid) {
  if (weekRegime() !== 'current') return null;
  const team = lockTeamOfPid(pid);
  const ko = team ? weeklyGameKickoffs[team] : null;
  if (ko == null) return null;
  if (new Date(ko).toDateString() !== new Date().toDateString()) return null;
  if (weeklyGameStates[team] === 'post') return null;
  return { ko, rgb: TODAY_WINDOW_COLORS[todayWindowIndex(ko)] };
}

function weeklyPlayerRow(p, isUpgrade, upgradeLabel, markToday) {
  const dn = displayName(p.name);
  const today = markToday && !p.out ? playsTodayKickoff(p.pid) : null;
  const todayKo = today ? today.ko : null;
  const tc = today ? today.rgb.join(',') : '';
  const tTime = todayKo ? new Date(todayKo).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const todayTag = todayKo ? `<span style="font-size:9px;font-weight:800;color:#111;background:rgb(${tc});border-radius:3px;padding:1px 5px;flex-shrink:0" title="Plays today: kickoff ${escHtml(tTime)}">TODAY ${escHtml(tTime.replace(' ', '').toLowerCase())}</span>` : '';
  const todayStyle = todayKo ? `box-shadow:inset 0 0 0 1.5px rgb(${tc});background:rgba(${tc},0.10);` : '';

  // Chip: live score badge for locked starters, normal rank chip otherwise
  let chip;
  if (p.locked) {
    const score = p.liveScore != null ? p.liveScore.toFixed(1) : '0.0';
    const sc = p.liveScore >= 15 ? '#22c55e' : p.liveScore >= 8 ? '#eab308' : '#94a3b8';
    chip = `<span style="display:inline-flex;align-items:center;gap:3px;background:rgba(0,0,0,0.35);border:1px solid #374151;border-radius:4px;padding:2px 7px;font-size:10px;font-weight:800;color:${sc};min-width:52px;flex-shrink:0" title="Actual score: ${score} pts (game complete/in progress)">🔒 ${score}</span>`;
  } else {
    chip = buildWeeklyRankChip(p);
  }

  const slotL    = (p.slot && p.slot !== 'BN' && p.slot !== p.pos) ? `<span style="font-size:9px;color:#4b5563;flex-shrink:0">${p.slot === 'SUPER_FLEX' ? 'SF' : p.slot === 'REC_FLEX' ? 'RF' : p.slot}</span>` : '';
  const oppTag   = p.opp ? `<span style="font-size:9px;color:#4b5563;flex-shrink:0;min-width:28px">vs ${p.opp}</span>` : '';
  const upgBadge = isUpgrade ? `<span style="font-size:9px;font-weight:800;color:#22c55e;background:rgba(34,197,94,0.18);border-radius:3px;padding:1px 5px;flex-shrink:0">⬆ ${upgradeLabel || 'START'}</span>` : '';
  const projSpan = p.projPts != null && !p.locked ? `<span class="ls-p-proj" style="color:#94a3b8">${p.projPts}</span>` : `<span class="ls-p-proj"></span>`;
  const rowBg    = p.locked ? 'background:rgba(255,255,255,0.02);' : isUpgrade ? 'background:rgba(34,197,94,0.06);' : '';
  // Rank-change delta badge + right-border accent (|delta|≥3, no conflict with position coloring)
  const DELTA_MIN = 3;
  const deltaBadge = (() => {
    if (!p.rankDelta || Math.abs(p.rankDelta) < DELTA_MIN) return '';
    const up = p.rankDelta > 0;
    const col = up ? '#22c55e' : '#ef4444';
    const bg  = up ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)';
    return `<span style="font-size:9px;font-weight:800;color:${col};background:${bg};border-radius:3px;padding:1px 4px;flex-shrink:0">${up ? '▲' : '▼'}${Math.abs(p.rankDelta)}</span>`;
  })();
  const deltaRightBorder = (p.rankDelta && Math.abs(p.rankDelta) >= DELTA_MIN)
    ? `border-right:3px solid rgba(${p.rankDelta > 0 ? '34,197,94' : '239,68,68'},0.45);`
    : '';

  // Name color: locked=dim, gameStarted=very dim, seasonOnly=medium dim, else bright
  const nameColor = p.locked ? '#64748b' : p.gameStarted ? '#374151' : p.seasonOnly ? '#94a3b8' : '#f1f5f9';
  const lockedNote = p.gameStarted
    ? `<span style="font-size:9px;color:#4b5563;flex-shrink:0" title="Game already started — cannot swap in${p.liveScore != null ? ` · scored ${p.liveScore.toFixed(1)} pts` : ''}">🔒${p.liveScore != null ? ` ${p.liveScore.toFixed(1)}` : ''}</span>`
    : '';
  const outNote = p.out
    ? (p.bye
        ? `<span style="font-size:9px;font-weight:800;color:#93c5fd;background:rgba(147,197,253,.15);border-radius:3px;padding:1px 4px;flex-shrink:0" title="On bye this week — no game, projected 0, and slotted behind anyone playing">BYE</span>`
        : `<span style="font-size:9px;font-weight:800;color:#f87171;background:rgba(248,113,113,.15);border-radius:3px;padding:1px 4px;flex-shrink:0" title="${escHtml(p.injury || 'Out')} — ${playerSidelined(p) ? 'no weekly rank, so projected 0 and slotted behind anyone healthy' : 'slotted by his weekly rank; make sure he is active by kickoff'}">${escHtml((p.injury || 'OUT').toUpperCase())}</span>`)
    : '';
  const mismatch = rankProjectionMismatch(p);
  const mismatchNote = mismatch
    ? `<span style="font-size:9px;color:#fbbf24;flex-shrink:0" title="${escHtml(mismatch)}">⚠</span>`
    : '';

  let rightMetric;
  if (p.locked) {
    // No env bar for locked players; slot label takes its place
    rightMetric = `<span class="ls-p-proj"></span>`;
  } else if (p.pos === 'DEF') {
    const spd = p.defSpread;
    const spdStr = spd != null ? (spd > 0 ? `+${spd}` : `${spd}`) : '—';
    const spdColor = spd != null ? (spd < -3 ? '#22c55e' : spd > 3 ? '#ef4444' : '#eab308') : '#374151';
    rightMetric = `<span style="font-size:10px;font-weight:700;color:${spdColor};min-width:36px;text-align:right;flex-shrink:0">${spdStr}</span>`;
  } else if (p.pos === 'K') {
    rightMetric = p.kProjection != null
      ? `<span style="font-size:10px;color:#94a3b8;min-width:36px;text-align:right;flex-shrink:0">${p.kProjection.toFixed(1)} pts</span>`
      : `<span class="ls-p-proj"></span>`;
  } else {
    rightMetric = buildEnvBar(p.total);
  }

  return `<div class="ls-player-row" style="${posRowStyle(p.pos)}${rowBg}${deltaRightBorder}${todayStyle}">
    ${chip}${deltaBadge}
    <span class="ls-p-name" title="${escHtml(dn)}" style="color:${nameColor}">${escHtml(dn)}</span>
    <span class="ls-p-pos" style="color:${p.gameStarted ? '#374151' : posTextColor(p.pos)};font-weight:700">${p.pos}</span>
    ${slotL}${oppTag}${todayTag}${outNote}${mismatchNote}${lockedNote}
    ${rightMetric}
    ${projSpan}
    ${upgBadge}
  </div>`;
}

// Build per-league weekly card HTML
// ── Reusable weekly lineup computation ────────────────────────────────────
// Everything the Start/Sit card needs for ONE roster, with no dependence on whose
// roster it is: weekly ranks, kickoff locks, optimal slotting and a projected total.
// Used for your own team and for every team on the weekly league board.
function computeWeeklyLineup({ rosterPlayers, rosterPositions, matchupRow, projections, seasonPool, matchupWeek, pinAllStarters }) {
  const players = (rosterPlayers || []).map(pid => {
    const norm  = sleeperById[pid];
    const sInfo = norm ? sleeperByName[norm] : null;
    const name  = sleeperFullName(pid, norm);
    const pos   = sInfo?.pos || _sleeperRawPlayers?.[pid]?.position || '?';
    let flexRank = null, flexSynthetic = false, posRank = null, posTier = null,
        qbRank = null, qbTier = null,
        defRank = null, defTier = null, defSpread = null,
        kRank = null, kProjection = null,
        opp = null, total = null, matchup = null;
    if (pos === 'QB') {
      const e = lookupWeekly(name, norm, weeklyQbMap);
      if (e) { qbRank = e.rank; qbTier = e.tier; opp = e.opp; total = e.total; matchup = e.matchup; }
    } else if (pos === 'DEF') {
      const rawAbbr  = sInfo?.team || _sleeperRawPlayers?.[pid]?.team || pid;
      const teamAbbr = toSleeperAbbr(rawAbbr);  // normalize JAX→JAC etc.
      const e = weeklyDefMap[teamAbbr] ?? weeklyDefMap[toSleeperAbbr(pid)] ?? null;
      if (e) { defRank = e.rank; defTier = e.tier; defSpread = e.spread; opp = e.opp; }
    } else if (pos === 'K') {
      const e = lookupWeeklyK(pid);
      if (e) { kRank = e.rank; kProjection = e.projection; opp = e.opp; }
    } else {
      const fe = lookupWeekly(name, norm, weeklyFlexMap);
      if (fe) { flexRank = fe.rank; flexSynthetic = !!fe.synthetic; opp = fe.opp; total = fe.total; matchup = fe.matchup; }
      const posMap = pos === 'RB' ? weeklyRbMap : pos === 'WR' ? weeklyWrMap : pos === 'TE' ? weeklyTeMap : null;
      if (posMap) { const pe = lookupWeekly(name, norm, posMap); if (pe) { posRank = pe.rank; posTier = pe.tier; if (!opp) opp = pe.opp; if (!total) total = pe.total; if (!matchup) matchup = pe.matchup; } }
    }
    // Rank delta vs previous upload (positive = moved up = lower number now)
    let rankDelta = null;
    if (pos === 'QB' && qbRank != null) {
      const pv = lookupWeekly(name, norm, weeklyPrevQbMap); if (pv) rankDelta = pv.rank - qbRank;
    } else if (pos === 'DEF' && defRank != null) {
      const rawAbbr = sInfo?.team || _sleeperRawPlayers?.[pid]?.team || pid;
      const pv = weeklyPrevDefMap[toSleeperAbbr(rawAbbr)] ?? weeklyPrevDefMap[toSleeperAbbr(pid)]; if (pv) rankDelta = pv.rank - defRank;
    } else if (pos === 'K' && kRank != null) {
      const pv = weeklyPrevKMap[teamOfPid(pid)]; if (pv) rankDelta = pv.rank - kRank;
    } else if (['RB','WR','TE'].includes(pos)) {
      const pv = lookupWeekly(name, norm, weeklyPrevFlexMap);
      const curRank = flexRank ?? posRank; if (pv && curRank != null) rankDelta = pv.rank - curRank;
    }
    // `out` is the FLAG (red IR / OUT / BYE chip). Whether he is actually kept out of the
    // lineup is playerSidelined(): a bye, or flagged out with no weekly rank. A flagged
    // player who IS ranked is slotted by that rank and keeps his projection — your
    // rankings already bake in whether he is elevated from IR by gametime.
    const bye = isTeamOnBye(toSleeperAbbr(sInfo?.team || _sleeperRawPlayers?.[pid]?.team || ''));
    const out = bye || playerOutThisWeek(pid);
    const sidelined = playerSidelined({ bye, out, flexRank, posRank, qbRank, defRank, kRank });
    const rawProj = projections?.[pid] ?? null;
    return { pid, name, pos, flexRank, flexSynthetic, posRank, posTier, qbRank, qbTier, defRank, defTier, defSpread, kRank, kProjection, opp, total, matchup, rankDelta, out, bye,
             injury: bye ? 'BYE' : (_sleeperRawPlayers?.[pid]?.injury_status || null),
             projPts: sidelined ? 0 : rawProj, team: sInfo?.team || '' };
  });


  // ── Build locked-starter and game-started maps from matchup data ─────────
  const lockedSlotMap  = {}; // pid → slot: started players pinned to their Sleeper slot
  const pinnedSlotMap  = {}; // pid → slot: not-yet-played starters, when pinAllStarters
  const gameStartedSet = new Set(); // bench player pids whose game has started
  const matchupData = matchupRow;
  if (matchupData) {
    const nonBnSlots = rosterPositions.filter(s => s !== 'BN' && s !== 'IR' && s !== 'TAXI');
    const pp = matchupData.playersPoints || {};
    const mw = matchupData.week ?? data.week ?? null;
    // A started player is pinned regardless of whether he still appears in the weekly
    // rankings — ranking files drop players once they've played.
    (matchupData.starters || []).forEach((pid, i) => {
      if (!pid || pid === '0') return;
      if (i >= nonBnSlots.length) return;
      if (playerGameStarted(pid, pp, mw)) lockedSlotMap[pid] = nonBnSlots[i];
      // pinAllStarters: show the lineup as the manager actually set it rather than the
      // rank-optimal one. Required for head-to-head — a team scores the players it
      // started, not the players it should have started.
      else if (pinAllStarters) pinnedSlotMap[pid] = nonBnSlots[i];
    });
    const starterSet = new Set(matchupData.starters || []);
    (rosterPlayers || []).forEach(pid => {
      if (starterSet.has(pid)) return;
      if (playerGameStarted(pid, pp, mw)) gameStartedSet.add(pid); // bench, can't swap in
    });
  }
  // Annotate players with locked / liveScore / gameStarted flags
  players.forEach(p => {
    if (p.pid in lockedSlotMap) {
      p.locked    = true;
      p.liveScore = matchupData?.startersPoints?.[p.pid] ?? matchupData?.playersPoints?.[p.pid] ?? 0;
    } else if (gameStartedSet.has(p.pid)) {
      p.gameStarted = true;
      p.liveScore   = matchupData?.playersPoints?.[p.pid] ?? null;
    }
  });

  const slotted  = assignWeeklySlots(players, rosterPositions, { ...pinnedSlotMap, ...lockedSlotMap });
  const starters = slotted.filter(p => !p.bench);
  const bench    = slotted.filter(p => p.bench);

  // ── Attach season ranks to bench players without a weekly rank ──────────
  if (seasonPool.length) {
    const seasonByNorm = {};
    seasonPool.forEach(sp => {
      const key = normName(sp.name);
      const val = { ov: sp.ov, tier: sp.tier ?? null };
      seasonByNorm[key] = val;
      const alt = NAME_ALIASES[key];
      if (alt && !seasonByNorm[alt]) seasonByNorm[alt] = val;
    });
    bench.forEach(p => {
      const hasWeekly = p.flexRank != null || p.posRank != null || p.qbRank != null || p.defRank != null || p.kRank != null;
      if (!hasWeekly) {
        const key = normName(p.name);
        const se = seasonByNorm[key] ?? (NAME_ALIASES[key] ? seasonByNorm[NAME_ALIASES[key]] : null);
        if (se) { p.seasonOv = se.ov; p.seasonTier = se.tier; }
      }
    });
  }

  // ── Totals ── actual points for players who have played, projections for the rest.
  const stillOpen = starters.filter(p => !p.locked);
  const livePts   = starters.reduce((s, p) => s + (p.locked ? (p.liveScore || 0) : 0), 0);
  const projTotal = starters.reduce((s, p) => s + (p.locked ? (p.liveScore || 0) : (p.projPts || 0)), 0);
  const remaining = stillOpen.length;
  // Average rank describes the decisions still open to you — played players are done.
  const rankPool  = stillOpen.filter(p => p.flexRank != null || p.qbRank != null);
  const avgRank   = rankPool.length
    ? Math.round(rankPool.reduce((s, p) => s + (p.qbRank ?? p.flexRank ?? 0), 0) / rankPool.length)
    : null;
  return { slotted, starters, bench, projTotal, livePts, remaining, avgRank };
}

function buildWeeklyLeagueCardHtml(lg, data, loading) {
  const name      = escHtml(lg.name || 'Unknown League');
  const meta      = [(lg.settings?.num_teams || ''), lg.scoring_settings?.rec === 1 ? 'PPR' : lg.scoring_settings?.rec === 0.5 ? '½PPR' : 'Std'].filter(Boolean).join('-team · ');
  const lid       = lg.league_id;
  const collapsed = collapsedLeagues.has(lid);
  const collapseBtn = `<button class="lc-collapse-btn" onclick="toggleLeagueCollapse('${lid}')" title="${collapsed ? 'Show league' : 'Hide league'}">${collapsed ? '▶ Show' : '▼ Hide'}</button>`;
  const hdr = `<div class="ls-lc-header"><span class="ls-lc-name">🏆 ${name}</span>${buildStandingChip(myWeeklyStanding(lg, data))}${buildPlayoffChip(lid)}<span class="ls-lc-meta">${meta}</span>${buildKDefFlags(lg)}${collapseBtn}<button class="ls-lc-open" onclick="openLeagueDetail('${lid}')">Open →</button></div>`;

  if (collapsed) return `<div class="ls-league-card" data-lid="${lid}">${hdr}</div>`;
  if (loading)   return `<div class="ls-league-card" data-lid="${lid}">${hdr}<div class="ls-lc-loading">Loading…</div></div>`;

  const { myTeamHtml } = buildWeeklyMyTeamSection(lg, data);
  const waiverHtml = buildWeeklyWaiverSection(data, lg);
  const isMyLeague = data?.myRosterId != null;
  return `<div class="ls-league-card${isMyLeague ? ' my-league' : ''}" data-lid="${lid}">
    ${hdr}${myTeamHtml}
    ${waiverHtml ? `<div class="ls-lc-divider"></div>${waiverHtml}` : ''}
  </div>`;
}

function buildWeeklyMyTeamSection(lg, data) {
  const { rosters, users, projections, myRosterId } = data;
  const _empty = { myTeamHtml: '<div class="ls-lc-loading">Your team not found.</div>' };
  if (!myRosterId) return _empty;
  const myRoster = rosters.find(r => r.roster_id === myRosterId);
  if (!myRoster) return { myTeamHtml: '<div class="ls-lc-loading">Roster unavailable.</div>' };
  const myUser   = users.find(u => u.user_id === myRoster.owner_id);
  const teamName = myUser?.metadata?.team_name || myUser?.display_name || 'My Team';

  const rosterPositions = lg.roster_positions || ['QB','RB','RB','WR','WR','FLEX','TE','K','BN','BN','BN','BN'];
  const lineup = computeWeeklyLineup({
    rosterPlayers: myRoster.players,
    rosterPositions,
    matchupRow:    data.matchupData,
    projections,
    seasonPool:    weeklySeasonPlayers.length ? weeklySeasonPlayers : (data.csvPlayers || []),
    matchupWeek:   data.matchupData?.week ?? data.week ?? null,
  });
  const { slotted, starters, bench, projTotal, avgRank } = lineup;
  const upgrades = getUpgradePids(slotted);

  const noRankings = !weeklyHasRankings;

  // Sort bench: flex-ranked → pos-only-ranked (QB/TE/K/DEF/RB-WR-TE without flex) → season → unranked
  bench.sort((a, b) => {
    const aFlex = a.flexRank ?? a.qbRank ?? a.defRank ?? a.kRank; // "slot" rank
    const bFlex = b.flexRank ?? b.qbRank ?? b.defRank ?? b.kRank;
    const aPos  = a.posRank; // positional-only (no flex slot rank)
    const bPos  = b.posRank;
    // Tier 1: has a slot rank (flex/QB/DEF/K)
    if (aFlex != null && bFlex != null) return aFlex - bFlex;
    if (aFlex != null) return -1;
    if (bFlex != null) return 1;
    // Tier 2: positional rank only (e.g. TE#12, WR#50 outside flex map)
    if (aPos != null && bPos != null) return aPos - bPos;
    if (aPos != null) return -1;
    if (bPos != null) return 1;
    // Tier 3: season rank / unranked
    return (a.seasonOv ?? Infinity) - (b.seasonOv ?? Infinity);
  });

  // Split bench into weekly-ranked vs season-only/unranked
  bench.forEach(p => {
    const hasWeekly = p.flexRank != null || p.posRank != null || p.qbRank != null || p.defRank != null || p.kRank != null;
    if (!hasWeekly) p.seasonOnly = true;
  });
  const benchWeekly  = bench.filter(p => !p.seasonOnly);
  const benchSeason  = bench.filter(p => p.seasonOnly);

  const upgradeCount = [...upgrades].filter(pid => bench.some(p => p.pid === pid)).length;
  const starterRows  = starters.map(p => weeklyPlayerRow(p, false, undefined, true)).join('');

  const weeklyBox = benchWeekly.length ? `
    <div style="background:#111827;border:1px solid #1e2530;border-radius:7px;padding:7px 10px;margin-bottom:6px">
      <div style="font-size:10px;font-weight:700;color:#facc15;display:flex;align-items:center;gap:5px;margin-bottom:5px;padding-bottom:5px;border-bottom:1px solid #1e2530">
        ⚡ <span style="color:#94a3b8">Weekly ranked${upgradeCount ? ` &nbsp;<span style="color:#22c55e">(${upgradeCount} upgrade${upgradeCount > 1 ? 's' : ''})</span>` : ''}</span>
      </div>
      ${benchWeekly.map(p => weeklyPlayerRow(p, upgrades.has(p.pid))).join('')}
    </div>` : '';

  const seasonBox = benchSeason.length ? `
    <div style="background:#111827;border:1px solid #1e2530;border-radius:7px;padding:7px 10px">
      <div style="font-size:10px;font-weight:700;color:#64748b;display:flex;align-items:center;gap:5px;margin-bottom:5px;padding-bottom:5px;border-bottom:1px solid #1e2530">
        📋 <span>Season ranked &amp; unranked</span>
      </div>
      ${benchSeason.map(p => weeklyPlayerRow(p, false)).join('')}
    </div>` : '';

  const myTeamHtml = `<div class="ls-lc-section">
    <div class="ls-lc-section-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
      <span>★ ${escHtml(teamName)}</span>
      ${avgRank != null ? `<span style="font-size:10px;font-weight:600;color:#64748b">avg rk #${avgRank}</span>` : ''}
      ${projTotal > 0 ? `<span style="font-size:10px;color:#4b5563;margin-left:auto">proj ${projTotal.toFixed(1)}</span>` : ''}
      ${noRankings ? `<span style="font-size:10px;color:#374151;font-style:italic">Upload CSV to see weekly ranks</span>` : ''}
    </div>
    ${starterRows}
    ${bench.length ? `<div style="margin-top:6px">
      <div class="ls-lc-section-title">Bench</div>
      ${weeklyBox}${seasonBox}
    </div>` : ''}
    ${!noRankings ? `<div style="margin-top:7px;font-size:9px;color:#374151;line-height:1.6">
      Chip: 🔒 = live score &nbsp;·&nbsp; <span style="color:#6d28d9">QB</span> tier·rank &nbsp;·&nbsp; <span style="color:#166534">RB</span> <span style="color:#1e40af">WR</span> <span style="color:#92400e">TE</span> flex# (hover = pos) &nbsp;·&nbsp; <span style="color:#1e3a5f">DEF</span> tier·rank &nbsp;·&nbsp; <span style="color:#374151">K</span> rank &nbsp;·&nbsp; outlined = season &nbsp;·&nbsp; <span style="color:#22c55e">▲N</span>/<span style="color:#ef4444">▼N</span> = rank change since last upload
    </div>` : ''}
  </div>`;

  return { myTeamHtml };
}

// How many available players each waiver column lists. Fixed, not derived from your
// roster — you always want to see the market, whether or not you have room.
const WAIVER_FLEX_N = 6, WAIVER_QB_N = 3, WAIVER_DEF_N = 3, WAIVER_K_N = 3;

// ── Playoff look-ahead: best available defenses for each remaining playoff week ───────────────
// Uses Sleeper's own projections for each week under THIS league's scoring (not the weekly CSV ranks, which only cover one week).
const _defLook = {};            // `${lid}:${week}` → { at, rows, myBest, est }
const _defLookBusy = {};
function defLookWeeks(lg) {
  const ps = Number(lg?.settings?.playoff_week_start) || 15;
  const last = ps + Math.max(1, Math.ceil(Math.log2(Math.max(2, lg?.settings?.playoff_teams || 6)))) - 1;
  const w = weeklyNflWeek;
  if (!w || weekRegime() !== 'current' || w < ps || w > last) return [];
  const out = []; for (let k = w; k <= last && out.length < 3; k++) out.push(k);
  return out;
}
function defLookHtml(lg) {
  const weeks = defLookWeeks(lg);
  const col = w => {
    const c = _defLook[`${lg.league_id}:${w}`];
    const head = `<div style="font-size:10px;font-weight:700;color:#94a3b8;margin:2px 0 3px">Week ${w}${w === weeklyNflWeek ? ' · this week' : ''}</div>`;
    if (!c) return `<div>${head}<div class="ls-lc-loading">Loading…</div></div>`;
    if (c.est || !c.rows.length) return `<div>${head}<div class="ls-lc-loading">Projections not published yet</div></div>`;
    // Your own defenses join the list when they rank in the top N, pushing the weakest available option out.
    const shown = [...c.rows, ...(c.mineRows || [])].sort((a, b) => b.proj - a.proj).slice(0, WAIVER_DEF_N);
    const rows = shown.map(r => {
      if (r.mine) return `<div class="ls-player-row" style="${posRowStyle('DEF')}opacity:.5;border-style:dashed">
        <span class="ls-p-name" title="${escHtml(r.name)} (on your roster)" style="color:#f1f5f9">${escHtml(r.name)}</span>
        <span style="font-size:9px;color:#4b5563;flex-shrink:0">${r.opp ? 'vs ' + escHtml(r.opp) : ''}</span>
        <span style="font-size:10px;color:#94a3b8;min-width:34px;text-align:right;flex-shrink:0;font-weight:700">${r.proj.toFixed(1)}</span>
        <span style="font-size:9px;font-weight:800;color:#cbd5e1;background:rgba(148,163,184,0.2);border-radius:3px;padding:1px 5px;flex-shrink:0">YOURS</span>
      </div>`;
      const better = c.myBest == null || r.proj > c.myBest;
      return `<div class="ls-player-row" style="${posRowStyle('DEF')}${better ? 'background:rgba(34,197,94,0.06);' : ''}">
        <span class="ls-p-name" title="${escHtml(r.name)}" style="color:#f1f5f9">${escHtml(r.name)}</span>
        <span style="font-size:9px;color:#4b5563;flex-shrink:0">${r.opp ? 'vs ' + escHtml(r.opp) : ''}</span>
        <span style="font-size:10px;color:#94a3b8;min-width:34px;text-align:right;flex-shrink:0;font-weight:700">${r.proj.toFixed(1)}</span>
        ${better ? '<span style="font-size:9px;font-weight:800;color:#22c55e;background:rgba(34,197,94,0.18);border-radius:3px;padding:1px 5px;flex-shrink:0">⬆ ADD</span>' : ''}
      </div>`;
    }).join('');
    return `<div>${head}${rows}</div>`;
  };
  return `<div style="display:grid;grid-template-columns:repeat(${Math.max(1, weeks.length)},minmax(0,1fr));gap:8px">${weeks.map(col).join('')}</div>`;
}
async function ensureDefLook(lg, rosters, myRosterId) {
  const weeks = defLookWeeks(lg), lid = lg.league_id;
  const stale = weeks.filter(w => !_defLook[`${lid}:${w}`] || Date.now() - _defLook[`${lid}:${w}`].at > 10 * 60 * 1000);
  if (!stale.length || _defLookBusy[lid]) return;
  _defLookBusy[lid] = true;
  try {
    const season = weeklyNflYear || new Date().getFullYear();
    const sk = lg.scoring_settings?.rec === 1 ? 'pts_ppr' : lg.scoring_settings?.rec === 0.5 ? 'pts_half_ppr' : 'pts_std';
    const rostered = new Set((rosters || []).flatMap(r => r.players || []));
    const mine = new Set((rosters || []).find(r => r.roster_id === myRosterId)?.players || []);
    for (const w of stale) {
      let pj = {}, sc = null;
      try { pj = adjustProjectionsForLeague(lg, await fetchWeekProjections(season, w, sk, lg)) || {}; } catch (_) {}
      try { sc = await fetchWeekKickoffs(w, season); } catch (_) {}
      const playing = sc?.map && Object.keys(sc.map).length ? sc.map : null;
      const defs = Object.keys(pj).filter(pid => _sleeperRawPlayers?.[pid]?.position === 'DEF' && pj[pid] > 0 && (!playing || lockTeamOfPid(pid) in playing));
      const rows = defs.filter(pid => !rostered.has(pid)).sort((a, b) => pj[b] - pj[a]).slice(0, WAIVER_DEF_N).map(pid => {
        const raw = _sleeperRawPlayers[pid], team = lockTeamOfPid(pid);
        return { pid, name: `${raw.first_name || ''} ${raw.last_name || ''}`.trim() || pid, proj: pj[pid], opp: sc?.opp?.[team] || null };
      });
      const mineRows = defs.filter(pid => mine.has(pid)).map(pid => {
        const raw = _sleeperRawPlayers[pid], team = lockTeamOfPid(pid);
        return { pid, mine: true, name: `${raw.first_name || ''} ${raw.last_name || ''}`.trim() || pid, proj: pj[pid], opp: sc?.opp?.[team] || null };
      });
      const mineProj = mineRows.map(r => r.proj);
      _defLook[`${lid}:${w}`] = { at: Date.now(), rows, mineRows, myBest: mineProj.length ? Math.max(...mineProj) : null, est: Object.keys(pj).length < 100 };
    }
  } catch (_) {}
  _defLookBusy[lid] = false;
  const el = document.getElementById(`def-look-${lid}`);
  if (el) el.innerHTML = defLookHtml(lg);
}

function buildWeeklyWaiverSection(data, lg) {
  if (!weeklyHasRankings) return '';
  const { rosters } = data;
  const leagueSlots    = new Set(lg?.roster_positions || []);
  const hasDefSlot     = leagueSlots.has('DEF');
  const hasKSlot       = leagueSlots.has('K');

  const rosteredNorms    = new Set();
  const rosteredDefAbbrs = new Set();

  // Build a reverse alias map: any pid form → the weeklyDefMap key it represents.
  // e.g. "LAR"→"LA", "LA"→"LA", "JAX"→"JAC", "JAC"→"JAC"
  const defAlias = {};
  Object.keys(weeklyDefMap).forEach(key => {
    defAlias[key] = key;                               // canonical key maps to itself
    Object.entries(ALT_TO_SLEEPER_ABBR).forEach(([alt, norm]) => {
      if (norm === key) defAlias[alt] = key;           // alternate forms → key
    });
  });

  (rosters || []).forEach(r => (r.players || []).forEach(pid => {
    // Register nickname spellings too (Kenny/Kenneth, Bam/Zonovan): the weekly rank files
    // key players by the name the CSV uses, which isn't always Sleeper's spelling.
    const n = sleeperById[pid];
    if (n) { rosteredNorms.add(n); const al = NAME_ALIASES[n]; if (al) rosteredNorms.add(al); }
    // Match DEF pid against weeklyDefMap using all known alias forms
    const mapKey = defAlias[pid] ?? defAlias[toSleeperAbbr(pid)] ?? null;
    if (mapKey) rosteredDefAbbrs.add(mapKey);
    // Also catch via player DB position field if present
    if (_sleeperRawPlayers?.[pid]?.position === 'DEF') {
      const team = _sleeperRawPlayers[pid]?.team || pid;
      const teamKey = defAlias[team] ?? defAlias[toSleeperAbbr(team)] ?? null;
      if (teamKey) rosteredDefAbbrs.add(teamKey);
    }
  }));

  const noRankPlayer = (label) => `<div class="ls-lc-loading">${label}</div>`;

  // ── What counts as an upgrade? ───────────────────────────────────────
  // The lists below are a fixed top-N of what's available — they are never filtered,
  // so you always see the market. Highlighting is the comparison: a player is an
  // upgrade if he outranks the WORST thing you roster at that spot. Two cases make
  // everything an upgrade: an open roster slot (nothing to beat) and an unranked
  // player of your own (anyone ranked beats him).
  const myRoster  = (rosters || []).find(r => r.roster_id === data.myRosterId);
  const myPids    = myRoster?.players || [];
  const rosterCap = (lg?.roster_positions || []).filter(x => x !== 'TAXI').length;
  const openSlots = Math.max(0, rosterCap - myPids.length);

  const posOfPid = pid => (sleeperByName[sleeperById[pid]]?.pos)
                       || _sleeperRawPlayers?.[pid]?.position || '?';
  // Worst (highest) rank among my own players at a spot; Infinity = nothing to beat.
  const myWorst = (predicate, rankOf) => {
    if (openSlots > 0) return Infinity;
    const mine = myPids.filter(predicate);
    if (!mine.length) return Infinity;
    let worst = 0;
    for (const pid of mine) {
      const r = rankOf(pid);
      if (r == null) return Infinity;      // unranked player of mine — anyone beats him
      if (r > worst) worst = r;
    }
    return worst;
  };
  // lookupWeekly (not a bare map[norm]) so a player the CSV spells differently still counts
  // as ranked — otherwise he reads as "unranked" and every available player looks like an upgrade.
  const qbBar   = myWorst(pid => posOfPid(pid) === 'QB',
                          pid => lookupWeekly('', sleeperById[pid], weeklyQbMap)?.rank ?? null);
  const flexBar = myWorst(pid => ['RB','WR','TE'].includes(posOfPid(pid)),
                          pid => lookupWeekly('', sleeperById[pid], weeklyFlexMap)?.rank ?? null);
  const defBar  = myWorst(pid => posOfPid(pid) === 'DEF',
                          pid => weeklyDefMap[defAlias[pid] ?? defAlias[toSleeperAbbr(pid)]]?.rank ?? null);
  const kBar    = myWorst(pid => posOfPid(pid) === 'K',
                          pid => lookupWeeklyK(pid)?.rank ?? null);

  // Fixed top-N of what's on waivers — always shown, never filtered by your roster.
  const availQbs = Object.entries(weeklyQbMap)
    .filter(([norm]) => !rosteredNorms.has(norm))
    .sort((a, b) => a[1].rank - b[1].rank).slice(0, WAIVER_QB_N)
    .map(([norm, e]) => {
      const pv = weeklyPrevQbMap[norm]; const rankDelta = pv ? pv.rank - e.rank : null;
      return { pid: norm, name: e.name, pos: 'QB', flexRank: null, posRank: null, posTier: null,
        qbRank: e.rank, qbTier: e.tier, defRank: null, defTier: null, kRank: null,
        opp: e.opp, total: e.total, matchup: e.matchup, rankDelta, projPts: null };
    });

  const availFlex = Object.entries(weeklyFlexMap)
    .filter(([norm, e]) => !rosteredNorms.has(norm) && ['RB','WR','TE'].includes(e.pos))
    .sort((a, b) => a[1].rank - b[1].rank).slice(0, WAIVER_FLEX_N)
    .map(([norm, e]) => {
      const posMap = e.pos === 'RB' ? weeklyRbMap : e.pos === 'WR' ? weeklyWrMap : weeklyTeMap;
      const pe = posMap[norm] || null;
      const pv = weeklyPrevFlexMap[norm]; const rankDelta = pv ? pv.rank - e.rank : null;
      return { pid: norm, name: e.name, pos: e.pos, flexRank: e.rank, posRank: pe?.rank ?? null, posTier: pe?.tier ?? null,
        qbRank: null, qbTier: null, defRank: null, defTier: null, kRank: null,
        opp: e.opp, total: e.total, matchup: e.matchup, rankDelta, projPts: null };
    });

  const availDefs = !hasDefSlot ? [] : Object.entries(weeklyDefMap)
    .filter(([abbr]) => !rosteredDefAbbrs.has(abbr))
    .sort((a, b) => a[1].rank - b[1].rank).slice(0, WAIVER_DEF_N)
    .map(([abbr, e]) => {
      const pv = weeklyPrevDefMap[abbr]; const rankDelta = pv ? pv.rank - e.rank : null;
      return { pid: abbr, name: e.name, pos: 'DEF', flexRank: null, posRank: null, posTier: null,
        qbRank: null, qbTier: null, defRank: e.rank, defTier: e.tier, defSpread: e.spread, kRank: null,
        opp: e.opp, rankDelta, projPts: null };
    });

  const rosteredKTeams = rosteredKickerTeams(rosters);
  const availKs = !hasKSlot ? [] : Object.entries(weeklyKMap)
    .filter(([abbr]) => !rosteredKTeams.has(abbr))
    .sort((a, b) => a[1].rank - b[1].rank).slice(0, WAIVER_K_N)
    .map(([abbr, e]) => {
      const pv = weeklyPrevKMap[abbr]; const rankDelta = pv ? pv.rank - e.rank : null;
      return { pid: abbr, name: kickerDisplayName(e), pos: 'K', flexRank: null, posRank: null, posTier: null,
        qbRank: null, qbTier: null, defRank: null, defTier: null, kRank: e.rank, kProjection: e.projection,
        opp: e.opp, rankDelta, projPts: null };
    });

  const emptyMsg = 'No ranked players available';
  const qbRows   = availQbs.map(p  => weeklyPlayerRow(p, (p.qbRank   ?? 9999) < qbBar,   'ADD')).join('') || noRankPlayer(emptyMsg);
  const flexRows = availFlex.map(p => weeklyPlayerRow(p, (p.flexRank ?? 9999) < flexBar, 'ADD')).join('') || noRankPlayer(emptyMsg);

  const openNote = openSlots > 0
    ? `<span style="font-size:9px;font-weight:600;color:#4ade80;margin-left:5px" title="${openSlots} open roster slot${openSlots > 1 ? 's' : ''} — nothing has to be dropped, so every available player is flagged">${openSlots} open slot${openSlots > 1 ? 's' : ''}</span>`
    : '';
  const mainGrid = `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
    <div><div class="ls-lc-section-title">⚡ Top ${WAIVER_QB_N} QB${openNote}</div>${qbRows}</div>
    <div><div class="ls-lc-section-title">⚡ Top ${WAIVER_FLEX_N} Flex</div>${flexRows}</div>
  </div>`;

  let extraGrid = '';
  if (hasDefSlot || hasKSlot) {
    const cols = [hasDefSlot, hasKSlot].filter(Boolean).length;
    const lookWeeks = hasDefSlot ? defLookWeeks(lg) : [];
    if (lookWeeks.length) ensureDefLook(lg, rosters, data.myRosterId);
    const defCol = lookWeeks.length
      ? `<div><div class="ls-lc-section-title">⚡ Top ${WAIVER_DEF_N} DEF · playoff look-ahead <span style="font-weight:400;color:#64748b">(Sleeper projections, league scoring)</span></div><div id="def-look-${lg.league_id}">${defLookHtml(lg)}</div></div>`
      : hasDefSlot ? `<div><div class="ls-lc-section-title">⚡ Top ${WAIVER_DEF_N} DEF</div>${availDefs.map(p => weeklyPlayerRow(p, (p.defRank ?? 9999) < defBar, 'ADD')).join('') || noRankPlayer(emptyMsg)}</div>` : '';
    const kCol   = hasKSlot   ? `<div><div class="ls-lc-section-title">⚡ Top ${WAIVER_K_N} K</div>${availKs.map(p => weeklyPlayerRow(p, (p.kRank ?? 9999) < kBar, 'ADD')).join('') || noRankPlayer(Object.keys(weeklyKMap).length ? emptyMsg : 'Re-upload weekly ranks for K')}</div>` : '';
    extraGrid = `<div style="display:grid;grid-template-columns:repeat(${cols},1fr);gap:8px;margin-top:8px">${defCol}${kCol}</div>`;
  }

  // ── Season-long fallback ────────────────────────────────────────────────
  // Always show when season rankings are available; redundancy with weekly is intentional
  let seasonHtml = '';
  const seasonPool = weeklySeasonPlayers.length ? weeklySeasonPlayers
    : (data.csvPlayers || []);

  if (seasonPool.length) {
    const FLEX_POS = new Set(['RB','WR','TE']);

    // Roster check that handles nickname aliases (e.g. Kenny ↔ Kenneth)
    const isRostered = key => {
      if (rosteredNorms.has(key)) return true;
      const alt = NAME_ALIASES[key];
      return alt ? rosteredNorms.has(alt) : false;
    };

    const sQbs = seasonPool
      .filter(p => p.pos === 'QB' && !isRostered(normName(p.name)))
      .sort((a, b) => (a.ov ?? 999) - (b.ov ?? 999))
      .slice(0, 4);

    const sFlex = seasonPool
      .filter(p => FLEX_POS.has(p.pos) && !isRostered(normName(p.name)))
      .sort((a, b) => (a.ov ?? 999) - (b.ov ?? 999))
      .slice(0, 6);

    const seasonRow = p => {
      const posColor = POS_CHIP_COLOR[p.pos] || '#374151';
      const ov = p.ov;
      const tier = p.tier ?? null;
      // Solid chip at reduced saturation (desaturated version of pos color) to distinguish from weekly
      const chipBg = posColor + '55'; // ~33% opacity fill
      const chipInner = tier != null && ov != null
        ? `<span style="padding:2px 5px;font-size:10px;font-weight:800;color:#fff">T${tier}</span><span style="width:1px;background:rgba(255,255,255,0.25);align-self:stretch"></span><span style="padding:2px 5px;font-size:10px;font-weight:800;color:#e2e8f0">#${ov}</span>`
        : `<span style="padding:2px 6px;font-size:10px;font-weight:800;color:#fff">${ov != null ? '#'+ov : '?'}</span>`;
      const chip = `<span style="display:inline-flex;align-items:center;background:${chipBg};border:1px solid ${posColor};border-radius:4px;overflow:hidden;flex-shrink:0;min-width:${tier != null ? 52 : 36}px" title="Season rank #${ov ?? '?'}${tier ? ' · Tier '+tier : ''}">${chipInner}</span>`;
      const d = p.seasonDelta;
      const deltaBadge = (d != null && Math.abs(d) >= 3)
        ? `<span style="font-size:9px;font-weight:800;color:${d > 0 ? '#22c55e' : '#ef4444'};background:${d > 0 ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)'};border-radius:3px;padding:1px 4px;flex-shrink:0">${d > 0 ? '▲' : '▼'}${Math.abs(d)}</span>`
        : '';
      const deltaRightBorder = (d != null && Math.abs(d) >= 3) ? `border-right:3px solid rgba(${d > 0 ? '34,197,94' : '239,68,68'},0.45);` : '';
      return `<div style="display:flex;align-items:center;gap:6px;padding:3px 0;border-bottom:1px solid #1e2530;${deltaRightBorder}">
        ${chip}${deltaBadge}
        <span style="font-size:11px;color:#cbd5e1;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p.name)}</span>
        <span style="font-size:10px;color:#64748b">${p.pos}</span>
      </div>`;
    };

    // Attach season rank delta from previous upload
    const withSeasonDelta = p => {
      const key = normName(p.name);
      const prevOv = weeklyPrevSeasonMap[key] ?? (NAME_ALIASES[key] ? weeklyPrevSeasonMap[NAME_ALIASES[key]] : null);
      const curOv  = p.ov;
      return { ...p, seasonDelta: (prevOv != null && curOv != null) ? prevOv - curOv : null };
    };

    const noSeason = `<div class="ls-lc-loading">—</div>`;
    const qbSeasonRows   = sQbs.map(p => seasonRow(withSeasonDelta(p))).join('')   || noSeason;
    const flexSeasonRows = sFlex.map(p => seasonRow(withSeasonDelta(p))).join('')  || noSeason;

    seasonHtml = `<div style="margin-top:8px;padding-top:8px;border-top:1px solid #2d3748">
      <div style="font-size:9px;color:#64748b;margin-bottom:5px;text-transform:uppercase;letter-spacing:0.06em;font-weight:700">📋 Season rankings</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <div><div class="ls-lc-section-title" style="color:#94a3b8">QB</div>${qbSeasonRows}</div>
        <div><div class="ls-lc-section-title" style="color:#94a3b8">Flex</div>${flexSeasonRows}</div>
      </div>
    </div>`;
  }

  return `<div class="ls-lc-section">${mainGrid}${extraGrid}${seasonHtml}</div>`;
}

async function openWeeklySummary() {
  if (!leagueList.length) { showToast('Connect your Sleeper account first'); return; }
  showScreen('weekly-summary');
  // Always re-read the week: a tab left open since Monday must roll over on Tuesday.
  const prevWeek = weeklyNflWeek;
  // resolveNflWeek also installs this week's kickoff/lock data.
  try { await resolveNflWeek(true); } catch(_) { weeklyNflWeek = weeklyNflWeek || 1; }
  // Rankings follow the signed-in account, so a file uploaded on another device
  // shows up here. Awaited so the first render already has them.
  try { await restoreWeeklyCsvLocal(); } catch(_) {}          // this browser's own copy first, so it survives a refresh
  try { await Promise.all([loadWeeklyRankingsRemote(), loadSeasonRankingsRemote()]); } catch(_) {}
  if (prevWeek != null && prevWeek !== weeklyNflWeek) {
    allLeaguesCache = {};   // last week's rosters, matchups and starters are all stale
    _ldMatchupKey   = null;
    weeklyViewWeek  = null; // a new week pulls you back to the live one
  }
  // Install the schedule for the week being VIEWED (resolveNflWeek installed the
  // live one). This is what byes, opponents and locks all read.
  try { await fetchGameKickoffs(viewWeek(), weeklyNflYear); } catch(_) {}
  const titleEl = document.getElementById('ws-title');
  const metaEl  = document.getElementById('ws-meta');
  const tabEl   = document.getElementById('ws-week-tab');
  if (titleEl) titleEl.textContent = `Week ${viewWeek()} · Start/Sit`;
  if (metaEl)  metaEl.textContent  = `${leagueList.length} league${leagueList.length !== 1 ? 's' : ''}${kickoffStatusText()}`;
  if (tabEl)   { tabEl.textContent = `Wk ${viewWeek()} Start/Sit`; tabEl.classList.add('active'); }
  updateWeekStepperUI();
  updateWeeklyUploadStatus();
  updateWeeklySeasonStatus();
  renderWeeklySummary();
}

// ══ Week stepper ═══════════════════════════════════════════════
function stepViewWeek(delta) {
  const next = Math.min(VIEW_WEEK_MAX, Math.max(VIEW_WEEK_MIN, viewWeek() + delta));
  if (next === viewWeek()) return;
  weeklyViewWeek = next;
  openWeeklySummary();
}
function goToLiveWeek() {
  if (weeklyViewWeek == null) return;
  weeklyViewWeek = null;
  openWeeklySummary();
}
function updateWeekStepperUI() {
  const v = viewWeek(), regime = weekRegime();
  const prev = document.getElementById('wk-prev'), next = document.getElementById('wk-next');
  const now  = document.getElementById('wk-now'),  badge = document.getElementById('ws-mode-badge');
  if (prev) prev.disabled = v <= VIEW_WEEK_MIN;
  if (next) next.disabled = v >= VIEW_WEEK_MAX;
  if (now)  { now.textContent = weeklyViewWeek == null ? 'live' : 'now';
              now.classList.toggle('live', weeklyViewWeek == null); }
  if (!badge) return;
  if (regime === 'past') {
    badge.className = 'wk-badge past';
    badge.textContent = 'final · actual results';
    badge.title = 'This week has been played. Points shown are what actually happened.';
  } else if (regime === 'future') {
    badge.className = 'wk-badge proj';
    badge.textContent = 'outlook · Sleeper projections';
    badge.title = 'No ranking file for this week, so lineups are set by projected points. '
                + 'Byes and opponents are from the real schedule; nothing is locked yet.';
  } else {
    badge.className = 'wk-badge live';
    badge.textContent = weeklyRanksSource === 'upload' ? 'live · your rankings'
                                                       : 'live · Sleeper projections';
    badge.title = weeklyRanksSource === 'upload'
      ? 'The current week, ranked from the file you uploaded.'
      : 'The current week. No ranking file loaded, so projections are standing in.';
  }
}

// Short health line for the Start/Sit header — a visible "0 games" is the fastest
// possible signal that the lock data failed to load.
function kickoffStatusText() {
  const teams = Object.keys(weeklyGameKickoffs).length;
  if (!teams) return ' · ⚠ no kickoff data (locks off)';
  const started = Object.keys(weeklyGameKickoffs).filter(teamGameStarted).length;
  return ` · ${Math.round(teams / 2)} games · ${Math.round(started / 2)} underway/final`;
}

function renderWeeklySummary() {
  const list = document.getElementById('ws-leagues-list'); if (!list) return;
  if (!leagueList.length) { list.innerHTML = '<div class="ls-lc-loading">No leagues found.</div>'; return; }
  const allSorted = [...leagueList].sort((a, b) => a.name.localeCompare(b.name));
  const sorted = allSorted.filter(lg => !hiddenSummaryLeagues.has(lg.league_id));
  const hiddenCount = allSorted.length - sorted.length;
  list.innerHTML = sorted.map(lg => buildWeeklyLeagueCardHtml(lg, null, true)).join('');
  // Any already-cached league for this week carries the rank set it was built with;
  // re-activate it so a re-render without a fetch uses the right one.
  const anyCached = sorted.map(lg => allLeaguesCache[weeklyCacheKey(lg.league_id)]).find(c => c?.loaded);
  if (anyCached) activateRanksForWeek(anyCached.week, anyCached.projections, null);
  ensureMySleeperUserId().then(myUid => {
    ensureSleeperDb().then(() => {
      sorted.forEach((lg, i) => {
        // `loaded` alone is not enough: the season-long Leagues view writes into this
        // same cache WITHOUT matchupData, and reusing that entry silently disables every
        // start/sit lock. Require the weekly-specific payload (null = fetched, none found).
        const cached = allLeaguesCache[weeklyCacheKey(lg.league_id)];
        if (cached?.loaded && cached.matchupData !== undefined && cached.week === viewWeek()) {
          const el = list.querySelector(`[data-lid="${lg.league_id}"]`);
          if (el) { const tmp = document.createElement('div'); tmp.innerHTML = buildWeeklyLeagueCardHtml(lg, cached, false); el.replaceWith(tmp.firstElementChild); }
          ensurePlayoffStatus(lg, cached);
        } else {
          loadOneLeagueWeekly(lg, myUid, i);
        }
      });
      rebuildSummaryBar('ws');
    });
  });
}

async function loadOneLeagueWeekly(lg, myUid, cardIndex) {
  try {
    const season     = new Date().getFullYear();
    const scoringKey = lg.scoring_settings?.rec === 1 ? 'pts_ppr' : lg.scoring_settings?.rec === 0.5 ? 'pts_half_ppr' : 'pts_std';
    // Resolve the live week (rolls over Tuesday), then load data for whichever
    // week is on screen — they differ whenever the user steps forward or back.
    const { year } = await resolveNflWeek();
    const week = viewWeek();
    await fetchGameKickoffs(week, year);          // schedule, byes and opponents
    const [rosterRes, userRes, matchupRes] = await Promise.all([
      fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/rosters`),
      fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/users`),
      fetch(`https://api.sleeper.app/v1/league/${lg.league_id}/matchups/${week}`),
    ]);
    const rosters  = await rosterRes.json();
    const users    = await userRes.json();
    const matchupsRaw = await matchupRes.json().catch(() => []);
    const projections = adjustProjectionsForLeague(lg,
      await fetchWeekProjections(year || season, week, scoringKey, lg));
    let myRosterId = null;
    if (myUid) { const r = rosters.find(r => r.owner_id === myUid); if (r) myRosterId = r.roster_id; }
    const matchupsAll = Array.isArray(matchupsRaw) ? matchupsRaw : [];
    let matchupData = null;
    if (myRosterId && Array.isArray(matchupsRaw)) {
      const myM = matchupsRaw.find(m => m.roster_id === myRosterId);
      if (myM) matchupData = {
        week,
        starters:       myM.starters       || [],
        startersPoints: myM.starters_points || {},
        playersPoints:  myM.players_points  || {},
      };
    }
    // Ranks for this week: your file for the live week, projections otherwise.
    activateRanksForWeek(week, projections, scoringKey);
    const entry = { rosters, users, projections, myRosterId, matchupData, matchupsAll, week,
                    regime: weekRegime(week), ranksSource: weeklyRanksSource, loaded: true };
    allLeaguesCache[weeklyCacheKey(lg.league_id, week)] = entry;
    const list = document.getElementById('ws-leagues-list');
    const cardEl = list?.querySelector(`[data-lid="${lg.league_id}"]`);
    if (cardEl) {
      const tmp = document.createElement('div');
      tmp.innerHTML = buildWeeklyLeagueCardHtml(lg, entry, false);
      cardEl.replaceWith(tmp.firstElementChild);
    }
    rebuildSummaryBar('ws');
    ensurePlayoffStatus(lg, entry);
  } catch(e) { console.error('[DraftRoom] loadOneLeagueWeekly:', e); rebuildSummaryBar('ws'); }
}

// ═══════════════════════════════════════════════════════════════════

// Toast
let _toastTimer = null;
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}
