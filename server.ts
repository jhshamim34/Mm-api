import express from 'express';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const SOURCE_BASE_URL = 'https://m1.multimovies.courses';

const FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

interface MediaItem {
  id: string;
  title: string;
  image: string;
  rating: string | null;
  type: 'movie' | 'series';
}

interface EpisodeItem {
  id: string;
  season: number;
  episode: number;
  title: string | null;
  runtime?: string | null;
  image?: string | null;
  description?: string | null;
}

interface SeasonGroup {
  season: number;
  totalEpisodes: number;
  episodes: EpisodeItem[];
}

interface CastMember {
  id: string;
  name: string;
  role: string;
  image: string;
}

interface RecommendedItem {
  id: string;
  title: string;
  image: string;
  type: 'movie' | 'series';
}

interface RawServerItem {
  id?: string;
  name: string;
  type: string;
  url: string;
  quality: string | null;
}

interface HlsLanguageTrack {
  name: string;
  code: string | null;
  default: boolean;
  url: string;
}

interface HlsQualityVariant {
  resolution: string | null;
  bandwidth: number | null;
  url: string;
}

interface ExtractedStreamEntry {
  label: string | null;
  m3u8: string;
  referer: string | null;
  languages: HlsLanguageTrack[];
  qualities: HlsQualityVariant[];
}

interface ServerStreamResult {
  server: string;
  quality: string | null;
  iframe: string | null;
  m3u8: string | null;
  headers: Record<string, string> | null;
  streams: ExtractedStreamEntry[];
  note?: string;
}

interface StreamBasePayload {
  id: string;
  type: 'movie' | 'series';
  title: string;
  season?: number;
  episode?: number;
  servers: ServerStreamResult[];
}

const STREAM_CACHE_TTL_MS = 5 * 60 * 1000;
const streamCache = new Map<string, { expiresAt: number; payload: StreamBasePayload }>();
const pageHtmlCache = new Map<string, { expiresAt: number; status: number; html: string }>();

interface GdHostTarget {
  label: string | null;
  hostUrl: string;
  siteKey: string;
  siteName: string;
  subServer: 'hd-1' | 'hd-3';
}
const gdMetaCache = new Map<
  string,
  { expiresAt: number; playerBase: string; targets: GdHostTarget[]; note?: string }
>();

type ServerFilterKey = 'hd-1' | 'hd-2' | 'hd-3' | 'cineverse' | 'nexus';

const LANGUAGE_ALIAS_GROUPS: string[][] = [
  ['hi', 'hin', 'hindi', 'हिन्दी'],
  ['en', 'eng', 'english'],
  ['ko', 'kor', 'kr', 'korean', '한국어'],
  ['ja', 'jap', 'jp', 'jpn', 'japanese', '日本語'],
  ['ta', 'tam', 'tamil', 'தமிழ்'],
  ['te', 'tel', 'telugu', 'తెలుగు'],
  ['ml', 'mal', 'malayalam', 'മലയാളം'],
  ['kn', 'kan', 'kannada', 'ಕನ್ನಡ'],
  ['bn', 'ben', 'bangla', 'bengali', 'বাংলা'],
  ['mr', 'mar', 'marathi', 'मराठी'],
  ['pa', 'pan', 'pun', 'punjabi', 'ਪੰਜਾਬੀ'],
  ['gu', 'guj', 'gujarati', 'ગુજરાતી'],
  ['or', 'ori', 'odia', 'oriya'],
  ['as', 'asm', 'assamese'],
  ['bho', 'bhojpuri'],
  ['ne', 'nep', 'nepali'],
  ['ur', 'urd', 'urdu', 'اردو'],
  ['es', 'spa', 'spanish', 'español'],
  ['fr', 'fre', 'fra', 'french', 'français'],
  ['de', 'ger', 'deu', 'german', 'deutsch'],
  ['zh', 'chi', 'cn', 'zho', 'chinese', 'mandarin', '中文'],
  ['id', 'ind', 'indonesian'],
  ['th', 'tha', 'thai', 'ไทย'],
  ['vi', 'vie', 'vietnamese', 'tiếng việt'],
  ['tl', 'fil', 'filipino', 'tagalog'],
  ['ar', 'ara', 'arabic', 'العربية'],
  ['ru', 'rus', 'russian', 'русский'],
  ['tr', 'tur', 'turkish', 'türkçe'],
  ['it', 'ita', 'italian', 'italiano'],
  ['pt', 'por', 'portuguese', 'português'],
];

function parseServerParam(rawServer: unknown): { filter: ServerFilterKey | null; error?: string } {
  if (rawServer === undefined || rawServer === '') {
    return { filter: null };
  }
  const s = (Array.isArray(rawServer) ? String(rawServer[0]) : String(rawServer))
    .trim()
    .toLowerCase();
  if (!s) return { filter: null };
  if (
    s === 'hd-1' ||
    s === 'hd1' ||
    s === 'streamhg' ||
    s === 'smwh' ||
    s === 'gdmirror' ||
    s === 'gd-mirror' ||
    s === 'gd mirror'
  ) {
    return { filter: 'hd-1' };
  }
  if (s === 'hd-2' || s === 'hd2' || s === 'hubcloud' || s === 'hubclude') {
    return { filter: 'hd-2' };
  }
  if (s === 'hd-3' || s === 'hd3' || s === 'earnvids' || s === 'flls') {
    return { filter: 'hd-3' };
  }
  if (s === 'cineverse') {
    return { filter: 'cineverse' };
  }
  if (s === 'nexus') {
    return { filter: 'nexus' };
  }
  return {
    filter: null,
    error:
      "Invalid 'server' parameter. Use 'hd-1' (StreamHG), 'hd-2' (HubCloud), or 'hd-3' (EarnVids).",
  };
}

function matchesServerFilter(srv: RawServerItem, filter: ServerFilterKey | null): boolean {
  const n = srv.name.toLowerCase();
  const u = srv.url.toLowerCase();
  const isGd = n.includes('gd mirror') || n.includes('gdmirror') || u.includes('iqsmartgames.com');
  if (filter === 'hd-1' || filter === 'hd-3') {
    return isGd;
  }
  if (filter === 'hd-2') {
    return n.includes('hubcloud') || u.includes('hdplay4u.tv');
  }
  if (filter === 'cineverse') {
    return n.includes('cineverse') || u.includes('modiplay.xyz');
  }
  if (filter === 'nexus') {
    return n.includes('nexus') || u.includes('moviesnexus.fun');
  }
  return (
    n.includes('cineverse') ||
    u.includes('modiplay.xyz') ||
    isGd ||
    n.includes('hubcloud') ||
    u.includes('hdplay4u.tv') ||
    n.includes('nexus') ||
    u.includes('moviesnexus.fun')
  );
}

function expandLanguageTerms(rawLang: string): string[] {
  const norm = rawLang.trim().toLowerCase();
  if (!norm) return [];
  for (const group of LANGUAGE_ALIAS_GROUPS) {
    if (group.includes(norm)) {
      return group;
    }
  }
  return [norm];
}

function matchesLanguageText(
  code: string | null | undefined,
  name: string | null | undefined,
  terms: string[]
): boolean {
  if (terms.length === 0) return true;
  const c = (code || '').trim().toLowerCase();
  const n = (name || '').trim().toLowerCase();
  return terms.some((term) => {
    if (c && c === term) return true;
    if (!n) return false;
    if (n === term) return true;
    if (term.length >= 4) {
      return n.includes(term);
    }
    const tokens = n.split(/[^a-z0-9\u00c0-\u024f\u0900-\u0d7f\uac00-\ud7af\u3040-\u30ff\u4e00-\u9fff]+/i).filter(Boolean);
    return tokens.includes(term);
  });
}

