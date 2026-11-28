#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_TMDB_KEY = process.env.TMDB_API_KEY || '4ef0d7355d9ffb5151e987764708ce96';
const DEFAULT_OUT_FILE = path.join(__dirname, 'trailer_uscite.json');
const DEFAULT_SOURCES_FILE = path.join(__dirname, 'trailer_sources.json');
const EXAMPLE_SOURCES_FILE = path.join(__dirname, 'trailer_sources.example.json');

const INCLUDE_TRAILER_REGEX = /\b(trailer|teaser)\b/i;
const EXCLUDE_NON_TRAILER_REGEX =
  /(#shorts|\bshorts\b|\brecap\b|\briassunto\b|\bintervista\b|\bdietro le quinte\b|\bbackstage\b|\bbloopers\b|\bgag reel\b|\breaction\b|\breazione\b|\bpodcast\b|\bquiz\b|\bsfida\b|\bchallenge\b|\bcompilation\b|\bsigla\b|\bsoundtrack\b|\bcolonna sonora\b|\bgameplay\b|\bfeaturette\b|\bspot tv\b|\bscene tagliate\b|\bscena eliminata\b|\bcommento\b|\breact\b|\bcast legge\b|\bmaking of\b|\breview\b|\bbreakdown\b)/i;

function parseCliArgs(argv) {
  const args = {
    out: DEFAULT_OUT_FILE,
    gistId: process.env.GIST_ID || '',
    token: process.env.GITHUB_TOKEN || '',
    sourcesPath: fs.existsSync(DEFAULT_SOURCES_FILE) ? DEFAULT_SOURCES_FILE : EXAMPLE_SOURCES_FILE,
    dryRun: false
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (a === '--gist-id' && argv[i + 1]) args.gistId = argv[++i];
    else if (a === '--token' && argv[i + 1]) args.token = argv[++i];
    else if (a === '--sources' && argv[i + 1]) args.sourcesPath = path.resolve(argv[++i]);
    else if (a === '--dry-run') args.dryRun = true;
  }
  return args;
}

function decodeXml(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanVideoTitleToWorkTitle(rawTitle = '') {
  let t = String(rawTitle || '').trim();

  // Rimuovi prefissi comuni tipo "TRAILER UFFICIALE |" o "[TRAILER]"
  t = t.replace(/^(?:\[[^\]]+\]\s*)+/g, '');
  t = t.replace(/^(?:trailer ufficiale|teaser trailer|official trailer|nuovo trailer|trailer)\s*[:|\-–—]\s*/i, '');

  // Dividi su | o // o — spesso il formato è "Titolo Opera | Trailer Ufficiale | Netflix Italia"
  const parts = t.split(/\s*[|•]\s*/).map((p) => p.trim()).filter(Boolean);
  let candidate = parts[0] || t;

  // Se la prima parte è solo nome piattaforma o "Novità", prendi la seconda
  if (
    parts.length > 1 &&
    /^(netflix|prime video|disney\+?|paramount\+?|apple tv\+?|sky|now|warner bros|universal|trailer|teaser)/i.test(candidate)
  ) {
    candidate = parts[1];
  }

  // Rimuovi suffissi tipo "- Trailer Ufficiale Italiano", "- Teaser", "(2026)", ecc.
  candidate = candidate
    .replace(/\s*[-–—:]\s*(?:nuovo\s+)?(?:final\s+|official\s+|main\s+)?(?:teaser\s+)?trailer(?:\s+ufficiale)?(?:\s+italiano)?(?:\s+sub\s+ita)?(?:\s+hd|\s+4k)?.*$/i, '')
    .replace(/\s*[-–—:]\s*(?:teaser|spot|anteprima|dal\s+\d+.*|al cinema.*|su netflix.*|su prime video.*|su disney.*|su sky.*|su now.*|su paramount.*|solo al cinema.*).*$/i, '')
    .replace(/\s*\(\s*(?:official\s+)?(?:teaser\s+)?trailer.*?\)/gi, '')
    .replace(/\s*\[\s*(?:official\s+)?(?:teaser\s+)?trailer.*?\]/gi, '')
    .replace(/\s*\(\s*(?:19|20)\d{2}\s*\)\s*$/g, '')
    .replace(/\s*[-–—]\s*(?:stagione|season)\s*\d+.*$/i, '')
    .replace(/\s+(?:stagione|season)\s*\d+$/i, '')
    .replace(/\s+parte\s+\d+$/i, '')
    .replace(/^["'«»]+|["'«»]+$/g, '')
    .trim();

  return candidate;
}

function detectTrailerTag(rawTitle = '') {
  const low = rawTitle.toLowerCase();
  if (/final\s+trailer|trailer\s+finale/i.test(low)) return 'Final Trailer';
  if (/teaser/i.test(low)) return 'Teaser';
  if (/sub\s*ita/i.test(low)) return 'Sub ITA';
  return 'Trailer Ufficiale';
}

const tmdbCache = new Map();

async function matchTitleOnTmdb(cleanTitle, apiKey) {
  const key = cleanTitle.toLowerCase().trim();
  if (!key || key.length < 2) return null;
  if (tmdbCache.has(key)) return tmdbCache.get(key);

  try {
    const url = `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(
      apiKey
    )}&language=it-IT&query=${encodeURIComponent(cleanTitle)}&include_adult=false`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      tmdbCache.set(key, null);
      return null;
    }
    const data = await res.json();
    const media = (Array.isArray(data?.results) ? data.results : []).filter(
      (r) => r.media_type === 'movie' || r.media_type === 'tv'
    );
    if (media.length === 0) {
      tmdbCache.set(key, null);
      return null;
    }

    const normQ = key.replace(/[^a-z0-9àèéìòù]/gi, '');
    const best =
      media.find((r) => {
        const t = String(r.title || r.name || '').toLowerCase().replace(/[^a-z0-9àèéìòù]/gi, '');
        const ot = String(r.original_title || r.original_name || '').toLowerCase().replace(/[^a-z0-9àèéìòù]/gi, '');
        return t === normQ || ot === normQ || (normQ.length >= 4 && (t.startsWith(normQ) || ot.startsWith(normQ)));
      }) || null;

    if (!best) {
      tmdbCache.set(key, null);
      return null;
    }

    const dateStr = best.release_date || best.first_air_date || '';
    const year = dateStr ? parseInt(dateStr.split('-')[0], 10) : undefined;
    const matched = {
      tmdbId: best.id,
      mediaType: best.media_type === 'tv' ? 'tv' : 'movie',
      title: best.title || best.name || cleanTitle,
      year: Number.isFinite(year) ? year : undefined,
      posterUrl: best.poster_path ? `https://image.tmdb.org/t/p/w500${best.poster_path}` : undefined,
      backdropUrl: best.backdrop_path ? `https://image.tmdb.org/t/p/w1280${best.backdrop_path}` : undefined,
      voteAverage: best.vote_average ? Math.round(best.vote_average * 10) / 10 : undefined,
      overview: best.overview || undefined
    };
    tmdbCache.set(key, matched);
    return matched;
  } catch {
    tmdbCache.set(key, null);
    return null;
  }
}

async function resolveChannelIdIfNeeded(ch) {
  if (ch.channelId) return ch.channelId;
  if (!ch.handleUrl) return null;
  const html = await fetch(ch.handleUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }).then((r) => r.text());
  const m = html.match(/"externalId":"(UC[a-zA-Z0-9_-]{20,})"/) || html.match(/channel_id=(UC[a-zA-Z0-9_-]{20,})/);
  return m ? m[1] : null;
}

async function fetchYoutubeChannelRss(ch) {
  const channelId = await resolveChannelIdIfNeeded(ch);
  if (!channelId) return [];

  const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  const res = await fetch(rssUrl, {
    headers: { 'User-Agent': 'SuperTeo-TrailersSync/1.0', Accept: 'application/xml, text/xml' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} su RSS ${ch.name}`);
  const xml = await res.text();

  const entries = Array.from(xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi));
  const out = [];

  for (const m of entries) {
    const blk = m[1];
    const videoId = ((blk.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i) || [])[1] || '').trim();
    const rawTitle = decodeXml((blk.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const publishedAt = ((blk.match(/<published>([^<]+)<\/published>/i) || [])[1] || '').trim();
    const linkHref = ((blk.match(/<link[^>]+href=["']([^"']+)["']/i) || [])[1] || '').trim();
    const thumb = ((blk.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i) || [])[1] || '').trim();

    if (!videoId || !rawTitle) continue;
    // Filtra gli Shorts anche dall'URL
    if (linkHref.includes('/shorts/')) continue;
    if (!INCLUDE_TRAILER_REGEX.test(rawTitle)) continue;
    if (EXCLUDE_NON_TRAILER_REGEX.test(rawTitle)) continue;

    out.push({
      videoId,
      rawTitle,
      publishedAt,
      youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
      thumbnailUrl: thumb || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      platform: ch.platform,
      channelName: ch.name
    });
  }

  return out;
}

async function uploadToGist(gistId, token, payloadJson) {
  const cleanId = gistId.includes('/') ? gistId.split('/').filter(Boolean).pop() : gistId;
  const res = await fetch(`https://api.github.com/gists/${cleanId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'SuperTeo-TrailersSync/1.0'
    },
    body: JSON.stringify({
      files: {
        'trailer_uscite.json': {
          content: payloadJson
        }
      }
    })
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Upload Gist fallito (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function fetchExistingGistTrailers(gistId, token) {
  const cleanId = String(gistId).trim();
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'SuperTeo-TrailersSync/1.0'
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`https://api.github.com/gists/${cleanId}`, { headers });
  if (!res.ok) {
    throw new Error(`Lettura Gist fallita (${res.status})`);
  }
  const data = await res.json();
  const fileContent = data?.files?.['trailer_uscite.json']?.content;
  if (!fileContent) return [];
  const parsed = JSON.parse(fileContent);
  return Array.isArray(parsed?.trailers) ? parsed.trailers : [];
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const cfg = JSON.parse(fs.readFileSync(args.sourcesPath, 'utf8'));
  const tmdbKey = cfg.tmdbApiKey || DEFAULT_TMDB_KEY;
  const maxAgeDays = Number(cfg.maxAgeDays || 45);
  const maxItems = Number(cfg.maxItems || 48);
  const cutoffTs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

  // 1. Carica trailer esistenti per accumulo incrementale (Gist o file locale)
  let existingTrailers = [];
  if (args.gistId) {
    try {
      existingTrailers = await fetchExistingGistTrailers(args.gistId, args.token);
      console.log(`[TrailersSync] Caricati ${existingTrailers.length} trailer esistenti dal Gist.`);
    } catch (err) {
      console.warn(`[TrailersSync] Impossibile leggere trailer esistenti dal Gist:`, err.message);
    }
  } else if (fs.existsSync(args.out)) {
    try {
      const localParsed = JSON.parse(fs.readFileSync(args.out, 'utf8'));
      if (Array.isArray(localParsed?.trailers)) {
        existingTrailers = localParsed.trailers;
        console.log(`[TrailersSync] Caricati ${existingTrailers.length} trailer esistenti da ${args.out}.`);
      }
    } catch (err) {
      console.warn(`[TrailersSync] Impossibile leggere ${args.out}:`, err.message);
    }
  }

  const existingByVideoId = new Map();
  for (const t of existingTrailers) {
    if (t?.videoId) existingByVideoId.set(t.videoId, t);
  }

  // 2. Scarica gli ultimi 15 video RSS da ogni canale
  const rawEntries = [];
  for (const ch of cfg.channels || []) {
    try {
      const list = await fetchYoutubeChannelRss(ch);
      console.log(`[TrailersSync] ${ch.name} (${ch.platform}): trovati ${list.length} trailer`);
      rawEntries.push(...list);
    } catch (err) {
      console.warn(`[TrailersSync] Errore su ${ch.name}:`, err.message);
    }
  }

  // 3. Arricchisci con TMDb solo i nuovi videoId non ancora presenti in archivio
  const mergedMap = new Map();
  for (const [vid, existing] of existingByVideoId.entries()) {
    const ts = new Date(existing.publishedAt).getTime();
    if (Number.isNaN(ts) || ts >= cutoffTs) {
      mergedMap.set(vid, existing);
    }
  }

  let newCount = 0;
  for (const item of rawEntries) {
    if (!item.videoId || mergedMap.has(item.videoId)) continue;
    const ts = new Date(item.publishedAt).getTime();
    if (!Number.isNaN(ts) && ts < cutoffTs) continue;

    const cleanTitle = cleanVideoTitleToWorkTitle(item.rawTitle);
    const tmdb = await matchTitleOnTmdb(cleanTitle, tmdbKey);

    mergedMap.set(item.videoId, {
      id: `yt-${item.videoId}`,
      videoId: item.videoId,
      youtubeUrl: item.youtubeUrl,
      title: tmdb?.title || cleanTitle || item.rawTitle,
      rawVideoTitle: item.rawTitle,
      platform: item.platform,
      channelName: item.channelName,
      trailerTag: detectTrailerTag(item.rawTitle),
      publishedAt: item.publishedAt,
      thumbnailUrl: item.thumbnailUrl,
      tmdbId: tmdb?.tmdbId,
      mediaType: tmdb?.mediaType,
      year: tmdb?.year,
      posterUrl: tmdb?.posterUrl,
      backdropUrl: tmdb?.backdropUrl,
      voteAverage: tmdb?.voteAverage,
      overview: tmdb?.overview
    });
    newCount++;
  }

  // 4. Ordina cronologicamente (più recenti in cima) e limita a maxItems
  const trailers = Array.from(mergedMap.values())
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
    .slice(0, maxItems);

  console.log(`[TrailersSync] Totale post-accumulo: ${trailers.length} trailer (${newCount} nuovi aggiunti).`);

  const outputFeed = {
    updatedAt: new Date().toISOString(),
    headline: 'Trailer delle Ultime Uscite',
    trailers
  };

  const jsonString = JSON.stringify(outputFeed, null, 2);
  if (!args.dryRun) {
    fs.writeFileSync(args.out, jsonString, 'utf8');
    console.log(`[TrailersSync] Salvato ${args.out} (${trailers.length} trailer).`);
  }

  if (args.gistId && args.token && !args.dryRun) {
    await uploadToGist(args.gistId, args.token, jsonString);
    console.log(`[TrailersSync] Aggiornato trailer_uscite.json sul Gist ${args.gistId}!`);
  }
}

main().catch((err) => {
  console.error('[TrailersSync] Errore fatale:', err);
  process.exit(1);
});
