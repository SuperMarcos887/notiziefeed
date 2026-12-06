#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_TMDB_KEY = process.env.TMDB_API_KEY || '4ef0d7355d9ffb5151e987764708ce96';
const DEFAULT_OUT_FILE = path.join(__dirname, 'consigli_streaming.json');
const DEFAULT_SOURCES_FILE = path.join(__dirname, 'sources.json');
const EXAMPLE_SOURCES_FILE = path.join(__dirname, 'sources.example.json');

const STREAMING_KEYWORDS_REGEX =
  /cosa vedere|streaming|weekend|stasera|netflix|prime video|disney\+|apple tv\+|paramount\+|now tv|nuove uscite|catalogo|da vedere/i;

const PLATFORM_PATTERNS = [
  { name: 'Netflix', regex: /\bnetflix\b/i },
  { name: 'Prime Video', regex: /\b(amazon\s*)?prime\s*video\b/i },
  // "\+" non è una lettera: niente \b subito dopo, altrimenti "Disney+" a fine testo o prima di ")" non viene riconosciuto
  { name: 'Disney+', regex: /\bdisney\s*(?:\+|plus\b)/i },
  { name: 'Apple TV+', regex: /\bapple\s*tv(?:\+|\s*plus\b|\b)/i },
  { name: 'Paramount+', regex: /\bparamount\s*(?:\+|plus\b)/i },
  { name: 'HBO Max', regex: /\bhbo(?:\s*max)?\b/i },
  { name: 'NOW', regex: /\bnow(\s*tv)?\b|\bsky\s*cinema\b/i },
  { name: 'RaiPlay', regex: /\brai\s*play\b/i },
  { name: 'Mediaset Infinity', regex: /\bmediaset\s*infinity\b|\binfinity\+\b/i },
  { name: 'MUBI', regex: /\bmubi\b/i },
  { name: 'Cinema', regex: /\bal cinema\b|\bin sala\b|\bnelle sale\b/i }
];

const IGNORE_CANDIDATES = new Set([
  'netflix',
  'prime video',
  'amazon prime video',
  'disney+',
  'disney plus',
  'apple tv',
  'apple tv+',
  'paramount+',
  'now',
  'now tv',
  'sky',
  'sky cinema',
  'raiplay',
  'mubi',
  'cinema',
  'streaming',
  'cosa vedere',
  'weekend',
  'leggi anche',
  'foto',
  'trailer',
  'video',
  'fonte',
  'best movie',
  'best streaming',
  'redazione',
  'variety',
  'deadline',
  'shondaland',
  'rotten tomatoes',
  'hollywood reporter',
  'imdb',
  'thriller',
  'horror',
  'drama',
  'drammatico',
  'commedia',
  'comedy',
  'azione',
  'action',
  'crime',
  'sci-fi',
  'fantasy',
  'mystery',
  'mistero',
  'romantico',
  'documentario',
  'animazione',
  'serie tv',
  'film',
  'stagione',
  'stagioni',
  'episodio',
  'episodi',
  'miniserie',
  'miniseries',
  'piattaforma',
  // Generi/formati spesso evidenziati in grassetto nei pezzi editoriali (es. "true crime" → film "True Crime" 1999)
  'true crime',
  'crime drama',
  'docuserie',
  'docu-serie',
  'docufilm',
  'docu-film',
  'serie',
  'reality',
  'reality show',
  'anime',
  'k-drama',
  'sitcom',
  'western',
  'noir',
  'biopic',
  'thriller psicologico',
  'horror psicologico',
  'spin-off',
  'spin off',
  'prequel',
  'sequel',
  'remake',
  'reboot',
  'hulu',
  'max',
  'hbo',
  'hbo max'
]);

/**
 * Un'evidenziazione (grassetto/corsivo) è un possibile titolo solo se inizia con maiuscola o cifra:
 * nei pezzi editoriali italiani i titoli sono sempre capitalizzati ("Murdaugh: Morte in famiglia"),
 * mentre le parole in minuscolo sono enfasi o generi ("true crime", "uno dei processi più sensazionali").
 */
function looksLikeTitleCandidate(text = '') {
  const firstChar = (text.match(/[\p{L}\p{N}]/u) || [])[0];
  if (!firstChar) return false;
  return /\p{N}/u.test(firstChar) || firstChar !== firstChar.toLowerCase();
}

/**
 * Toglie il nome della piattaforma attaccato al titolo in grassetto
 * ("Prime Video Svergognata" → "Svergognata", "Netflix: Adolescence" → "Adolescence").
 */
const PLATFORM_PREFIX_RE =
  /^(?:amazon\s+)?(?:netflix|prime\s+video|disney\s*\+|disney\s+plus|apple\s+tv\s*\+?|paramount\s*\+|now(?:\s+tv)?|sky(?:\s+atlantic|\s+cinema)?|raiplay|rai\s+\d|mediaset\s+infinity|hbo\s+max|max|hulu|mubi)\s*[:\-–—]?\s+/i;
function stripPlatformPrefix(text = '') {
  const stripped = text.replace(PLATFORM_PREFIX_RE, '').trim();
  return stripped.length >= 2 ? stripped : text;
}

/**
 * Titoli in grassetto degli articoli-lista con data o numero e anno/piattaforme tra parentesi:
 * "1 dicembre – Mamma, ho perso l'aereo (1990 – Disney+)." → "Mamma, ho perso l'aereo" (anno 1990, Disney+).
 * Anno e piattaforme vengono ricordati per scegliere su TMDb l'opera giusta tra gli omonimi.
 */
