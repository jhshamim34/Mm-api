import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import Hls from 'hls.js';

interface EndpointParam {
  name: string;
  label: string;
  placeholder: string;
  defaultValue: string;
  type: 'number' | 'text';
}

interface EndpointConfig {
  id: string;
  method: 'GET';
  path: string;
  display: string;
  params: EndpointParam[];
}

interface HlsLanguageTrack {
  name: string;
  code: string | null;
  default: boolean;
  url: string;
}

interface ExtractedStreamEntry {
  label: string | null;
  m3u8: string;
  referer: string | null;
  languages: HlsLanguageTrack[];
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

interface StreamApiResponse {
  id: string;
  type: 'movie' | 'series';
  title: string;
  servers: ServerStreamResult[];
}

interface LanguageOption {
  key: string;
  label: string;
  code: string;
  name: string;
  streamIndex: number;
  isDefault: boolean;
}

const ENDPOINTS: EndpointConfig[] = [
  {
    id: 'mm-featured',
    method: 'GET',
    path: '/api/mm/featured',
    display: 'GET /api/mm/featured?pages={number}',
    params: [
      {
        name: 'pages',
        label: 'pages',
        placeholder: '1',
        defaultValue: '1',
        type: 'number',
      },
    ],
  },
  {
    id: 'mm-latestmovies',
    method: 'GET',
    path: '/api/mm/latestmovies',
    display: 'GET /api/mm/latestmovies?pages={number}',
    params: [
      {
        name: 'pages',
        label: 'pages',
        placeholder: '1',
        defaultValue: '1',
        type: 'number',
      },
    ],
  },
  {
    id: 'mm-latestseries',
    method: 'GET',
    path: '/api/mm/latestseries',
    display: 'GET /api/mm/latestseries?pages={number}',
    params: [
      {
        name: 'pages',
        label: 'pages',
        placeholder: '1',
        defaultValue: '1',
        type: 'number',
      },
    ],
  },
  {
    id: 'mm-search',
    method: 'GET',
    path: '/api/mm/search',
    display: 'GET /api/mm/search?q={keyword}',
    params: [
      {
        name: 'q',
        label: 'q',
        placeholder: 'jawan',
        defaultValue: '',
        type: 'text',
      },
    ],
  },
  {
    id: 'mm-episodes',
    method: 'GET',
    path: '/api/mm/episodes',
    display: 'GET /api/mm/episodes?id={movie or series id}',
    params: [
      {
        name: 'id',
        label: 'id',
        placeholder: 'solo-leveling-36800',
        defaultValue: '',
        type: 'text',
      },
    ],
  },
  {
    id: 'mm-details',
    method: 'GET',
    path: '/api/mm/details',
    display: 'GET /api/mm/details?id={movie or series id}',
    params: [
      {
        name: 'id',
        label: 'id',
        placeholder: 'deadpool-wolverine-41144',
        defaultValue: '',
        type: 'text',
      },
    ],
  },
  {
    id: 'mm-stream',
    method: 'GET',
    path: '/api/mm/stream',
    display:
      'GET /api/mm/stream?id={episode id}&server={hd-1 or hd-2 or hd-3}&language={hi or hindi or eng or english}',
    params: [
      {
        name: 'id',
        label: 'id',
        placeholder: 'deadpool-wolverine-41144 or solo-leveling-36800/season/1/episode/1',
        defaultValue: '',
        type: 'text',
      },
      {
        name: 'server',
        label: 'server',
        placeholder: 'hd-1 (streamhg), hd-2 (hubcloud), hd-3 (earnvids)',
        defaultValue: '',
        type: 'text',
      },
      {
        name: 'language',
        label: 'language',
        placeholder: 'hi, hindi, eng, english, kor, korean, jap, japanese',
        defaultValue: '',
        type: 'text',
      },
    ],
  },
];

function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function buildLanguageOptions(server: ServerStreamResult | null): LanguageOption[] {
  if (!server || server.streams.length === 0) return [];
  const options: LanguageOption[] = [];
  const seen = new Set<string>();

  server.streams.forEach((stream, streamIndex) => {
    if (stream.languages && stream.languages.length > 0) {
      stream.languages.forEach((lang) => {
        const normKey = (lang.code || lang.name || '').trim().toLowerCase();
        if (!normKey || seen.has(normKey)) return;
        seen.add(normKey);
        options.push({
          key: `${streamIndex}:${normKey}`,
          label: lang.name || lang.code || 'Audio',
          code: lang.code || '',
          name: lang.name || lang.code || 'Audio',
          streamIndex,
          isDefault: lang.default,
        });
      });
    } else {
      const label = stream.label || `Stream ${streamIndex + 1}`;
      const normKey = `stream:${label.toLowerCase()}`;
      if (!seen.has(normKey)) {
        seen.add(normKey);
        options.push({
          key: `${streamIndex}:default`,
          label,
          code: '',
          name: label,
          streamIndex,
          isDefault: streamIndex === 0,
        });
      }
    }
  });

  return options;
}

export default function App() {
  const [selectedEndpointId, setSelectedEndpointId] = useState<string>(ENDPOINTS[0].id);
  const [openMenu, setOpenMenu] = useState<'endpoint' | 'server' | 'language' | 'mode' | null>(
    null
  );
  const [paramValues, setParamValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const p of ENDPOINTS[0].params) {
      initial[p.name] = p.defaultValue;
    }
    return initial;
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [jsonOutput, setJsonOutput] = useState<string>('');

  const [streamData, setStreamData] = useState<StreamApiResponse | null>(null);
  const [selectedServerIdx, setSelectedServerIdx] = useState<number>(0);
  const [selectedLangKey, setSelectedLangKey] = useState<string>('');
  const [playerMode, setPlayerMode] = useState<'m3u8' | 'iframe'>('m3u8');
  const [playerError, setPlayerError] = useState<string>('');

  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const playerMenusRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const selectedEndpoint =
    ENDPOINTS.find((ep) => ep.id === selectedEndpointId) ?? ENDPOINTS[0];

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const inEndpoint = dropdownRef.current?.contains(target);
      const inPlayerMenus = playerMenusRef.current?.contains(target);
      if (!inEndpoint && !inPlayerMenus) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedServer: ServerStreamResult | null = useMemo(() => {
    if (!streamData || !streamData.servers || streamData.servers.length === 0) {
      return null;
    }
    return streamData.servers[selectedServerIdx] ?? streamData.servers[0];
  }, [streamData, selectedServerIdx]);

  const languageOptions = useMemo(
    () => buildLanguageOptions(selectedServer),
    [selectedServer]
  );

  const selectedLanguage = useMemo(() => {
    if (languageOptions.length === 0) return null;
    return (
      languageOptions.find((l) => l.key === selectedLangKey) ??
      languageOptions.find((l) => l.isDefault) ??
      languageOptions[0]
    );
  }, [languageOptions, selectedLangKey]);

  const chosenStream: ExtractedStreamEntry | null = useMemo(() => {
    if (!selectedServer || selectedServer.streams.length === 0) return null;
    if (selectedLanguage && selectedServer.streams[selectedLanguage.streamIndex]) {
      return selectedServer.streams[selectedLanguage.streamIndex];
    }
    return selectedServer.streams[0];
  }, [selectedServer, selectedLanguage]);

  const activeM3u8Url = chosenStream?.m3u8 || selectedServer?.m3u8 || null;
  const activeReferer =
    chosenStream?.referer ||
    selectedServer?.headers?.Referer ||
    selectedServer?.headers?.referer ||
    '';

  const proxiedM3u8Url = useMemo(() => {
    if (!activeM3u8Url || !isHttpUrl(activeM3u8Url)) return null;
    const params = new URLSearchParams();
    params.set('url', activeM3u8Url);
    if (activeReferer && isHttpUrl(activeReferer)) {
      params.set('ref', activeReferer);
    }
    const langHint = selectedLanguage?.code || selectedLanguage?.name || '';
    if (langHint) {
      params.set('lang', langHint);
    }
    params.set('hls', '1');
    return `/api/mm/proxy?${params.toString()}`;
  }, [activeM3u8Url, activeReferer, selectedLanguage]);

  const baseM3u8Key = `${activeM3u8Url || ''}|${activeReferer}`;

  useEffect(() => {
    if (selectedEndpointId !== 'mm-stream' || playerMode !== 'm3u8') {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return;
    }

    const videoEl = videoRef.current;
    if (!videoEl || !proxiedM3u8Url) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return;
    }

    setPlayerError('');

    const selectMatchingAudioTrack = (hls: Hls) => {
      if (!selectedLanguage || !hls.audioTracks || hls.audioTracks.length === 0) return;
      const targetCode = selectedLanguage.code.trim().toLowerCase();
      const targetName = selectedLanguage.name.trim().toLowerCase();
      const idx = hls.audioTracks.findIndex((t) => {
        const tLang = (t.lang || '').trim().toLowerCase();
        const tName = (t.name || '').trim().toLowerCase();
        return (
          (targetCode && tLang === targetCode) ||
          (targetName && (tName === targetName || tName.includes(targetName)))
        );
      });
      if (idx >= 0 && hls.audioTrack !== idx) {
        hls.audioTrack = idx;
      }
    };

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        selectMatchingAudioTrack(hls);
        videoEl.play().catch(() => {
          // Ignore autoplay restrictions
        });
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        selectMatchingAudioTrack(hls);
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          setPlayerError(`Playback error (${data.details || data.type}).`);
          hls.destroy();
          hlsRef.current = null;
        }
      });

      hls.loadSource(proxiedM3u8Url);
      hls.attachMedia(videoEl);

      return () => {
        hls.destroy();
        if (hlsRef.current === hls) {
          hlsRef.current = null;
        }
      };
    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = proxiedM3u8Url;
      videoEl.play().catch(() => {
        // Ignore autoplay restrictions
      });
      return () => {
        videoEl.removeAttribute('src');
        videoEl.load();
      };
    } else {
      setPlayerError('HLS playback is not supported in this browser.');
    }
    // Reload Hls instance when the underlying m3u8 URL or referer changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEndpointId, playerMode, baseM3u8Key]);

  // Switch audio track live if language changes on the same master.m3u8
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || !selectedLanguage || !hls.audioTracks || hls.audioTracks.length === 0) return;
    const targetCode = selectedLanguage.code.trim().toLowerCase();
    const targetName = selectedLanguage.name.trim().toLowerCase();
    const idx = hls.audioTracks.findIndex((t) => {
      const tLang = (t.lang || '').trim().toLowerCase();
      const tName = (t.name || '').trim().toLowerCase();
      return (
        (targetCode && tLang === targetCode) ||
        (targetName && (tName === targetName || tName.includes(targetName)))
      );
    });
    if (idx >= 0 && hls.audioTrack !== idx) {
      hls.audioTrack = idx;
    }
  }, [selectedLanguage]);

  const handleSelectEndpoint = (endpoint: EndpointConfig) => {
    setSelectedEndpointId(endpoint.id);
    setOpenMenu(null);
    const nextParams: Record<string, string> = {};
    for (const p of endpoint.params) {
      nextParams[p.name] = p.defaultValue;
    }
    setParamValues(nextParams);
    setJsonOutput('');
    setStreamData(null);
    setSelectedServerIdx(0);
    setSelectedLangKey('');
    setPlayerMode('m3u8');
    setPlayerError('');
  };

  const handleSelectServer = (index: number) => {
    setSelectedServerIdx(index);
    setOpenMenu(null);
    setPlayerError('');
    const srv = streamData?.servers[index] ?? null;
    const langs = buildLanguageOptions(srv);
    const defaultLang = langs.find((l) => l.isDefault) ?? langs[0];
    setSelectedLangKey(defaultLang ? defaultLang.key : '');
    if (srv && !srv.m3u8 && srv.iframe) {
      setPlayerMode('iframe');
    } else if (srv && srv.m3u8) {
      setPlayerMode('m3u8');
    }
  };

  const buildRequestUrl = () => {
    const search = new URLSearchParams();
    for (const p of selectedEndpoint.params) {
      const value = (paramValues[p.name] ?? '').trim();
      if (value !== '') {
        search.set(p.name, value);
      }
    }
    const query = search.toString();
    return query ? `${selectedEndpoint.path}?${query}` : selectedEndpoint.path;
  };

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setJsonOutput('');
    setPlayerError('');
    if (selectedEndpoint.id === 'mm-stream') {
      setStreamData(null);
    }

    const url = buildRequestUrl();

    try {
      const res = await fetch(url);
      const text = await res.text();
      try {
        const parsed = JSON.parse(text);
        setJsonOutput(JSON.stringify(parsed, null, 2));

        if (
          selectedEndpoint.id === 'mm-stream' &&
          parsed &&
          Array.isArray(parsed.servers)
        ) {
          const data = parsed as StreamApiResponse;
          setStreamData(data);
          const preferredIdx = data.servers.findIndex((s) => Boolean(s.m3u8));
          const initialIdx = preferredIdx >= 0 ? preferredIdx : 0;
          setSelectedServerIdx(initialIdx);
          const initialServer = data.servers[initialIdx] ?? null;
          const langs = buildLanguageOptions(initialServer);
          const defaultLang = langs.find((l) => l.isDefault) ?? langs[0];
          setSelectedLangKey(defaultLang ? defaultLang.key : '');
          setPlayerMode(initialServer?.m3u8 ? 'm3u8' : 'iframe');
        }
      } catch {
        setJsonOutput(text);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Request failed';
      setJsonOutput(JSON.stringify({ error: message }, null, 2));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-black text-white px-6 py-8">
      <div className="mx-auto w-full max-w-4xl flex flex-col gap-5">
        <h1 className="text-2xl font-semibold tracking-tight text-white">
          Movie API
        </h1>

        {/* Endpoint Dropdown Button */}
        <div className="relative" ref={dropdownRef}>
          <button
            type="button"
            onClick={() =>
              setOpenMenu((prev) => (prev === 'endpoint' ? null : 'endpoint'))
            }
            aria-expanded={openMenu === 'endpoint'}
            aria-haspopup="listbox"
            className="w-full flex items-center justify-between rounded-md border border-neutral-800 bg-neutral-950 px-4 py-2.5 text-left text-sm font-mono text-neutral-100 hover:border-neutral-700 focus:outline-none focus:border-neutral-600 transition-colors cursor-pointer"
          >
            <span>{selectedEndpoint.display}</span>
            <ChevronDown
              className={`h-4 w-4 text-neutral-400 transition-transform ${
                openMenu === 'endpoint' ? 'rotate-180' : ''
              }`}
            />
          </button>

          {openMenu === 'endpoint' && (
            <ul
              role="listbox"
              className="absolute z-20 mt-1.5 w-full rounded-md border border-neutral-800 bg-neutral-950 py-1 shadow-xl"
            >
              {ENDPOINTS.map((endpoint) => (
                <li key={endpoint.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={endpoint.id === selectedEndpoint.id}
                    onClick={() => handleSelectEndpoint(endpoint)}
                    className={`w-full px-4 py-2 text-left text-sm font-mono transition-colors cursor-pointer ${
                      endpoint.id === selectedEndpoint.id
                        ? 'bg-neutral-900 text-white'
                        : 'text-neutral-300 hover:bg-neutral-900 hover:text-white'
                    }`}
                  >
                    {endpoint.display}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Endpoint Test Controls */}
        <form onSubmit={handleTest} className="flex flex-wrap items-end gap-3">
          {selectedEndpoint.params.map((param) => (
            <div
              key={param.name}
              className="flex flex-col gap-1.5 flex-1 min-w-[180px]"
            >
              <label
                htmlFor={`param-${param.name}`}
                className="text-xs font-mono text-neutral-400"
              >
                {param.label}
              </label>
              <input
                id={`param-${param.name}`}
                type={param.type}
                min={param.type === 'number' ? 1 : undefined}
                value={paramValues[param.name] ?? ''}
                onChange={(e) =>
                  setParamValues((prev) => ({
                    ...prev,
                    [param.name]: e.target.value,
                  }))
                }
                placeholder={param.placeholder}
                className="w-full rounded-md border border-neutral-800 bg-neutral-950 px-3.5 py-2 text-sm font-mono text-white placeholder-neutral-600 focus:outline-none focus:border-neutral-600"
              />
            </div>
          ))}

          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-white px-5 py-2 text-sm font-medium text-black hover:bg-neutral-200 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {loading ? 'Loading...' : 'Test'}
          </button>
        </form>

        {/* Big JSON Output Box */}
        <div
          className={`w-full rounded-md border border-neutral-800 bg-neutral-950 p-4 overflow-auto ${
            selectedEndpoint.id === 'mm-stream'
              ? 'min-h-[340px] h-[380px]'
              : 'min-h-[500px] h-[calc(100vh-250px)]'
          }`}
        >
          <pre className="text-xs sm:text-sm font-mono text-neutral-200 whitespace-pre-wrap break-words">
            {jsonOutput || '// JSON output will appear here'}
          </pre>
        </div>

        {/* Stream Player + 3 Dropdown Buttons (Only when /api/mm/stream is selected) */}
        {selectedEndpoint.id === 'mm-stream' && (
          <div className="flex flex-col gap-3">
            {/* Three Dropdown Buttons Above the Player */}
            <div
              ref={playerMenusRef}
              className="grid grid-cols-1 sm:grid-cols-3 gap-3"
            >
              {/* 1. Server Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  disabled={!streamData || streamData.servers.length === 0}
                  onClick={() =>
                    setOpenMenu((prev) => (prev === 'server' ? null : 'server'))
                  }
                  aria-expanded={openMenu === 'server'}
                  aria-haspopup="listbox"
                  className="w-full flex items-center justify-between rounded-md border border-neutral-800 bg-neutral-950 px-3.5 py-2 text-left text-sm font-mono text-neutral-100 hover:border-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:border-neutral-600 transition-colors cursor-pointer"
                >
                  <span className="truncate">
                    {selectedServer ? selectedServer.server : 'Server'}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-neutral-400 transition-transform ${
                      openMenu === 'server' ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {openMenu === 'server' && streamData && (
                  <ul
                    role="listbox"
                    className="absolute z-20 mt-1.5 w-full rounded-md border border-neutral-800 bg-neutral-950 py-1 shadow-xl"
                  >
                    {streamData.servers.map((srv, idx) => (
                      <li key={`${srv.server}-${idx}`}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={idx === selectedServerIdx}
                          onClick={() => handleSelectServer(idx)}
                          className={`w-full px-3.5 py-2 text-left text-sm font-mono transition-colors cursor-pointer ${
                            idx === selectedServerIdx
                              ? 'bg-neutral-900 text-white'
                              : 'text-neutral-300 hover:bg-neutral-900 hover:text-white'
                          }`}
                        >
                          {srv.server}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 2. Language Dropdown (Not needed when iframe is selected) */}
              <div className="relative">
                <button
                  type="button"
                  disabled={
                    playerMode === 'iframe' ||
                    !selectedServer ||
                    languageOptions.length === 0
                  }
                  onClick={() =>
                    setOpenMenu((prev) =>
                      prev === 'language' ? null : 'language'
                    )
                  }
                  aria-expanded={openMenu === 'language'}
                  aria-haspopup="listbox"
                  className="w-full flex items-center justify-between rounded-md border border-neutral-800 bg-neutral-950 px-3.5 py-2 text-left text-sm font-mono text-neutral-100 hover:border-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:border-neutral-600 transition-colors cursor-pointer"
                >
                  <span className="truncate">
                    {playerMode === 'iframe'
                      ? 'Language (N/A)'
                      : selectedLanguage
                        ? selectedLanguage.label
                        : 'Language'}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-neutral-400 transition-transform ${
                      openMenu === 'language' ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {openMenu === 'language' &&
                  playerMode === 'm3u8' &&
                  languageOptions.length > 0 && (
                    <ul
                      role="listbox"
                      className="absolute z-20 mt-1.5 w-full max-h-60 overflow-auto rounded-md border border-neutral-800 bg-neutral-950 py-1 shadow-xl"
                    >
                      {languageOptions.map((lang) => (
                        <li key={lang.key}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={lang.key === selectedLanguage?.key}
                            onClick={() => {
                              setSelectedLangKey(lang.key);
                              setOpenMenu(null);
                              setPlayerError('');
                            }}
                            className={`w-full px-3.5 py-2 text-left text-sm font-mono transition-colors cursor-pointer ${
                              lang.key === selectedLanguage?.key
                                ? 'bg-neutral-900 text-white'
                                : 'text-neutral-300 hover:bg-neutral-900 hover:text-white'
                            }`}
                          >
                            {lang.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
              </div>

              {/* 3. Mode Dropdown (m3u8 or iframe) */}
              <div className="relative">
                <button
                  type="button"
                  disabled={!selectedServer}
                  onClick={() =>
                    setOpenMenu((prev) => (prev === 'mode' ? null : 'mode'))
                  }
                  aria-expanded={openMenu === 'mode'}
                  aria-haspopup="listbox"
                  className="w-full flex items-center justify-between rounded-md border border-neutral-800 bg-neutral-950 px-3.5 py-2 text-left text-sm font-mono text-neutral-100 hover:border-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:border-neutral-600 transition-colors cursor-pointer"
                >
                  <span>{playerMode}</span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-neutral-400 transition-transform ${
                      openMenu === 'mode' ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {openMenu === 'mode' && selectedServer && (
                  <ul
                    role="listbox"
                    className="absolute z-20 mt-1.5 w-full rounded-md border border-neutral-800 bg-neutral-950 py-1 shadow-xl"
                  >
                    {(['m3u8', 'iframe'] as const).map((mode) => (
                      <li key={mode}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={playerMode === mode}
                          onClick={() => {
                            setPlayerMode(mode);
                            setOpenMenu(null);
                            setPlayerError('');
                          }}
                          className={`w-full px-3.5 py-2 text-left text-sm font-mono transition-colors cursor-pointer ${
                            playerMode === mode
                              ? 'bg-neutral-900 text-white'
                              : 'text-neutral-300 hover:bg-neutral-900 hover:text-white'
                          }`}
                        >
                          {mode}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Video Player Box */}
            <div className="w-full aspect-video rounded-md border border-neutral-800 bg-neutral-950 overflow-hidden flex items-center justify-center">
              {!streamData ? (
                <p className="text-xs sm:text-sm font-mono text-neutral-500 px-4 text-center">
                  // Test /api/mm/stream to load the player
                </p>
              ) : playerMode === 'iframe' ? (
                isHttpUrl(selectedServer?.iframe) ? (
                  <iframe
                    key={selectedServer.iframe}
                    src={selectedServer.iframe}
                    title={selectedServer.server}
                    allowFullScreen
                    className="w-full h-full border-0 bg-black"
                  />
                ) : (
                  <p className="text-xs sm:text-sm font-mono text-neutral-400 px-4 text-center">
                    No iframe URL available for {selectedServer?.server || 'this server'}.
                  </p>
                )
              ) : proxiedM3u8Url && !playerError ? (
                <video
                  ref={videoRef}
                  controls
                  playsInline
                  className="w-full h-full bg-black"
                />
              ) : (
                <p className="text-xs sm:text-sm font-mono text-neutral-400 px-4 text-center">
                  {playerError ||
                    selectedServer?.note ||
                    `No m3u8 URL available for ${selectedServer?.server || 'this server'}.`}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