function applyLanguageFilterToPayload(
  payload: StreamBasePayload,
  rawLanguage: string
): StreamBasePayload {
  const terms = expandLanguageTerms(rawLanguage);
  if (terms.length === 0) return payload;

  const servers = payload.servers.map((srv): ServerStreamResult => {
    if (srv.streams.length === 0) {
      return srv;
    }

    const availableSet = new Set<string>();
    for (const st of srv.streams) {
      for (const lang of st.languages) {
        const label = lang.code ? `${lang.name} (${lang.code})` : lang.name;
        if (label) availableSet.add(label);
      }
    }

    const matchingStreams: ExtractedStreamEntry[] = [];
    for (const st of srv.streams) {
      if (st.languages.length > 0) {
        const matchedLangs = st.languages
          .filter((lang) => matchesLanguageText(lang.code, lang.name, terms))
          .map((lang, idx) => ({ ...lang, default: idx === 0 }));
        if (matchedLangs.length > 0) {
          matchingStreams.push({
            ...st,
            languages: matchedLangs,
          });
        }
      } else if (st.label && matchesLanguageText(null, st.label, terms)) {
        matchingStreams.push(st);
      }
    }

    if (matchingStreams.length === 0) {
      const avail = Array.from(availableSet);
      return {
        ...srv,
        m3u8: null,
        headers: null,
        streams: [],
        note:
          avail.length > 0
            ? `Requested language '${rawLanguage}' not found on ${srv.server}. Available: ${avail.join(', ')}`
            : `Requested language '${rawLanguage}' not found on ${srv.server}.`,
      };
    }

    const primary = matchingStreams[0];
    return {
      ...srv,
      m3u8: primary.m3u8,
      headers: primary.referer ? { Referer: primary.referer } : srv.headers,
      streams: matchingStreams,
    };
  });

  return {
    ...payload,
    servers,
  };
}