const MONTHS_IT = 'gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre';
const LEADING_LIST_MARK_RE = new RegExp(`^(?:#?\\d{1,2}[.)]\\s+|\\d{1,2}°?\\s+(?:${MONTHS_IT})\\s*[–—-]\\s*)`, 'i');
const TRAILING_YEAR_RE = /\s*\(\s*((?:19|20)\d{2})\s*(?:[–—,-]\s*([^)]*))?\)\s*$/;
/** Data di uscita in coda al titolo (liste di novità): "Il capo perfetto – dal 2 dicembre", "“Jumanji” – dal 1° dicembre" */
const TRAILING_RELEASE_DATE_RE = new RegExp(`\\s*[–—-]\\s*(?:dal|dall['’]|da|il|dal prossimo|in arrivo)\\s*\\d{1,2}°?\\s*(?:${MONTHS_IT})?.*$`, 'i');
function stripTrailingReleaseDate(text = '') {
  const t = text.replace(TRAILING_RELEASE_DATE_RE, '').trim();
  return t.length >= 2 ? t : text;
}
const candidateHints = new Map();
function cleanBoldCandidate(raw = '') {
  let t = raw.trim().replace(/^["'«»“”]+|["'«»“”.,:;!?]+$/g, '').trim();
  t = t.replace(LEADING_LIST_MARK_RE, '').trim();
  const m = t.match(TRAILING_YEAR_RE);
  let hint = null;
  if (m) {
    t = t.slice(0, m.index).trim();
    hint = { year: Number(m[1]), platformText: (m[2] || '').trim() };
  }
  t = stripPlatformPrefix(t.replace(/^["'«»]+|["'«».,:;!?]+$/g, '').trim());
  if (hint && t) candidateHints.set(t.toLowerCase(), hint);
  return t;
}

/** Normalizza per confronti testuali (minuscolo, senza accenti né punteggiatura) */
function normalizeForMatch(text = '') {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Titoli di articoli-lista ("Cosa vedere nel weekend", "24 film da vedere", "Le uscite di dicembre"): tutti i titoli contano */
const LIST_ARTICLE_RE =
  /cosa vedere|da vedere questa settimana|nuovi film e serie|\b\d+\s+(?:film|serie|titoli|documentari|anime|cose|motivi)\b|migliori|uscite|novit[àa]|calendario|catalogo|weekend|fine settimana|stasera in tv|da recuperare|classifica/i;

/** Titoli di notizie su un'opera non nominata ("Questa serie…", "C'è un thriller…", "Una nuova miniserie…") */
const UNNAMED_SUBJECT_RE =
  /\b(?:questa|questo|questi|queste)\b|\bquest['’]|c['’]è\s+(?:un|una|uno)\b|^\s*(?:un|una|uno)\s+(?:\S+\s+)?(?:serie|film|thriller|horror|docuserie|miniserie|commedia|dramma|anime)\b/i;

/** Titoli che aprono con l'articolo e il genere ("Il thriller horror di Netflix che…", "La serie che…") */
const ARTICLE_LED_SUBJECT_RE =
  /^\s*(?:il|lo|la|l['’]|i|gli|le)\s*(?:\S+\s+){0,2}?(?:serie|film|thriller|horror|docuserie|miniserie|commedia|dramma|anime|fantasy|giallo)\b/i;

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

function decodeHtml(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&#8217;|&#8216;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;|&laquo;|&raquo;/gi, '"')
    .replace(/&#8211;|&ndash;/gi, '–')
    .replace(/&#8212;|&mdash;/gi, '—')
    .replace(/&#8230;|&hellip;/gi, '...')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCharCode(n) : '';
    });
}

function stripTags(html = '') {
  return decodeHtml(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function extractParagraphs(html = '') {
  const clean = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<\/(p|div|h2|h3|h4|li|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');

  return clean
    .split(/\n+/)
    .map((line) => stripTags(line))
    .filter((line) => line.length >= 28 && !/^leggi anche:/i.test(line) && !/^foto:/i.test(line));
}

function detectPlatform(text, fallback = 'Streaming') {
  for (const p of PLATFORM_PATTERNS) {
    if (p.regex.test(text || '')) return p.name;
  }
  return fallback;
}

function detectPeriod(title = '') {
  const low = title.toLowerCase();
  if (low.includes('weekend') || low.includes('fine settimana')) return 'Weekend';
  if (low.includes('stasera') || low.includes('oggi')) return 'Oggi';
  if (low.includes('settimana')) return 'Settimana';
  if (low.includes('uscite') || low.includes('catalogo')) return 'Nuove Uscite';
  return 'Consigli';
}

function formatDateIt(iso) {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
}

function extractEditorialSectionsFromHtml(html = '') {
  const blocks = [];
  const blockRegex = /<(h2|h3|h4|p|li|blockquote)([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = blockRegex.exec(html)) !== null) {
    const rawTag = m[1].toLowerCase();
    // h4 = sottotitolo di una lista (es. Sorrisi: titoli minori sotto la piattaforma): trattato come h3
    const tag = rawTag === 'h4' ? 'h3' : rawTag;
    const attrs = m[2] || '';
    // Riquadri "Vedi anche" / schede correlate / etichette "Si può vedere su": non sono consigli
    if (/class=["'][^"']*\b(?:card|related|correlat|guidatv)/i.test(attrs)) continue;
    const rawInner = m[3];
    const text = stripTags(rawInner);
    if (!text || text.length < 4) continue;
    if (/^leggi anche[:\s]/i.test(text) || /^crediti/i.test(text)) continue;

    const bolds = Array.from(rawInner.matchAll(/<(strong|b|em|i)[^>]*>([\s\S]*?)<\/\1>/gi))
      .map((b) => cleanBoldCandidate(stripTags(b[2])))
      .filter((b) => b.length >= 2 && b.length <= 75 && !IGNORE_CANDIDATES.has(b.toLowerCase()) && looksLikeTitleCandidate(b));

    blocks.push({ tag, text, bolds });
  }

  const introParagraphs = [];
  const rawPicks = [];
  let currentPlatform = 'Streaming';

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    const platInBlock = detectPlatform(blk.text, '');
    if (platInBlock) currentPlatform = platInBlock;

    if (i < 3 && blk.tag === 'p' && blk.text.length >= 45 && rawPicks.length === 0) {
      introParagraphs.push(blk.text);
    }

    // Caso 1: Heading (h2 / h3) che nomina un titolo o una piattaforma
    if ((blk.tag === 'h2' || blk.tag === 'h3') && blk.text.length <= 95) {
      const headingPlat = detectPlatform(blk.text, '');
      if (headingPlat && blk.text.length <= 35) {
        currentPlatform = headingPlat;
        continue;
      }

      // Raccogli i 1-2 paragrafi successivi come estratto vero dell'articolo
      const nextParas = [];
      let quote;
      for (let j = i + 1; j < Math.min(blocks.length, i + 4); j++) {
        if (blocks[j].tag === 'h2' || blocks[j].tag === 'h3') break;
        if (blocks[j].tag === 'blockquote' && !quote) quote = blocks[j].text;
        else if (blocks[j].text.length >= 35) nextParas.push(blocks[j].text);
      }

      if (nextParas.length > 0) {
        const cleanHeadingTitle = stripTrailingReleaseDate(
          blk.bolds[0] || blk.text.replace(/\s*\([^)]*\)\s*/g, ' ').trim()
        ).replace(/^["'“”«»]+|["'“”«»]+$/g, '').trim();
        rawPicks.push({
          candidateTitle: cleanHeadingTitle,
          platform: detectPlatform(`${blk.text} ${nextParas[0]}`, currentPlatform),
          headline: blk.text !== cleanHeadingTitle ? blk.text : undefined,
          articleExcerpt: nextParas.slice(0, 2).join('\n\n'),
          highlightQuote: quote
        });
      }
      continue;
    }

    // Caso 2: Paragrafo o list item con titolo in grassetto/corsivo + spiegazione nell'articolo
    const isDatedListItem = blk.tag === 'li' && blk.text.length >= 6 && TRAILING_RELEASE_DATE_RE.test(blk.text);
    if ((blk.tag === 'p' || blk.tag === 'li') && blk.bolds.length > 0 && (blk.text.length >= 50 || isDatedListItem)) {
      for (const cand of blk.bolds) {
        const wordCount = cand.split(/\s+/).length;
        // Le voci di una lista con data/anno ("22 dicembre – Mamma, ho riperso l'aereo: mi sono smarrito a New York (1992)")
        // possono avere titoli lunghi
        if (wordCount > (candidateHints.has(cand.toLowerCase()) ? 14 : 8)) continue;
        const already = rawPicks.some((r) => r.candidateTitle.toLowerCase() === cand.toLowerCase());
        if (!already) {
          // Prendi il paragrafo corrente (e l'eventuale successivo se breve)
          const extras = [blk.text];
          if (blk.text.length < 150 && blocks[i + 1]?.tag === 'p' && blocks[i + 1].bolds.length === 0) {
            extras.push(blocks[i + 1].text);
          }
          const hint = candidateHints.get(cand.toLowerCase());
          rawPicks.push({
            candidateTitle: cand,
            // Voce con anno tra parentesi: valgono solo le piattaforme indicate lì (nessuna → "Streaming")
            platform: hint ? detectPlatform(hint.platformText, 'Streaming') : detectPlatform(blk.text, currentPlatform),
            yearHint: hint?.year,
            articleExcerpt: extras.join('\n\n')
          });
        }
      }
    }
  }

  return {
    introExcerpt: introParagraphs.slice(0, 2).join('\n\n') || extractParagraphs(html)[0] || '',
    fullText: extractParagraphs(html).join('\n\n'),
    rawPicks
  };
}

/** Posizione della prima citazione del titolo nel testo (senza badare a maiuscole e spazi prima della virgola) */
function findMention(text = '', candidateTitle = '') {
  const low = text.toLowerCase();
  const cand = candidateTitle.toLowerCase().trim();
  if (!cand) return -1;
  const idx = low.indexOf(cand);
  if (idx >= 0) return idx;
  // "Seveso - Il disastro" nel testo può avere il trattino lungo
  return low.replace(/[–—]/g, '-').indexOf(cand.replace(/[–—]/g, '-'));
}

const TV_WORDS_RE = /\b(?:mini|docu|docu-)?seri[ea]\b|\bserie tv\b|\bstagion[ei]\b|\bepisod[io]\b|\bpuntat[ae]\b|\bfiction\b|\bsitcom\b|\bshow\b|\breality\b/i;
const MOVIE_WORDS_RE = /\bfilm\b|\blungometraggio\b|\bpellicola\b|\bcinepanettone\b|\bdocufilm\b|\bal cinema\b|\bin sala\b/i;
const NEW_RELEASE_RE =
  /\bnuov[aoie]\b|\bdebutt|\bdisponibile (?:dal|da)\b|\barriv[ao]\b|\bin arrivo\b|\besce\b|\buscit[ao]\b|\bin uscita\b|\bnovit|\banteprima\b|\bprima serata\b|\bpremiere\b|\brinnovat|\btorna\b|\btorner/i;

/**
 * Contesto della citazione nell'articolo, per scegliere su TMDb l'opera giusta tra gli omonimi:
 * - tipo: "Orgoglio e pregiudizio, la nuova miniserie Netflix" → serie (vince la parola più vicina al titolo);
 * - novità: "nuova", "debutta", "disponibile dal 3 dicembre" → si preferisce l'opera uscita vicino alla data dell'articolo.
 */
function inferPickContext(candidateTitle, excerpt = '', articleTs) {
  const firstPara = String(excerpt).split(/\n\n/)[0] || '';
  const pos = findMention(firstPara, candidateTitle);
  let typeHint;
  let isNew = false;
  if (pos >= 0) {
    // Frase della citazione: dal punto precedente (max 160 caratteri prima) al punto successivo (max 220 dopo)
    const before = firstPara.slice(Math.max(0, pos - 160), pos);
    const after = firstPara.slice(pos + candidateTitle.length, pos + candidateTitle.length + 220);
    const sentBefore = before.slice(Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? ')) + 1);
    const dotAfter = after.search(/[.!?](?:\s|$)/);
    const sentAfter = dotAfter >= 0 ? after.slice(0, dotAfter) : after;
    const nearest = (re) => {
      const a = sentAfter.search(re);
      const bMatches = [...sentBefore.matchAll(new RegExp(re.source, 'gi'))];
      const b = bMatches.length ? sentBefore.length - bMatches[bMatches.length - 1].index : -1;
      const dists = [a >= 0 ? a : Infinity, b >= 0 ? b : Infinity];
      return Math.min(...dists);
    };
    const dTv = nearest(TV_WORDS_RE);
    const dMovie = nearest(MOVIE_WORDS_RE);
    if (dTv !== Infinity || dMovie !== Infinity) typeHint = dTv <= dMovie ? 'tv' : 'movie';
    isNew = NEW_RELEASE_RE.test(`${sentBefore} ${sentAfter}`);
  }
  return { typeHint, isNew, articleTs: Number.isFinite(articleTs) && articleTs > 0 ? articleTs : undefined };
}

/** Titolo citato di passaggio: "già dietro la macchina da presa di Heartstopper", "candidata all'Oscar per The Artist" */
const PASSING_PREP_RE =
  /\b(?:di|del|dello|della|dei|degli|delle|per|da|dal|dalla|dai|dagli|dietro|a|al|allo|alla|ai|agli|su|sul|sulla|con|come|tra|fra|in|nel|nella|nei|negli)\s+["«“]?\s*$/i;
function isPassingMention(candidateTitle, paragraph = '') {
  const pos = findMention(paragraph, candidateTitle);
  if (pos <= 0) return false;
  return PASSING_PREP_RE.test(paragraph.slice(Math.max(0, pos - 30), pos));
}

const tmdbLookupCache = new Map();

async function tmdbSearch(kind, query, apiKey) {
  const url = `https://api.themoviedb.org/3/search/${kind}?api_key=${encodeURIComponent(
    apiKey
  )}&language=it-IT&query=${encodeURIComponent(query)}&include_adult=false`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`TMDb ${res.status}`);
  const data = await res.json();
  const results = Array.isArray(data?.results) ? data.results : [];
  if (kind === 'multi') return results.filter((r) => r.media_type === 'movie' || r.media_type === 'tv');
  return results.map((r) => ({ ...r, media_type: kind }));
}

async function verifyTitleOnTmdb(candidateTitle, apiKey, yearHint, ctx = {}) {
  const key = `${candidateTitle.toLowerCase().trim()}|${yearHint || ''}|${ctx.typeHint || ''}|${ctx.isNew ? 'new' : ''}|${
    ctx.articleTs ? new Date(ctx.articleTs).toISOString().slice(0, 10) : ''
  }`;
  if (tmdbLookupCache.has(key)) return tmdbLookupCache.get(key);

  const cleaned = candidateTitle
    .replace(/\(\s*(19|20)\d{2}\s*\)/g, '')
    .replace(/\s*[-–:]\s*(stagione|season)\s*\d+.*/i, '')
    .trim();

  if (cleaned.length < 2) {
    tmdbLookupCache.set(key, null);
    return null;
  }

  try {
    // La ricerca "multi" mescola film e serie e spesso lascia fuori gli omonimi meno noti (es. la miniserie
    // "Orgoglio e pregiudizio" 2026 dietro al film del 2005): si cercano anche serie e film separatamente.
    const [multi, tvRes, movieRes] = await Promise.all([
      tmdbSearch('multi', cleaned, apiKey),
      tmdbSearch('tv', cleaned, apiKey).catch(() => []),
      tmdbSearch('movie', cleaned, apiKey).catch(() => [])
    ]);
    const multiRank = new Map(multi.map((r, i) => [`${r.media_type}-${r.id}`, i]));
    const mediaResults = [...multi];
    for (const r of [...tvRes, ...movieRes]) {
      if (!multiRank.has(`${r.media_type}-${r.id}`) && !mediaResults.some((m) => m.media_type === r.media_type && m.id === r.id)) {
        mediaResults.push(r);
      }
    }
    if (mediaResults.length === 0) {
      tmdbLookupCache.set(key, null);
      return null;
    }

    const lowCand = cleaned.toLowerCase();
    const normC = lowCand.replace(/[^a-z0-9àèéìòù]/gi, '');
    const isTitleMatch = (r) => {
      const t = String(r.title || r.name || '').toLowerCase().trim();
      const ot = String(r.original_title || r.original_name || '').toLowerCase().trim();
      const nt = t.replace(/[^a-z0-9àèéìòù]/gi, '');
      const not = ot.replace(/[^a-z0-9àèéìòù]/gi, '');
      return t === lowCand || ot === lowCand || nt === normC || not === normC;
    };
    const resultYear = (r) => parseInt(String(r.release_date || r.first_air_date || '').slice(0, 4), 10);
    const titleMatches = mediaResults.filter(isTitleMatch);
    let best = titleMatches[0] || mediaResults[0];
    // Più omonimi esatti: punteggio dal contesto dell'articolo (tipo citato, uscita vicina alla data
    // dell'articolo per le novità), poi notorietà e posizione nella ricerca generale.
    if (!yearHint && titleMatches.length > 1) {
      const DAY = 24 * 60 * 60 * 1000;
      const scoreOf = (r) => {
        let s = 0;
        if (ctx.typeHint) s += r.media_type === ctx.typeHint ? 5 : -5;
        const dateStr = r.release_date || r.first_air_date || '';
        const ts = dateStr ? Date.parse(dateStr) : NaN;
        if (ctx.articleTs && Number.isFinite(ts)) {
          const diffDays = (ts - ctx.articleTs) / DAY;
          // Novità: uscita tra 4 mesi prima e 2 mesi dopo l'articolo
          if (ctx.isNew && diffDays >= -120 && diffDays <= 60) s += 8;
          else if (ctx.isNew && diffDays > 60) s += 2;
          // Opere annunciate ma lontane (o ancora senza data) non battono quelle uscite
        }
        if (!dateStr) s -= 1;
        s += Math.log10((r.popularity || 0) + 1);
        const rank = multiRank.get(`${r.media_type}-${r.id}`);
        if (rank !== undefined) s += Math.max(0, 1.5 - rank * 0.3);
        if (!r.poster_path) s -= 2;
        return s;
      };
      best = [...titleMatches].sort((a, b) => scoreOf(b) - scoreOf(a))[0];
      if (process.env.EDITORIAL_DEBUG) {
        console.log(
          `  omonimi "${cleaned}" (${ctx.typeHint || '?'}${ctx.isNew ? ', novità' : ''}):`,
          titleMatches.map((r) => `${r.media_type}:${r.id} ${(r.release_date || r.first_air_date || '').slice(0, 4)}=${scoreOf(r).toFixed(1)}`).join(', ')
        );
      }
    }
    // Anno indicato nell'articolo ("Mamma, ho perso l'aereo (1990 – Disney+)"): tra gli omonimi vince l'anno più vicino
    // (es. "C'è posta per te" 1998 film e non il programma TV omonimo)
    if (yearHint && titleMatches.length > 1) {
      best = [...titleMatches].sort(
        (a, b) => Math.abs((resultYear(a) || 0) - yearHint) - Math.abs((resultYear(b) || 0) - yearHint)
      )[0];
    }
    if (yearHint && Number.isFinite(resultYear(best)) && Math.abs(resultYear(best) - yearHint) > 1) {
      tmdbLookupCache.set(key, null);
      return null;
    }

    const titleIt = best.title || best.name || cleaned;
    const origTitle = best.original_title || best.original_name || '';
    const normT = titleIt.toLowerCase().replace(/[^a-z0-9àèéìòù]/gi, '');
    const normOT = origTitle.toLowerCase().replace(/[^a-z0-9àèéìòù]/gi, '');
    const matchesStrict =
      normT === normC ||
      normOT === normC ||
      // Prefisso accettato solo se copre gran parte del titolo (es. "Dune" → "Dune: Parte Due"), non un nome
      // di persona in grassetto che apre il titolo di un documentario ("Alex Murdaugh" → "Alex Murdaugh: Death. Deception. Power")
      (normC.length >= 4 && (
        (normT.startsWith(normC) && normC.length >= normT.length * 0.6) ||
        (normOT.startsWith(normC) && normC.length >= normOT.length * 0.6)
      ));
    if (!matchesStrict) {
      tmdbLookupCache.set(key, null);
      return null;
    }

    const dateStr = best.release_date || best.first_air_date || '';
    const year = dateStr ? parseInt(dateStr.split('-')[0], 10) : undefined;
    const verified = {
      tmdbId: best.id,
      mediaType: best.media_type === 'tv' ? 'tv' : 'movie',
      title: titleIt,
      year: Number.isFinite(year) ? year : undefined,
      posterUrl: best.poster_path ? `https://image.tmdb.org/t/p/w500${best.poster_path}` : undefined,
      backdropUrl: best.backdrop_path ? `https://image.tmdb.org/t/p/w1280${best.backdrop_path}` : undefined,
      voteAverage: best.vote_average ? Math.round(best.vote_average * 10) / 10 : undefined,
      overview: best.overview || undefined
    };

    tmdbLookupCache.set(key, verified);
    return verified;
  } catch {
    tmdbLookupCache.set(key, null);
    return null;
  }
}

async function fetchWpJsonPosts(source) {
  const res = await fetch(source.url, {
    headers: {
      'User-Agent': 'SuperTeo-EditorialSync/1.0',
      Accept: 'application/json'
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} su ${source.url}`);
  const posts = await res.json();
  if (!Array.isArray(posts)) return [];

  return posts.map((post) => ({
    id: String(post.id),
    title: stripTags(post.title?.rendered || ''),
    sourceName: source.name,
    sourceUrl: post.link,
    publishedAt: post.date,
    dateLabel: formatDateIt(post.date),
    coverImageUrl: post._embedded?.['wp:featuredmedia']?.[0]?.source_url || post.jetpack_featured_media_url,
    html: post.content?.rendered || post.excerpt?.rendered || ''
  }));
}

async function fetchRssPosts(sourceName, rssUrl) {
  const res = await fetch(rssUrl, {
    headers: {
      'User-Agent': 'SuperTeo-EditorialSync/1.0',
      Accept: 'application/rss+xml, application/xml, text/xml'
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} su ${rssUrl}`);
  const xml = await res.text();
  const items = Array.from(xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));

  return items.slice(0, 50).map((it, idx) => {
    const blk = it[1];
    const title = stripTags((blk.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const link = decodeHtml(((blk.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] || '').trim());
    const pubDate = ((blk.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1] || '').trim();
    const html =
      (blk.match(/<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/i) || [])[1] ||
      (blk.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] ||
      '';
    const media =
      (blk.match(/<media:content[^>]*url=["']([^"']+)["']/i) || [])[1] ||
      (blk.match(/<enclosure[^>]*url=["']([^"']+)["']/i) || [])[1];

    return {
      id: `rss-${idx}-${title.slice(0, 12)}`,
      title,
      sourceName,
      sourceUrl: link || undefined,
      publishedAt: pubDate || undefined,
      dateLabel: formatDateIt(pubDate),
      coverImageUrl: media,
      html
    };
  });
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
      'User-Agent': 'SuperTeo-EditorialSync/1.0'
    },
    body: JSON.stringify({
      files: {
        'consigli_streaming.json': {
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

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const config = JSON.parse(fs.readFileSync(args.sourcesPath, 'utf8'));
  const tmdbKey = config.tmdbApiKey || DEFAULT_TMDB_KEY;
  const maxArticles = Number(config.maxArticles || 6);

  let rawPosts = [];
  for (const src of config.sources || []) {
    try {
      const posts =
        src.type === 'rss'
          ? await fetchRssPosts(src.name, src.url)
          : await fetchWpJsonPosts(src);
      rawPosts.push(...posts);
      console.log(`[EditorialSync] Scaricati ${posts.length} articoli da ${src.name}`);
    } catch (err) {
      console.warn(`[EditorialSync] Errore su ${src.name}:`, err.message);
      if (src.fallbackRssUrl) {
        try {
          const rssPosts = await fetchRssPosts(src.name, src.fallbackRssUrl);
          rawPosts.push(...rssPosts);
          console.log(`[EditorialSync] Fallback RSS OK da ${src.name}: ${rssPosts.length} articoli`);
        } catch (err2) {
          console.warn(`[EditorialSync] Fallback RSS fallito su ${src.name}:`, err2.message);
        }
      }
    }
  }

  // Filtra e dai priorità agli articoli che parlano di consigli su cosa vedere / weekend / nuove uscite
  const scoreArticleRelevance = (post) => {
    const title = (post.title || '').toLowerCase();
    const bodyHead = stripTags(post.html).slice(0, 500).toLowerCase();
    let score = 0;
    if (/cosa vedere|nel weekend|fine settimana|stasera/i.test(title)) score += 10;
    if (/nuove uscite|catalogo|da vedere|dovete recuperare|non perdete|consigli/i.test(title)) score += 6;
    if (/netflix|prime video|disney\+|apple tv|paramount\+|now|streaming/i.test(title)) score += 4;
    if (STREAMING_KEYWORDS_REGEX.test(bodyHead)) score += 2;
    if (/perché.*non ci sono più|che fine hanno fatto|morto|incidente|polemica|gossip|box office/i.test(title)) score -= 8;
    return score;
  };

  const relevantByDate = rawPosts
    .map((p) => ({
      post: p,
      score: scoreArticleRelevance(p),
      ts: p.publishedAt ? new Date(p.publishedAt).getTime() : 0
    }))
    .filter((entry) => entry.score >= 4)
    .sort((a, b) => (Number.isNaN(b.ts) ? 0 : b.ts) - (Number.isNaN(a.ts) ? 0 : a.ts))
    .map((entry) => entry.post);

  // Dal Giovedì alla Domenica (fuso Europe/Rome), l'articolo Weekend recente (ultimi 4 giorni) resta al #1;
  // dal Lunedì al Mercoledì, tutti gli articoli restano ordinati semplicemente dal più recente.
  // L'articolo settimanale delle novità ("… da vedere questa settimana", es. Sorrisi il mercoledì) resta al #1 per 7 giorni.
  let relevant = relevantByDate;
  {
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const weeklyIdx = relevant.findIndex((p) => {
      const ts = p.publishedAt ? new Date(p.publishedAt).getTime() : 0;
      return /da vedere questa settimana|novit[àa] della settimana|uscite della settimana/i.test(p.title || '') && ts >= sevenDaysAgo;
    });
    if (weeklyIdx > 0) {
      const [wk] = relevant.splice(weeklyIdx, 1);
      relevant.unshift(wk);
    }
  }
  const romeWeekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', weekday: 'short' }).format(new Date());
  const isWeekendWindow = ['Thu', 'Fri', 'Sat', 'Sun'].includes(romeWeekday);
  if (isWeekendWindow && relevantByDate.length > 1) {
    const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
    const weekendIdx = relevantByDate.findIndex((p) => {
      const isWeekendTitle = detectPeriod(p.title) === 'Weekend';
      const ts = p.publishedAt ? new Date(p.publishedAt).getTime() : 0;
      return isWeekendTitle && (Number.isNaN(ts) || ts >= fourDaysAgo);
    });
    if (weekendIdx > 0) {
      const [wk] = relevantByDate.splice(weekendIdx, 1);
      relevant = [wk, ...relevantByDate];
    }
  }
  relevant = relevant.slice(0, maxArticles);

  const selectedPosts = relevant.length > 0 ? relevant : rawPosts.slice(0, Math.min(3, maxArticles));

  const articles = [];
  const coveredTmdbKeys = new Set();
  for (const post of selectedPosts) {
    const parsed = extractEditorialSectionsFromHtml(post.html);
    let verifiedPicks = [];
    const seenTmdb = new Set();
    const candidateByPickId = new Map();

    const articleTs = post.publishedAt ? new Date(post.publishedAt).getTime() : undefined;
    const subjectParagraphs = new Set();
    for (const rawPick of parsed.rawPicks) {
      // Paragrafo che presenta già un altro titolo: un titolo citato con "di …", "per …", "dietro …"
      // è un riferimento (opere precedenti di registi e attori, classifiche), non un consiglio
      const firstPara = String(rawPick.articleExcerpt || '').split(/\n\n/)[0];
      const candPos = findMention(firstPara, rawPick.candidateTitle);
      const paragraphHasSubject =
        subjectParagraphs.has(firstPara) ||
        [...candidateByPickId.values()].some((t) => {
          const p = findMention(firstPara, t);
          return p >= 0 && (candPos < 0 || p < candPos);
        });
      if (paragraphHasSubject && isPassingMention(rawPick.candidateTitle, firstPara)) {
        if (process.env.EDITORIAL_DEBUG) console.log(`  citato di passaggio: ${rawPick.candidateTitle}`);
        continue;
      }
      const ctx = inferPickContext(rawPick.candidateTitle, rawPick.articleExcerpt, articleTs);
      const tmdb = await verifyTitleOnTmdb(rawPick.candidateTitle, tmdbKey, rawPick.yearHint, ctx);
      if (!tmdb) continue;
      subjectParagraphs.add(firstPara);
      const dedupeKey = `${tmdb.mediaType}-${tmdb.tmdbId}`;
      if (seenTmdb.has(dedupeKey)) continue;
      seenTmdb.add(dedupeKey);
      candidateByPickId.set(`${post.id}-${dedupeKey}`, rawPick.candidateTitle);

      verifiedPicks.push({
        id: `${post.id}-${dedupeKey}`,
        title: tmdb.title,
        year: tmdb.year,
        mediaType: tmdb.mediaType,
        tmdbId: tmdb.tmdbId,
        platform: rawPick.platform,
        headline: rawPick.headline,
        articleExcerpt: rawPick.articleExcerpt,
        highlightQuote: rawPick.highlightQuote,
        badge: detectPeriod(post.title),
        posterUrl: tmdb.posterUrl,
        backdropUrl: tmdb.backdropUrl,
        voteAverage: tmdb.voteAverage,
        overview: tmdb.overview
      });
    }

    // Notizia dedicata a un titolo: se il titolo dell'articolo nomina uno dei titoli citati (anche non ancora presente
    // su TMDb, es. una docuserie appena uscita), tieni solo i titoli verificati nominati nel titolo dell'articolo e scarta
    // le opere citate di passaggio (es. i precedenti lavori del regista). Le liste "Cosa vedere…" non nominano titoli
    // nel titolo dell'articolo e restano invariate.
    //
    // Notizia su un titolo non nominato ("Questa nuovissima serie su Netflix…", "C'è un thriller di 6 episodi…"):
    // il soggetto è il titolo citato più volte nel testo; le opere citate di passaggio (precedenti lavori di autori
    // e attori, paragoni) compaiono una o due volte e vengono scartate. Vale anche se il titolo nomina un paragone
    // ("…ha già battuto Hunger Games al suo stesso gioco").
    const isListArticle = LIST_ARTICLE_RE.test(post.title);
    // "Il thriller horror di Netflix che ha scalato le classifiche…": soggetto non nominato, ma solo se il titolo
    // della notizia non nomina nessuna delle opere citate ("La serie The Lowdown torna…" resta una notizia mirata)
    const headlineNormForSubject = ` ${normalizeForMatch(post.title)} `;
    const headlineNamesAPick = verifiedPicks.some((p) =>
      [p.title, candidateByPickId.get(p.id)].some((t) => {
        const n = normalizeForMatch(t || '');
        return n.length >= 4 && headlineNormForSubject.includes(` ${n} `);
      })
    );
    const isUnnamedSubject =
      !isListArticle && (UNNAMED_SUBJECT_RE.test(post.title) || (ARTICLE_LED_SUBJECT_RE.test(post.title) && !headlineNamesAPick));

    // Lista con voci datate/numerate e anno tra parentesi ("1 dicembre – Titolo (1990 – Disney+)"): contano solo le voci,
    // non i titoli citati di passaggio nelle descrizioni (es. il remake "C'è posta per te" nella voce di un altro film)
    const hintedCandidates = parsed.rawPicks.filter((r) => r.yearHint).map((r) => r.candidateTitle);
    if (isListArticle && hintedCandidates.length >= 3) {
      const before = verifiedPicks.length;
      verifiedPicks = verifiedPicks.filter((p) => hintedCandidates.includes(candidateByPickId.get(p.id)));
      if (verifiedPicks.length < before) {
        console.log(`[EditorialSync] Lista con voci datate "${post.title}": ${verifiedPicks.length} voci (scartati ${before - verifiedPicks.length} titoli citati di passaggio)`);
      }
    }
    if (isUnnamedSubject && verifiedPicks.length > 1) {
      const textNorm = ` ${normalizeForMatch(`${parsed.fullText} ${parsed.rawPicks.map((r) => r.articleExcerpt || '').join(' ')}`)} `;
      const textLower = `${parsed.fullText} ${parsed.rawPicks.map((r) => r.articleExcerpt || '').join(' ')}`.toLowerCase();
      const mentions = (t = '') => {
        const n = normalizeForMatch(t);
        const normCount = n.length >= 2 ? textNorm.split(` ${n} `).length - 1 : 0;
        // Titoli con simboli ("3%") si perdono nella normalizzazione: conta anche il testo letterale
        const literalCount = t.trim().length >= 2 ? textLower.split(t.trim().toLowerCase()).length - 1 : 0;
        return Math.max(normCount, literalCount);
      };
      // Un titolo nominato nel titolo della notizia accanto a "questa serie" è un paragone
      // ("…ha già battuto Hunger Games", "…il problema di Reacher"): il soggetto è un altro.
      const headlineNorm = ` ${normalizeForMatch(post.title)} `;
      const notInHeadline = verifiedPicks.filter((p) => {
        const n = normalizeForMatch(candidateByPickId.get(p.id) || p.title);
        return !(n.length >= 4 && headlineNorm.includes(` ${n} `));
      });
      let pool = notInHeadline.length > 0 ? notInHeadline : verifiedPicks;
      // Notizia su una novità ("tornerà con una seconda stagione", "nuovissima serie"): il soggetto è un'opera recente,
      // non le serie di anni fa citate nel testo o i nomi dei personaggi che coincidono con vecchi titoli
      const articleYear = articleTs ? new Date(articleTs).getFullYear() : undefined;
      if (articleYear && (NEW_RELEASE_RE.test(post.title) || /\bstagione\b|\bnuovissim/i.test(post.title))) {
        const recent = pool.filter((p) => !p.year || p.year >= articleYear - 1);
        if (recent.length > 0) pool = recent;
      }
      // Solo tra i titoli verificati su TMDb: i nomi di attori/registi in grassetto non sono candidati.
      let top = pool[0];
      let topCount = top ? mentions(candidateByPickId.get(top.id)) : 0;
      for (const p of pool.slice(1)) {
        const c = mentions(candidateByPickId.get(p.id));
        if (c > topCount) {
          top = p;
          topCount = c;
        }
      }
      if (process.env.EDITORIAL_DEBUG) console.log('  menzioni:', verifiedPicks.map((p) => `${p.title}=${mentions(candidateByPickId.get(p.id))}`).join(', '));
      const focused = top ? [top] : [];
      if (focused.length < verifiedPicks.length) {
        console.log(`[EditorialSync] Notizia su un titolo "${post.title}": tengo ${top.title} (${topCount} menzioni)`);
        verifiedPicks = focused;
      }
    } else if (!/da vedere questa settimana|nuovi film e serie|\b\d+\s+(?:film|serie|titoli)\b/i.test(post.title)) {
      // Liste ("I nuovi film e serie tv da vedere questa settimana", "30 film su Netflix"): tutti i titoli contano anche se il titolo della notizia ne nomina un paio
      const headlineNorm = ` ${normalizeForMatch(post.title)} `;
      const namedInHeadline = (t) => {
        const n = normalizeForMatch(t);
        return n.length >= 4 && headlineNorm.includes(` ${n} `);
      };
      const headlineNamesACandidate =
        parsed.rawPicks.some((c) => namedInHeadline(c.candidateTitle)) || verifiedPicks.some((p) => namedInHeadline(p.title));
      if (headlineNamesACandidate) {
        const focused = verifiedPicks.filter((p) => namedInHeadline(p.title));
        if (focused.length < verifiedPicks.length) {
          console.log(`[EditorialSync] Notizia mirata "${post.title}": tengo ${focused.map((p) => p.title).join(', ') || 'nessun titolo (non ancora su TMDb)'}`);
          verifiedPicks = focused;
        }
      }
    }

    // Evita articoli doppioni cross-testata sullo stesso identico film/serie (1-2 titoli già coperti)
    if (verifiedPicks.length > 0 && verifiedPicks.length <= 2) {
      const allAlreadyCovered = verifiedPicks.every((p) => coveredTmdbKeys.has(`${p.mediaType}-${p.tmdbId}`));
      if (allAlreadyCovered) {
        console.log(`[EditorialSync] Scartato duplicato cross-testata: "${post.title}"`);
        continue;
      }
    }

    if (verifiedPicks.length > 0 || parsed.introExcerpt) {
      verifiedPicks.forEach((p) => coveredTmdbKeys.add(`${p.mediaType}-${p.tmdbId}`));
      articles.push({
        id: `${post.sourceName.toLowerCase().replace(/\s+/g, '-')}-${post.id}`,
        title: post.title,
        period: detectPeriod(post.title),
        sourceName: post.sourceName,
        sourceUrl: post.sourceUrl,
        dateLabel: post.dateLabel,
        publishedAt: post.publishedAt,
        coverImageUrl: post.coverImageUrl,
        introExcerpt: parsed.introExcerpt,
        fullText: parsed.fullText,
        picks: verifiedPicks
      });
    }
  }

  const outputFeed = {
    updatedAt: new Date().toISOString(),
    headline: 'Cosa Vedere Oggi & Nel Weekend',
    articles
  };

  const jsonString = JSON.stringify(outputFeed, null, 2);
  if (!args.dryRun) {
    fs.writeFileSync(args.out, jsonString, 'utf8');
    console.log(`[EditorialSync] Salvato ${args.out} (${articles.length} articoli).`);
  }

  if (args.gistId && args.token && !args.dryRun) {
    await uploadToGist(args.gistId, args.token, jsonString);
    console.log(`[EditorialSync] Aggiornato consigli_streaming.json sul Gist ${args.gistId}!`);
  }
}

main().catch((err) => {
  console.error('[EditorialSync] Errore fatale:', err);
  process.exit(1);
});