function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      host === '::1'
    ) {
      return false;
    }
    if (
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return false;
    }
    const m172 = host.match(/^172\.(\d+)\./);
    if (m172) {
      const second = Number.parseInt(m172[1], 10);
      if (second >= 16 && second <= 31) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function unpackDeanEdwards(source: string): string | null {
  const m = source.match(
    /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\((['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(['"]\|['"]\)/
  );
  if (!m) return null;
  const p = m[2].replace(/\\([\\'"])/g, '$1');
  const a = Number.parseInt(m[3], 10);
  let c = Number.parseInt(m[4], 10);
  const k = m[6].split('|');
  if (!Number.isFinite(a) || !Number.isFinite(c) || a < 2 || a > 62) {
    return null;
  }
  const digits = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const baseConvert = (num: number, radix: number): string => {
    if (radix <= 36) return num.toString(radix);
    if (num === 0) return '0';
    let res = '';
    let n = num;
    while (n > 0) {
      res = digits[n % radix] + res;
      n = Math.floor(n / radix);
    }
    return res;
  };
  const dict = new Map<string, string>();
  while (c--) {
    const key = baseConvert(c, a);
    dict.set(key, k[c] || key);
  }
  return p.replace(/\b\w+\b/g, (word) => dict.get(word) ?? word);
}

function extractVideoUrlsFromText(text: string): string[] {
  const urls = new Set<string>();
  const m3u8Matches = text.match(/https?:\/\/[^\s"'<>`\\]+\.(?:m3u8|txt)(?:\?[^\s"'<>`\\]*)?/gi);
  if (m3u8Matches) {
    for (const u of m3u8Matches) {
      const cleaned = u.replace(/\\+$/, '');
      if (
        isSafeExternalUrl(cleaned) &&
        (cleaned.toLowerCase().includes('.m3u8') || cleaned.toLowerCase().includes('master.txt'))
      ) {
        urls.add(cleaned);
      }
    }
  }
  const mp4Matches = text.match(/https?:\/\/[^\s"'<>`\\]+\.mp4(?:\?[^\s"'<>`\\]*)?/gi);
  if (mp4Matches) {
    for (const u of mp4Matches) {
      const cleaned = u.replace(/\\+$/, '');
      if (isSafeExternalUrl(cleaned)) urls.add(cleaned);
    }
  }
  return Array.from(urls);
}

function parseHlsAttrs(attrLine: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(attrLine)) !== null) {
    attrs[match[1]] = match[3] !== undefined ? match[3] : (match[4] || '');
  }
  return attrs;
}

async function fetchAndParseHlsManifest(
  manifestUrl: string,
  extraHeaders: Record<string, string> = {}
): Promise<{ languages: HlsLanguageTrack[]; qualities: HlsQualityVariant[] }> {
  if (!isSafeExternalUrl(manifestUrl)) {
    return { languages: [], qualities: [] };
  }
  try {
    const res = await fetch(manifestUrl, {
      headers: { ...FETCH_HEADERS, ...extraHeaders },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { languages: [], qualities: [] };
    const text = await res.text();
    if (!text.includes('#EXTM3U')) {
      return { languages: [], qualities: [] };
    }

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const languages: HlsLanguageTrack[] = [];
    const qualities: HlsQualityVariant[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-MEDIA:')) {
        const attrs = parseHlsAttrs(line.slice('#EXT-X-MEDIA:'.length));
        if (attrs.TYPE === 'AUDIO' && attrs.URI) {
          try {
            const resolved = new URL(attrs.URI, manifestUrl).toString();
            if (isSafeExternalUrl(resolved)) {
              languages.push({
                name: attrs.NAME || attrs.LANGUAGE || 'Audio',
                code: attrs.LANGUAGE || null,
                default: attrs.DEFAULT === 'YES',
                url: resolved,
              });
            }
          } catch {
            // ignore invalid URI
          }
        }
      } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const attrs = parseHlsAttrs(line.slice('#EXT-X-STREAM-INF:'.length));
        const nextLine = lines[i + 1];
        if (nextLine && !nextLine.startsWith('#')) {
          try {
            const resolved = new URL(nextLine, manifestUrl).toString();
            if (isSafeExternalUrl(resolved)) {
              const bw = attrs.BANDWIDTH ? Number.parseInt(attrs.BANDWIDTH, 10) : null;
              qualities.push({
                resolution: attrs.RESOLUTION || null,
                bandwidth: bw && Number.isFinite(bw) ? bw : null,
                url: resolved,
              });
            }
          } catch {
            // ignore invalid URI
          }
        }
      }
    }

    return { languages, qualities };
  } catch {
    return { languages: [], qualities: [] };
  }
}

function decodePaStreamUrl(encoded: string, sealKey: string): string | null {
  if (!encoded.startsWith('pa!~')) {
    return isSafeExternalUrl(encoded) ? encoded : null;
  }
  try {
    const payload = encoded.slice(4).replace(/-/g, '+').replace(/_/g, '/');
    const buf = Buffer.from(payload, 'base64');
    let out = '';
    for (let i = 0; i < buf.length; i++) {
      out += String.fromCharCode(buf[i] ^ sealKey.charCodeAt(i % sealKey.length));
    }
    return isSafeExternalUrl(out) ? out : null;
  } catch {
    return null;
  }
}

async function extractHubCloudStreams(
  embedUrl: string
): Promise<{ streams: ExtractedStreamEntry[]; headers: Record<string, string> | null; note?: string }> {
  if (!isSafeExternalUrl(embedUrl)) return { streams: [], headers: null };
  const res = await fetch(embedUrl, {
    headers: { ...FETCH_HEADERS, Referer: `${SOURCE_BASE_URL}/` },
    signal: AbortSignal.timeout(3500),
  });
  if (!res.ok) {
    return { streams: [], headers: null, note: `HubCloud returned HTTP ${res.status}` };
  }
  const html = await res.text();

  const keyMatch = html.match(/window\.__PA_SEAL_KEY__\s*=\s*['"]([^'"]+)['"]/);
  const sealKey = keyMatch ? keyMatch[1] : 'pa4u-stream-seal-v1';
  const embedOrigin = `${new URL(embedUrl).origin}/`;
  const reqHeaders = { Referer: embedOrigin };

  const candidates: Array<{ label: string | null; url: string; fallbackLangs: HlsLanguageTrack[] }> = [];

  const playMatch = html.match(/window\.__PA_PLAY__\s*=\s*(\{[\s\S]*?\});/);
  if (playMatch) {
    try {
      const data = JSON.parse(playMatch[1]) as {
        streams?: Array<{
          m3u8_url?: string;
          label?: string | null;
          version_slug?: string | null;
          languages?: Array<{ code?: string; name?: string }>;
        }>;
      };
      for (const s of data.streams || []) {
        if (!s.m3u8_url) continue;
        const decoded = decodePaStreamUrl(s.m3u8_url, sealKey);
        if (!decoded) continue;
        const langLabel =
          s.label ||
          s.version_slug ||
          (s.languages && s.languages.length > 0
            ? s.languages.map((l) => l.name || l.code).filter(Boolean).join(', ')
            : null);
        const fallbackLangs: HlsLanguageTrack[] = (s.languages || []).map((l, idx) => ({
          name: l.name || l.code || 'Audio',
          code: l.code || null,
          default: idx === 0,
          url: decoded,
        }));
        candidates.push({ label: langLabel, url: decoded, fallbackLangs });
      }
    } catch {
      // ignore malformed JSON
    }
  }

  for (const u of extractVideoUrlsFromText(html)) {
    if (!candidates.some((c) => c.url === u)) {
      candidates.push({ label: null, url: u, fallbackLangs: [] });
    }
  }

  const streams = await Promise.all(
    candidates.map(async (c) => {
      const parsed = await fetchAndParseHlsManifest(c.url, {
        Referer: embedOrigin,
        Origin: embedOrigin.slice(0, -1),
      });
      return {
        label: c.label,
        m3u8: c.url,
        referer: embedOrigin,
        languages: parsed.languages.length > 0 ? parsed.languages : c.fallbackLangs,
        qualities: parsed.qualities,
      };
    })
  );

  return {
    streams,
    headers: streams.length > 0 ? reqHeaders : null,
  };
}

async function getGdMirrorTargets(
  embedUrl: string
): Promise<{ playerBase: string; targets: GdHostTarget[]; note?: string }> {
  const cached = gdMetaCache.get(embedUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return { playerBase: cached.playerBase, targets: cached.targets, note: cached.note };
  }

  if (!isSafeExternalUrl(embedUrl)) {
    return { playerBase: '', targets: [] };
  }

  const res = await fetch(embedUrl, {
    headers: { ...FETCH_HEADERS, Referer: `${SOURCE_BASE_URL}/` },
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    return { playerBase: '', targets: [], note: `GD mirror returned HTTP ${res.status}` };
  }
  const html = await res.text();

  const finalId = html.match(/let\s+FinalID\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const idType = html.match(/let\s+idType\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const myKey = html.match(/let\s+myKey\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const playerBase = html.match(/let\s+player_base\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const apiUrlBase = html.match(/let\s+api_url\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const season = html.match(/let\s+season\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const epname = html.match(/let\s+epname\s*=\s*['"]([^'"]+)['"]/)?.[1];

  if (!finalId || !idType || !myKey || !playerBase || !apiUrlBase) {
    return { playerBase: '', targets: [] };
  }

  const isSeries = embedUrl.includes('/embed/tv/') || (season !== undefined && epname !== undefined);
  const apiEndpoint = isSeries
    ? `${apiUrlBase}/myseriesapi?${encodeURIComponent(idType)}=${encodeURIComponent(finalId)}&season=${encodeURIComponent(season || '1')}&epname=${encodeURIComponent(epname || '1')}&key=${encodeURIComponent(myKey)}`
    : `${apiUrlBase}/mymovieapi?${encodeURIComponent(idType)}=${encodeURIComponent(finalId)}&key=${encodeURIComponent(myKey)}`;

  if (!isSafeExternalUrl(apiEndpoint) || !isSafeExternalUrl(playerBase)) {
    return { playerBase: '', targets: [] };
  }

  const apiRes = await fetch(apiEndpoint, {
    headers: { ...FETCH_HEADERS, Referer: embedUrl },
    signal: AbortSignal.timeout(3000),
  });
  if (!apiRes.ok) {
    return { playerBase, targets: [], note: `GD mirror API returned HTTP ${apiRes.status}` };
  }
  const apiJson = (await apiRes.json()) as {
    success?: boolean;
    data?: Array<{ filename?: string; fileslug?: string }>;
  };
  const items = (apiJson.data || []).filter((d): d is { filename?: string; fileslug: string } =>
    Boolean(d.fileslug)
  );
  if (items.length === 0) {
    return { playerBase, targets: [] };
  }

  const embedHelperUrl = `${playerBase}/embedhelper2.php`;
  if (!isSafeExternalUrl(embedHelperUrl)) {
    return { playerBase, targets: [] };
  }

  const embedOrigin = new URL(embedUrl).hostname;
  const playerOrigin = new URL(playerBase).hostname;

  const targets: GdHostTarget[] = [];
  await Promise.allSettled(
    items.slice(0, 3).map(async (item) => {
      const helperRes = await fetch(embedHelperUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...FETCH_HEADERS,
          Referer: `${playerBase}/evid/${encodeURIComponent(item.fileslug)}`,
        },
        body: new URLSearchParams({
          sid: item.fileslug,
          UserFavSite: '',
          currentDomain: JSON.stringify([embedOrigin, playerOrigin]),
        }).toString(),
        signal: AbortSignal.timeout(3000),
      });
      if (!helperRes.ok) return;
      const helperJson = (await helperRes.json()) as {
        sources?: Record<string, { siteUrl?: string; friendlyName?: string }>;
        mresult?: string;
      };
      if (!helperJson.mresult || !helperJson.sources) return;
      const decodedMap = JSON.parse(
        Buffer.from(helperJson.mresult, 'base64').toString('utf8')
      ) as Record<string, string>;

      for (const [siteKey, fileCode] of Object.entries(decodedMap)) {
        const srcInfo = helperJson.sources[siteKey];
        const friendly = (srcInfo?.friendlyName || siteKey).toLowerCase();
        let subServer: 'hd-1' | 'hd-3' | null = null;
        if (siteKey === 'smwh' || friendly.includes('streamhg')) {
          subServer = 'hd-1';
        } else if (siteKey === 'flls' || friendly.includes('earnvids')) {
          subServer = 'hd-3';
        }
        if (!subServer) continue;

        if (srcInfo?.siteUrl && fileCode) {
          const full = `${srcInfo.siteUrl}${fileCode}`;
          if (isSafeExternalUrl(full)) {
            targets.push({
              label: item.filename || null,
              hostUrl: full,
              siteKey,
              siteName: subServer === 'hd-1' ? 'StreamHG' : 'EarnVids',
              subServer,
            });
          }
        }
      }
    })
  );

  if (gdMetaCache.size >= 100) {
    const firstKey = gdMetaCache.keys().next().value;
    if (firstKey) gdMetaCache.delete(firstKey);
  }
  gdMetaCache.set(embedUrl, {
    expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
    playerBase,
    targets,
  });

  return { playerBase, targets };
}

async function extractGdMirrorSubServers(
  srv: RawServerItem,
  filter: ServerFilterKey | null
): Promise<ServerStreamResult[]> {
  const { playerBase, targets, note } = await getGdMirrorTargets(srv.url);

  const wantedSubs: Array<'hd-1' | 'hd-3'> =
    filter === 'hd-1' ? ['hd-1'] : filter === 'hd-3' ? ['hd-3'] : ['hd-1', 'hd-3'];

  const activeTargets = targets.filter((t) => wantedSubs.includes(t.subServer));
  const entriesBySub = new Map<'hd-1' | 'hd-3', ExtractedStreamEntry[]>([
    ['hd-1', []],
    ['hd-3', []],
  ]);
  const noteBySub = new Map<'hd-1' | 'hd-3', string>();
  const seenM3u8 = new Set<string>();

  await Promise.allSettled(
    activeTargets.map(async (target) => {
      const hRes = await fetch(target.hostUrl, {
        headers: { ...FETCH_HEADERS, Referer: `${playerBase}/` },
        signal: AbortSignal.timeout(3000),
      });
      if (!hRes.ok) {
        noteBySub.set(target.subServer, `${target.siteName} returned HTTP ${hRes.status}`);
        return;
      }
      const hHtml = await hRes.text();
      if (/no longer available|expired or has been deleted/i.test(hHtml)) {
        noteBySub.set(
          target.subServer,
          `File is no longer available on ${target.siteName}`
        );
        return;
      }
      const unpacked = unpackDeanEdwards(hHtml);
      if (!unpacked) return;

      const linksMatch = unpacked.match(/var\s+links\s*=\s*(\{[^}]+\})/);
      let chosenUrl: string | null = null;
      if (linksMatch) {
        try {
          const linksObj = JSON.parse(linksMatch[1]) as {
            hls4?: string;
            hls3?: string;
            hls2?: string;
          };
          const rawCandidate = linksObj.hls4 || linksObj.hls3 || linksObj.hls2;
          if (rawCandidate) {
            const resolved = new URL(rawCandidate, target.hostUrl).toString();
            if (isSafeExternalUrl(resolved)) {
              chosenUrl = resolved;
            }
          }
        } catch {
          // ignore malformed links JSON
        }
      }

      if (!chosenUrl) {
        const fallback = extractVideoUrlsFromText(unpacked)[0];
        if (fallback) chosenUrl = fallback;
      }

      if (!chosenUrl || seenM3u8.has(chosenUrl)) return;
      seenM3u8.add(chosenUrl);

      const hostRef = `${new URL(target.hostUrl).origin}/`;
      const parsed = await fetchAndParseHlsManifest(chosenUrl, {
        Referer: hostRef,
      });
      entriesBySub.get(target.subServer)?.push({
        label: target.label ? `${target.siteName} · ${target.label}` : target.siteName,
        m3u8: chosenUrl,
        referer: hostRef,
        languages: parsed.languages,
        qualities: parsed.qualities,
      });
    })
  );

  return wantedSubs.map((sub): ServerStreamResult => {
    const entries = entriesBySub.get(sub) || [];
    entries.sort((a, b) => {
      const aLocked = a.m3u8.includes('asn=') ? 1 : 0;
      const bLocked = b.m3u8.includes('asn=') ? 1 : 0;
      return aLocked - bLocked;
    });
    const primaryRef = entries[0]?.referer ?? null;
    const subNote = noteBySub.get(sub) || note;
    return {
      server: sub === 'hd-1' ? 'StreamHG' : 'EarnVids',
      quality: srv.quality,
      iframe: srv.url,
      m3u8: entries[0]?.m3u8 ?? null,
      headers: primaryRef ? { Referer: primaryRef } : null,
      streams: entries,
      ...(entries.length === 0 && subNote ? { note: subNote } : {}),
    };
  });
}

async function extractBlockedOrGenericServer(
  embedUrl: string,
  serverName: string
): Promise<{ streams: ExtractedStreamEntry[]; headers: Record<string, string> | null; note?: string }> {
  if (!isSafeExternalUrl(embedUrl)) return { streams: [], headers: null };

  let lastStatus = 0;
  let lastCfChallenge = false;

  try {
    const res = await fetch(embedUrl, {
      headers: {
        ...FETCH_HEADERS,
        Referer: `${SOURCE_BASE_URL}/`,
        'Sec-Fetch-Dest': 'iframe',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'cross-site',
      },
      signal: AbortSignal.timeout(2500),
    });
    lastStatus = res.status;
    if (res.headers.get('cf-mitigated') === 'challenge') {
      lastCfChallenge = true;
    }
    if (res.ok) {
      const html = await res.text();
      if (html.includes('Just a moment...') || html.includes('cf_chl_opt')) {
        lastCfChallenge = true;
      } else {
        const unpacked = unpackDeanEdwards(html);
        const corpus = unpacked ? `${html}\n${unpacked}` : html;
        const foundUrls = extractVideoUrlsFromText(corpus);
        if (foundUrls.length > 0) {
          const refOrigin = `${new URL(embedUrl).origin}/`;
          const streams = await Promise.all(
            foundUrls.map(async (u) => {
              const parsed = await fetchAndParseHlsManifest(u, { Referer: refOrigin });
              return {
                label: serverName,
                m3u8: u,
                referer: refOrigin,
                languages: parsed.languages,
                qualities: parsed.qualities,
              };
            })
          );
          return { streams, headers: { Referer: refOrigin } };
        }
      }
    }
  } catch {
    // timeout or fetch failure
  }

  let note: string | undefined;
  if (lastStatus === 403 || lastCfChallenge) {
    note = `${serverName} is protected by Cloudflare challenge (HTTP ${lastStatus || 403})`;
  } else if (lastStatus === 429) {
    note = `${serverName} is rate-limited by Cloudflare (HTTP 429)`;
  } else if (lastStatus > 0 && lastStatus !== 200) {
    note = `${serverName} returned HTTP ${lastStatus}`;
  }

  return { streams: [], headers: null, note };
}

async function resolveServerStream(
  srv: RawServerItem,
  filter: ServerFilterKey | null
): Promise<ServerStreamResult[]> {
  const lowerUrl = srv.url.toLowerCase();
  const lowerName = srv.name.toLowerCase();

  if (
    srv.type !== 'iframe' ||
    lowerUrl.includes('.m3u8') ||
    lowerUrl.includes('.mp4')
  ) {
    const valid = isSafeExternalUrl(srv.url);
    const parsed = valid ? await fetchAndParseHlsManifest(srv.url) : { languages: [], qualities: [] };
    return [
      {
        server: srv.name,
        quality: srv.quality,
        iframe: null,
        m3u8: valid ? srv.url : null,
        headers: null,
        streams: valid
          ? [{ label: srv.name, m3u8: srv.url, referer: null, languages: parsed.languages, qualities: parsed.qualities }]
          : [],
      },
    ];
  }

  if (lowerUrl.includes('iqsmartgames.com') || lowerName.includes('gd mirror') || lowerName.includes('gdmirror')) {
    try {
      return await extractGdMirrorSubServers(srv, filter);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Extraction failed';
      const fallbackNames =
        filter === 'hd-1'
          ? ['StreamHG']
          : filter === 'hd-3'
            ? ['EarnVids']
            : ['StreamHG', 'EarnVids'];
      return fallbackNames.map((name) => ({
        server: name,
        quality: srv.quality,
        iframe: srv.url,
        m3u8: null,
        headers: null,
        streams: [],
        note: msg,
      }));
    }
  }

  let resolved: {
    streams: ExtractedStreamEntry[];
    headers: Record<string, string> | null;
    note?: string;
  } = { streams: [], headers: null };

  try {
    if (lowerUrl.includes('hdplay4u.tv') || lowerName.includes('hubcloud')) {
      resolved = await extractHubCloudStreams(srv.url);
    } else {
      resolved = await extractBlockedOrGenericServer(srv.url, srv.name);
    }
  } catch (err) {
    resolved = {
      streams: [],
      headers: null,
      note: err instanceof Error ? err.message : 'Extraction failed',
    };
  }

  return [
    {
      server: srv.name,
      quality: srv.quality,
      iframe: srv.url,
      m3u8: resolved.streams[0]?.m3u8 ?? null,
      headers: resolved.headers,
      streams: resolved.streams,
      ...(resolved.note ? { note: resolved.note } : {}),
    },
  ];
}

function extractIdFromHref(href: string): string {
  const cleaned = href.trim().replace(/^https?:\/\/[^/]+/, '');
  const segments = cleaned.split('/').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : '';
}

function extractType(href: string, metaText = ''): 'movie' | 'series' {
  const lowerHref = href.toLowerCase();
  const lowerMeta = metaText.toLowerCase();
  if (lowerHref.includes('/series/') || lowerMeta.includes('series') || lowerMeta.includes('tv')) {
    return 'series';
  }
  return 'movie';
}

function parsePageParam(rawPages: unknown): { page?: number; error?: string } {
  if (rawPages === undefined || rawPages === '') {
    return { page: 1 };
  }
  const pageStr = Array.isArray(rawPages) ? String(rawPages[0]) : String(rawPages);
  if (!/^\d+$/.test(pageStr)) {
    return { error: "Invalid 'pages' query parameter. Expected a positive integer." };
  }
  const page = Number.parseInt(pageStr, 10);
  if (page < 1 || page > 10000) {
    return { error: "Invalid 'pages' query parameter. Must be between 1 and 10000." };
  }
  return { page };
}

function parseIdParam(rawId: unknown): { id?: string; error?: string } {
  if (rawId === undefined || rawId === '') {
    return { error: "Missing 'id' query parameter." };
  }
  const idStr = (Array.isArray(rawId) ? String(rawId[0]) : String(rawId)).trim();
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(idStr)) {
    return { error: "Invalid 'id' query parameter." };
  }
  return { id: idStr };
}

async function fetchHtml(targetUrl: string): Promise<{ status: number; html: string }> {
  const response = await fetch(targetUrl, {
    headers: FETCH_HEADERS,
    signal: AbortSignal.timeout(15000),
  });
  const html = await response.text();
  return { status: response.status, html };
}

function parseTotalPages($: CheerioAPI, resultCount: number): number {
  const paginationText = $('.pagination').text().replace(/\s+/g, ' ').trim();
  const pageOfMatch = paginationText.match(/Page\s+\d+\s+of\s+(\d+)/i);
  if (pageOfMatch) {
    return Number.parseInt(pageOfMatch[1], 10);
  }

  let maxPage = 0;
  $('.pagination a').each((_, el) => {
    const text = $(el).text().trim();
    if (/^\d+$/.test(text)) {
      const n = Number.parseInt(text, 10);
      if (n > maxPage) maxPage = n;
    }
    const href = $(el).attr('href') || '';
    const hrefMatch = href.match(/[?&](?:page|featured)=(\d+)/);
    if (hrefMatch) {
      const n = Number.parseInt(hrefMatch[1], 10);
      if (n > maxPage) maxPage = n;
    }
  });

  if (maxPage > 0) {
    return maxPage;
  }

  return resultCount > 0 ? 1 : 0;
}

function parsePosterCards($: CheerioAPI): MediaItem[] {
  const results: MediaItem[] = [];

  $('article.poster-card').each((_, el) => {
    const card = $(el);
    const artLink = card.find('a.poster-art');
    const captionLink = card.find('.poster-caption a');
    const href = artLink.attr('href') || captionLink.attr('href') || '';

    const id = extractIdFromHref(href);
    const title =
      captionLink.text().trim() ||
      artLink.attr('aria-label')?.trim() ||
      card.find('img').attr('alt')?.trim() ||
      '';

    const imgEl = card.find('img');
    const image = imgEl.attr('src') || imgEl.attr('data-src') || '';

    const ratingText = card.find('.poster-rating').text().replace(/★/g, '').trim();
    const rating = ratingText.length > 0 ? ratingText : null;

    const metaText = card.find('.poster-meta').text().trim();
    const type = extractType(href, metaText);

    if (id && title) {
      results.push({
        id,
        title,
        image,
        rating,
        type,
      });
    }
  });

  return results;
}

function parseWatchItem(html: string): {
  titleId?: number;
  title?: string;
  poster?: string;
  backdrop?: string;
  type?: string;
  url?: string;
} | null {
  const match = html.match(/const\s+watchItem\s*=\s*(\{[\s\S]*?\});/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function parseWatchConfig(html: string): {
  initialServers?: Array<{ id?: string; name?: string; url?: string }>;
} | null {
  const match = html.match(/const\s+watchConfig\s*=\s*(\{[\s\S]*?\});/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function extractTmdbId($: CheerioAPI, html: string): string | null {
  const urls: string[] = [];

  $('.server-chip').each((_, el) => {
    const u = $(el).attr('data-url');
    if (u) urls.push(u);
  });

  const watchConfig = parseWatchConfig(html);
  if (watchConfig?.initialServers) {
    for (const s of watchConfig.initialServers) {
      if (s.url) urls.push(s.url);
    }
  }

  for (const url of urls) {
    const m1 = url.match(/\/embed\/tmdb\/(?:movie|tv)\?[^"]*?\bid=(\d+)/i);
    if (m1) return m1[1];
    const m2 = url.match(/\/embed\/(?:movie|tv)\/(\d+)/i);
    if (m2) return m2[1];
    const m3 = url.match(/moviesnexus\.fun\/(?:movie|tv)\/(\d+)/i);
    if (m3) return m3[1];
    const m4 = url.match(/vidbolt\.xyz\/(?:movie|tv)\/(\d+)/i);
    if (m4) return m4[1];
    const m5 = url.match(/\/series\/tmdb-tv-(\d+)/i);
    if (m5) return m5[1];
  }

  return null;
}

function detectIsSeries($: CheerioAPI, html: string): boolean {
  const canonical = $('link[rel="canonical"]').attr('href') || '';
  if (canonical.includes('/series/')) return true;
  if (canonical.includes('/movie/')) return false;
  const watchItem = parseWatchItem(html);
  if (watchItem?.type === 'tv' || watchItem?.url?.startsWith('/series/')) return true;
  return false;
}

function extractSeasonEpisodes(
  $: CheerioAPI,
  seriesId: string,
  seasonNumber: number
): EpisodeItem[] {
  const episodes: EpisodeItem[] = [];
  const container = $(`#cinejoy-season-${seasonNumber}`);
  const cards = container.length > 0 ? container.find('.cinejoy-ep-card') : $('.cinejoy-ep-card');

  cards.each((_, el) => {
    const card = $(el);
    const linkEl = card.find('a.cinejoy-ep-thumb-link, a.cinejoy-ep-name').first();
    const href = linkEl.attr('href') || '';

    let epNum = 0;
    const hrefMatch = href.match(/\/season\/(\d+)\/episode\/(\d+)/);
    if (hrefMatch) {
      epNum = Number.parseInt(hrefMatch[2], 10);
    } else {
      const badgeNum = card.find('.cinejoy-ep-badge-num').text().replace(/[^\d]/g, '');
      if (badgeNum) epNum = Number.parseInt(badgeNum, 10);
    }

    if (!epNum) return;

    const rawTitle = card.find('.cinejoy-ep-name').text().replace(/\s+/g, ' ').trim();
    const title = rawTitle.length > 0 ? rawTitle : null;
    const runtime = card.find('.cinejoy-ep-badge-time').text().replace(/\s+/g, ' ').trim() || null;
    const imgEl = card.find('.cinejoy-ep-img');
    const image =
      imgEl.attr('src') ||
      card.find('a.cinejoy-ep-thumb-link').attr('data-episode-backdrop') ||
      null;
    const description = card.find('.cinejoy-ep-desc').text().replace(/\s+/g, ' ').trim() || null;

    episodes.push({
      id: `${seriesId}/season/${seasonNumber}/episode/${epNum}`,
      season: seasonNumber,
      episode: epNum,
      title,
      runtime,
      image,
      description,
    });
  });

  episodes.sort((a, b) => a.episode - b.episode);
  return episodes;
}

async function handleCatalogRequest(
  targetUrl: string,
  page: number,
  res: express.Response
): Promise<void> {
  try {
    const { status, html } = await fetchHtml(targetUrl);
    if (status < 200 || status >= 300) {
      res.status(status).json({
        error: `Upstream request failed with status ${status}`,
      });
      return;
    }

    const $ = cheerio.load(html);
    const results = parsePosterCards($);
    const totalPages = parseTotalPages($, results.length);

    res.json({
      page,
      totalPages,
      results,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch catalog';
    res.status(502).json({ error: message });
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // 1. Featured
  app.get('/api/mm/featured', async (req, res) => {
    const parsed = parsePageParam(req.query.pages);
    if (parsed.error || !parsed.page) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const targetUrl = `${SOURCE_BASE_URL}/catalog?featured=${encodeURIComponent(String(parsed.page))}`;
    await handleCatalogRequest(targetUrl, parsed.page, res);
  });

  // 2. Latest Movies
  app.get('/api/mm/latestmovies', async (req, res) => {
    const parsed = parsePageParam(req.query.pages);
    if (parsed.error || !parsed.page) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const targetUrl = `${SOURCE_BASE_URL}/catalog?type=movie&sort=latest&page=${encodeURIComponent(String(parsed.page))}`;
    await handleCatalogRequest(targetUrl, parsed.page, res);
  });

  // 3. Latest Series
  app.get('/api/mm/latestseries', async (req, res) => {
    const parsed = parsePageParam(req.query.pages);
    if (parsed.error || !parsed.page) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const targetUrl = `${SOURCE_BASE_URL}/catalog?type=tv&sort=latest&page=${encodeURIComponent(String(parsed.page))}`;
    await handleCatalogRequest(targetUrl, parsed.page, res);
  });

  // 4. Search
  app.get('/api/mm/search', async (req, res) => {
    const rawQ = req.query.q;
    const query = (Array.isArray(rawQ) ? String(rawQ[0]) : String(rawQ ?? '')).trim();
    if (!query || query.length > 200) {
      res.status(400).json({
        error: "Invalid or missing 'q' query parameter.",
      });
      return;
    }

    const targetUrl = `${SOURCE_BASE_URL}/search?q=${encodeURIComponent(query)}`;

    try {
      const { status, html } = await fetchHtml(targetUrl);
      if (status < 200 || status >= 300) {
        res.status(status).json({
          error: `Upstream request failed with status ${status}`,
        });
        return;
      }

      const $ = cheerio.load(html);
      const results = parsePosterCards($);
      const totalPages = parseTotalPages($, results.length);

      res.json({
        query,
        totalPages,
        results,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to search catalog';
      res.status(502).json({ error: message });
    }
  });

  // 5. Episodes (Movie or Series)
  app.get('/api/mm/episodes', async (req, res) => {
    const parsed = parseIdParam(req.query.id);
    if (parsed.error || !parsed.id) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const requestedId = parsed.id;
    const firstUrl = `${SOURCE_BASE_URL}/series/${encodeURIComponent(requestedId)}/season/1/episode/1`;

    try {
      const { status, html } = await fetchHtml(firstUrl);
      if (status === 404) {
        res.status(404).json({ error: 'Title not found.' });
        return;
      }
      if (status < 200 || status >= 300) {
        res.status(status).json({
          error: `Upstream request failed with status ${status}`,
        });
        return;
      }

      const $ = cheerio.load(html);
      const watchItem = parseWatchItem(html);
      const canonical = $('link[rel="canonical"]').attr('href') || '';
      const baseCanonical = canonical.replace(/\/season\/\d+\/episode\/\d+\/?$/i, '');
      const canonicalId =
        extractIdFromHref(watchItem?.url || baseCanonical) || requestedId;
      const title =
        $('.cinejoy-detail-title').text().trim() || watchItem?.title || requestedId;
      const isSeries = detectIsSeries($, html);

      if (!isSeries) {
        const specRuntime =
          $('.cinejoy-spec-row')
            .filter((_, el) => $(el).find('.cinejoy-spec-label').text().trim().toLowerCase() === 'runtime')
            .find('.cinejoy-spec-val')
            .text()
            .trim() || null;
        const image =
          $('#watchAmbientImage').attr('src') || watchItem?.backdrop || watchItem?.poster || null;
        const description =
          $('#cinejoyOverview')
            .text()
            .replace(/&nbsp;/gi, ' ')
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim() || null;

        res.json({
          id: canonicalId,
          type: 'movie',
          title,
          totalSeasons: 1,
          totalEpisodes: 1,
          seasons: [
            {
              season: 1,
              totalEpisodes: 1,
              episodes: [
                {
                  id: canonicalId,
                  season: 1,
                  episode: 1,
                  title: 'Episode 1',
                  runtime: specRuntime,
                  image,
                  description,
                },
              ],
            },
          ],
        });
        return;
      }

      const seasonNumbers: number[] = [];
      $('.cinejoy-season-select option').each((_, el) => {
        const val = $(el).attr('value') || '';
        if (/^\d+$/.test(val)) {
          const n = Number.parseInt(val, 10);
          if (!seasonNumbers.includes(n)) seasonNumbers.push(n);
        }
      });
      if (seasonNumbers.length === 0) {
        seasonNumbers.push(1);
      }
      seasonNumbers.sort((a, b) => a - b);

      const seasonsMap = new Map<number, EpisodeItem[]>();
      const firstSeasonNum = seasonNumbers[0];
      seasonsMap.set(firstSeasonNum, extractSeasonEpisodes($, canonicalId, firstSeasonNum));

      const remainingSeasons = seasonNumbers.filter((s) => s !== firstSeasonNum);
      if (remainingSeasons.length > 0) {
        const extraPages = await Promise.all(
          remainingSeasons.map(async (sNum) => {
            const url = `${SOURCE_BASE_URL}/series/${encodeURIComponent(canonicalId)}/season/${sNum}/episode/1`;
            const pageRes = await fetchHtml(url);
            if (pageRes.status >= 200 && pageRes.status < 300) {
              const $s = cheerio.load(pageRes.html);
              return { sNum, episodes: extractSeasonEpisodes($s, canonicalId, sNum) };
            }
            return { sNum, episodes: [] as EpisodeItem[] };
          })
        );
        for (const item of extraPages) {
          seasonsMap.set(item.sNum, item.episodes);
        }
      }

      const seasons: SeasonGroup[] = seasonNumbers.map((sNum) => {
        const eps = seasonsMap.get(sNum) || [];
        return {
          season: sNum,
          totalEpisodes: eps.length,
          episodes: eps,
        };
      });

      const totalEpisodes = seasons.reduce((sum, s) => sum + s.totalEpisodes, 0);

      res.json({
        id: canonicalId,
        type: 'series',
        title,
        totalSeasons: seasons.length,
        totalEpisodes,
        seasons,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch episodes';
      res.status(502).json({ error: message });
    }
  });

  // 6. Details (Movie or Series)
  app.get('/api/mm/details', async (req, res) => {
    const parsed = parseIdParam(req.query.id);
    if (parsed.error || !parsed.id) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const requestedId = parsed.id;

    try {
      let targetUrl = `${SOURCE_BASE_URL}/movie/${encodeURIComponent(requestedId)}`;
      let { status, html } = await fetchHtml(targetUrl);

      if (status === 404) {
        targetUrl = `${SOURCE_BASE_URL}/series/${encodeURIComponent(requestedId)}`;
        ({ status, html } = await fetchHtml(targetUrl));
      }

      if (status === 404) {
        res.status(404).json({ error: 'Title not found.' });
        return;
      }
      if (status < 200 || status >= 300) {
        res.status(status).json({
          error: `Upstream request failed with status ${status}`,
        });
        return;
      }

      const $ = cheerio.load(html);
      const watchItem = parseWatchItem(html);
      const canonical = $('link[rel="canonical"]').attr('href') || '';
      const canonicalId = extractIdFromHref(canonical) || requestedId;
      const isSeries = detectIsSeries($, html);

      const bannerImage =
        $('#watchAmbientImage').attr('src') ||
        $('meta[property="og:image"]').attr('content') ||
        watchItem?.backdrop ||
        '';
      const title =
        $('.cinejoy-detail-title').text().trim() || watchItem?.title || '';

      const genreText = $('.cinejoy-detail-genres').text().trim();
      const genre = genreText
        ? genreText
            .split('•')
            .map((g) => g.trim())
            .filter(Boolean)
        : [];

      const specMap: Record<string, string> = {};
      $('.cinejoy-spec-row').each((_, el) => {
        const label = $(el).find('.cinejoy-spec-label').text().trim().toLowerCase();
        const val = $(el).find('.cinejoy-spec-val').text().trim();
        if (label && val) {
          specMap[label] = val;
        }
      });

      const tmdbScoreRaw = $('.cinejoy-score-pill')
        .clone()
        .children()
        .remove()
        .end()
        .text()
        .replace(/★/g, '')
        .trim();
      const imdbScoreRaw = $('.cinejoy-badge-imdb span').first().text().trim();
      const rating = tmdbScoreRaw || imdbScoreRaw || null;

      const description =
        $('#cinejoyOverview')
          .text()
          .replace(/&nbsp;/gi, ' ')
          .replace(/\u00a0/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || null;

      const tmdbId = extractTmdbId($, html);

      const cast: CastMember[] = [];
      $('.cinejoy-cast-card').each((_, el) => {
        const card = $(el);
        const href = card.attr('href') || '';
        const id = extractIdFromHref(href);
        const name = card.find('.cinejoy-cast-name').text().trim();
        const role = card.find('.cinejoy-cast-role').text().trim();
        const image = card.find('img').attr('src') || '';
        if (name) {
          cast.push({ id, name, role, image });
        }
      });

      const trailer = $('.trailer-preview-card').attr('href') || null;

      const recommended: RecommendedItem[] = [];
      $('.cinejoy-rec-card').each((_, el) => {
        const card = $(el);
        const href = card.attr('href') || '';
        const id = extractIdFromHref(href);
        const recTitle =
          card.attr('title')?.trim() ||
          card.attr('aria-label')?.trim() ||
          card.find('img').attr('alt')?.trim() ||
          '';
        const image = card.find('img').attr('src') || '';
        const type = extractType(href);
        if (id && recTitle) {
          recommended.push({ id, title: recTitle, image, type });
        }
      });

      if (isSeries) {
        const releaseDate = specMap['first aired'] || specMap['release date'] || null;
        const availSeasonsRaw = specMap['available seasons'];
        const availEpisodesRaw = specMap['available episodes'];
        const seasonOptionCount = $('.cinejoy-season-select option').length;
        const availableSeasons = availSeasonsRaw
          ? Number.parseInt(availSeasonsRaw, 10)
          : seasonOptionCount > 0
            ? seasonOptionCount
            : 1;
        const availableEpisodes = availEpisodesRaw
          ? Number.parseInt(availEpisodesRaw, 10)
          : $('.cinejoy-ep-card').length;

        res.json({
          id: canonicalId,
          type: 'series',
          bannerImage,
          title,
          genre,
          releaseDate,
          rating,
          tmdbId,
          availableSeasons,
          availableEpisodes,
          description,
          cast,
          trailer,
          recommended,
        });
        return;
      }

      const runtime = specMap['runtime'] || null;
      const releaseDate = specMap['release date'] || null;
      const quality =
        specMap['quality'] || $('.cinejoy-badge-hd').first().text().trim() || null;
      const country = specMap['country'] || null;

      res.json({
        id: canonicalId,
        type: 'movie',
        bannerImage,
        title,
        genre,
        runtime,
        releaseDate,
        rating,
        quality,
        country,
        description,
        tmdbId,
        cast,
        trailer,
        recommended,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch details';
      res.status(502).json({ error: message });
    }
  });

  // 7. Stream (Movie or Series Episode)
  app.get('/api/mm/stream', async (req, res) => {
    const rawId = req.query.id;
    const rawStr = (Array.isArray(rawId) ? String(rawId[0]) : String(rawId ?? ''))
      .trim()
      .replace(/^\/+|\/+$/g, '');

    if (!rawStr) {
      res.status(400).json({ error: "Missing 'id' query parameter." });
      return;
    }

    const epMatch = rawStr.match(
      /^(?:series\/)?([a-zA-Z0-9_-]{1,200})\/season\/(\d+)\/episode\/(\d+)$/
    );
    const singleMatch = rawStr.match(/^(?:movie\/)?([a-zA-Z0-9_-]{1,200})$/);

    if (!epMatch && !singleMatch) {
      res.status(400).json({ error: "Invalid 'id' query parameter." });
      return;
    }

    const serverParsed = parseServerParam(req.query.server);
    if (serverParsed.error) {
      res.status(400).json({ error: serverParsed.error });
      return;
    }
    const serverFilter = serverParsed.filter;

    const rawLangParam = Array.isArray(req.query.language)
      ? String(req.query.language[0])
      : String(req.query.language ?? '');
    const languageFilter = rawLangParam.trim();
    if (languageFilter.length > 50 || (languageFilter && !/^[a-zA-Z0-9 _-]+$/.test(languageFilter))) {
      res.status(400).json({ error: "Invalid 'language' query parameter." });
      return;
    }

    const cacheKey = `${epMatch ? `ep:${epMatch[1]}:${epMatch[2]}:${epMatch[3]}` : `single:${singleMatch![1]}`}|srv:${serverFilter || 'all'}`;
    const cached = streamCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(applyLanguageFilterToPayload(cached.payload, languageFilter));
      return;
    }

    let seasonNum = 1;
    let episodeNum = 1;
    let targetUrl: string;
    let requestedId: string;

    if (epMatch) {
      requestedId = epMatch[1];
      seasonNum = Number.parseInt(epMatch[2], 10);
      episodeNum = Number.parseInt(epMatch[3], 10);
      targetUrl = `${SOURCE_BASE_URL}/series/${encodeURIComponent(requestedId)}/season/${seasonNum}/episode/${episodeNum}`;
    } else {
      requestedId = singleMatch![1];
      targetUrl = `${SOURCE_BASE_URL}/movie/${encodeURIComponent(requestedId)}`;
    }

    try {
      const fetchCachedHtml = async (url: string) => {
        const hit = pageHtmlCache.get(url);
        if (hit && hit.expiresAt > Date.now()) {
          return { status: hit.status, html: hit.html };
        }
        const fetched = await fetchHtml(url);
        if (fetched.status >= 200 && fetched.status < 300) {
          if (pageHtmlCache.size >= 100) {
            const firstKey = pageHtmlCache.keys().next().value;
            if (firstKey) pageHtmlCache.delete(firstKey);
          }
          pageHtmlCache.set(url, {
            expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
            status: fetched.status,
            html: fetched.html,
          });
        }
        return fetched;
      };

      let { status, html } = await fetchCachedHtml(targetUrl);
      if (status === 404 && !epMatch) {
        targetUrl = `${SOURCE_BASE_URL}/series/${encodeURIComponent(requestedId)}/season/1/episode/1`;
        ({ status, html } = await fetchCachedHtml(targetUrl));
      }

      if (status === 404) {
        res.status(404).json({ error: 'Title or episode not found.' });
        return;
      }
      if (status < 200 || status >= 300) {
        res.status(status).json({
          error: `Upstream request failed with status ${status}`,
        });
        return;
      }

      const $ = cheerio.load(html);
      const watchItem = parseWatchItem(html);
      const watchConfig = parseWatchConfig(html) as {
        season?: number;
        episode?: number;
        initialServers?: Array<{
          id?: string;
          name?: string;
          type?: string;
          url?: string;
          quality?: string;
        }>;
      } | null;

      const isSeries = detectIsSeries($, html);
      const canonical = $('link[rel="canonical"]').attr('href') || '';
      const baseCanonical = canonical.replace(/\/season\/\d+\/episode\/\d+\/?$/i, '');
      const canonicalId = extractIdFromHref(watchItem?.url || baseCanonical) || requestedId;
      const title =
        $('.cinejoy-detail-title').text().trim() || watchItem?.title || requestedId;

      if (watchConfig?.season) seasonNum = watchConfig.season;
      if (watchConfig?.episode) episodeNum = watchConfig.episode;

      const rawServers: RawServerItem[] = [];
      const seenUrls = new Set<string>();

      for (const s of watchConfig?.initialServers || []) {
        if (s.url && !seenUrls.has(s.url)) {
          seenUrls.add(s.url);
          rawServers.push({
            id: s.id,
            name: s.name || 'Server',
            type: s.type || 'iframe',
            url: s.url,
            quality: s.quality || null,
          });
        }
      }

      $('.server-chip').each((_, el) => {
        const chip = $(el);
        const url = chip.attr('data-url') || '';
        if (url && !seenUrls.has(url)) {
          seenUrls.add(url);
          rawServers.push({
            id: chip.attr('data-id'),
            name: chip.find('.server-name').text().trim() || 'Server',
            type: 'iframe',
            url,
            quality: chip.find('.server-badge').text().trim() || null,
          });
        }
      });

      const filteredServers = rawServers.filter((srv) => matchesServerFilter(srv, serverFilter));
      const serverGroups = await Promise.all(
        filteredServers.map((srv) => resolveServerStream(srv, serverFilter))
      );
      const servers = serverGroups.flat();

      const basePayload: StreamBasePayload = {
        id: isSeries ? `${canonicalId}/season/${seasonNum}/episode/${episodeNum}` : canonicalId,
        type: isSeries ? 'series' : 'movie',
        title,
        ...(isSeries ? { season: seasonNum, episode: episodeNum } : {}),
        servers,
      };

      if (streamCache.size >= 100) {
        const firstKey = streamCache.keys().next().value;
        if (firstKey) streamCache.delete(firstKey);
      }
      streamCache.set(cacheKey, {
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
        payload: basePayload,
      });

      res.json(applyLanguageFilterToPayload(basePayload, languageFilter));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to extract stream URLs';
      res.status(502).json({ error: message });
    }
  });

  // 8. HLS & Segment Proxy with custom Referer/Origin headers for browser playback
  app.get('/api/mm/proxy', async (req, res) => {
    const rawUrl = Array.isArray(req.query.url) ? String(req.query.url[0]) : String(req.query.url ?? '');
    const rawRef = Array.isArray(req.query.ref) ? String(req.query.ref[0]) : String(req.query.ref ?? '');
    const rawLang = Array.isArray(req.query.lang) ? String(req.query.lang[0]) : String(req.query.lang ?? '');

    if (!rawUrl || !isSafeExternalUrl(rawUrl)) {
      res.status(400).json({ error: 'Invalid or disallowed url parameter.' });
      return;
    }
    if (rawRef && !isSafeExternalUrl(rawRef)) {
      res.status(400).json({ error: 'Invalid or disallowed ref parameter.' });
      return;
    }

    try {
      const headers: Record<string, string> = {
        'User-Agent': FETCH_HEADERS['User-Agent'],
        Accept: '*/*',
      };
      if (rawRef) {
        headers.Referer = rawRef;
        headers.Origin = new URL(rawRef).origin;
      }
      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        headers.Range = rangeHeader;
      }

      const upstream = await fetch(rawUrl, {
        headers,
        signal: AbortSignal.timeout(15000),
      });

      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status).send(`Upstream error: ${upstream.status}`);
        return;
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const rawHintHls = req.query.hls === '1';
      const isTextLike =
        rawHintHls ||
        contentType.includes('mpegurl') ||
        contentType.includes('text') ||
        contentType.includes('javascript') ||
        contentType.includes('html') ||
        rawUrl.includes('.m3u8') ||
        rawUrl.includes('master.txt');

      const rewriteM3u8Text = (text: string): string => {
        const baseUrl = upstream.url || rawUrl;
        const refForChildren = rawRef || `${new URL(baseUrl).origin}/`;
        const targetLang = rawLang.trim().toLowerCase();

        const toProxyUrl = (relOrAbs: string, markAsHls = false) => {
          const abs = new URL(relOrAbs, baseUrl).toString();
          if (!isSafeExternalUrl(abs)) return abs;
          return `/api/mm/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(refForChildren)}${markAsHls ? '&hls=1' : ''}`;
        };

        const lines = text.split(/\r?\n/);
        let nextLineIsPlaylist = false;
        const rewritten = lines.map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;

          if (trimmed.startsWith('#')) {
            const isPlaylistTag =
              trimmed.startsWith('#EXT-X-STREAM-INF:') ||
              trimmed.startsWith('#EXT-X-I-FRAME-STREAM-INF:');
            const isMediaTag = trimmed.startsWith('#EXT-X-MEDIA:');
            nextLineIsPlaylist = isPlaylistTag;

            let outLine = line.replace(/URI="([^"]+)"/g, (_m, uriVal: string) => {
              try {
                return `URI="${toProxyUrl(uriVal, isMediaTag || isPlaylistTag)}"`;
              } catch {
                return `URI="${uriVal}"`;
              }
            });

            if (targetLang && isMediaTag && trimmed.includes('TYPE=AUDIO')) {
              const attrs = parseHlsAttrs(trimmed.slice('#EXT-X-MEDIA:'.length));
              const langTerms = expandLanguageTerms(targetLang);
              const matched = matchesLanguageText(attrs.LANGUAGE, attrs.NAME, langTerms);

              outLine = outLine
                .replace(/DEFAULT=(?:YES|NO)/g, `DEFAULT=${matched ? 'YES' : 'NO'}`)
                .replace(/AUTOSELECT=(?:YES|NO)/g, `AUTOSELECT=${matched ? 'YES' : 'NO'}`);
            }

            return outLine;
          }

          const markHls = nextLineIsPlaylist;
          nextLineIsPlaylist = false;
          try {
            return toProxyUrl(trimmed, markHls);
          } catch {
            return line;
          }
        });

        return rewritten.join('\n');
      };

      if (isTextLike) {
        const buffer = Buffer.from(await upstream.arrayBuffer());
        const text = buffer.toString('utf8');

        if (text.trimStart().startsWith('#EXTM3U')) {
          res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).send(rewriteM3u8Text(text));
          return;
        }

        // Disguised binary segment served with text/html or application/javascript content-type
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', String(buffer.length));
        res.status(upstream.status).send(buffer);
        return;
      }

      res.setHeader('Access-Control-Allow-Origin', '*');
      if (contentType) res.setHeader('Content-Type', contentType);
      const cl = upstream.headers.get('content-length');
      if (cl) res.setHeader('Content-Length', cl);
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      const ar = upstream.headers.get('accept-ranges');
      if (ar) res.setHeader('Accept-Ranges', ar);

      res.status(upstream.status);
      if (upstream.body) {
        const nodeStream = Readable.fromWeb(
          upstream.body as unknown as import('node:stream/web').ReadableStream
        );
        nodeStream.on('error', () => {
          if (!res.headersSent) {
            res.status(502).end();
          } else {
            res.end();
          }
        });
        res.on('close', () => {
          nodeStream.destroy();
        });
        nodeStream.pipe(res);
      } else {
        res.end();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Proxy request failed';
      if (!res.headersSent) {
        res.status(502).json({ error: message });
      } else {
        res.end();
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
