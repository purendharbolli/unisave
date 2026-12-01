import { PlatformId, PlatformInfo, SimulatedMediaPreview, UrlValidationResult, MediaFormatOption } from './types';

export const SUPPORTED_PLATFORMS: PlatformInfo[] = [
  {
    id: 'youtube',
    name: 'YouTube',
    badge: 'Video & Audio',
    domains: ['youtube.com', 'youtu.be', 'music.youtube.com'],
    supportedFormats: ['video', 'audio'],
    statusText: 'Core integration in Phase 2',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    badge: 'Reels & Posts',
    domains: ['instagram.com', 'instagr.am'],
    supportedFormats: ['video', 'audio'],
    statusText: 'Core integration in Phase 2',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    badge: 'Videos & Watch',
    domains: ['facebook.com', 'fb.watch', 'fb.com'],
    supportedFormats: ['video', 'audio'],
    statusText: 'Public media stream support',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    badge: 'Videos & Sounds',
    domains: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
    supportedFormats: ['video', 'audio'],
    statusText: 'Watermark-free video pipeline',
  },
  {
    id: 'twitter',
    name: 'X (Twitter)',
    badge: 'Video & GIF',
    domains: ['x.com', 'twitter.com', 't.co'],
    supportedFormats: ['video', 'audio'],
    statusText: 'Adaptive bitrate extraction',
  },
  {
    id: 'reddit',
    name: 'Reddit',
    badge: 'v.redd.it Clips',
    domains: ['reddit.com', 'redd.it', 'v.redd.it'],
    supportedFormats: ['video', 'audio'],
    statusText: 'DASH audio-video muxing',
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    badge: 'HD & 4K Streams',
    domains: ['vimeo.com', 'player.vimeo.com'],
    supportedFormats: ['video', 'audio'],
    statusText: 'High resolution progressive video',
  },
  {
    id: 'pinterest',
    name: 'Pinterest',
    badge: 'Video Pins',
    domains: ['pinterest.com', 'pin.it'],
    supportedFormats: ['video'],
    statusText: 'Pin video stream parser',
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    badge: 'Tracks & Sets',
    domains: ['soundcloud.com', 'snd.sc'],
    supportedFormats: ['audio'],
    statusText: 'HQ HLS audio converter',
  },
  {
    id: 'direct',
    name: 'Direct URLs',
    badge: 'MP4, MP3, WebM',
    domains: ['*direct*'],
    supportedFormats: ['video', 'audio'],
    statusText: 'Direct HTTP streaming fetch',
  },
];

const DIRECT_EXTENSIONS = ['.mp4', '.mp3', '.webm', '.m4a', '.mov', '.wav', '.ogg', '.mkv'];

type SupportedMediaExtension = MediaFormatOption['extension'];
const SUPPORTED_EXTENSIONS_LIST: readonly SupportedMediaExtension[] = ['mp4', 'mp3', 'webm', 'm4a'];

function isSupportedMediaExtension(ext: string): ext is SupportedMediaExtension {
  return (SUPPORTED_EXTENSIONS_LIST as readonly string[]).includes(ext);
}

export function detectPlatform(inputUrl: string): UrlValidationResult {
  const trimmed = inputUrl.trim();
  if (!trimmed) {
    return { status: 'idle' };
  }

  let parsed: URL;
  try {
    // Check if user forgot scheme
    const urlWithScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(urlWithScheme);

    // Validate that there is a dot in hostname
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return {
        status: 'error',
        message: 'Please provide a valid web address with a proper domain name (e.g. https://youtube.com/watch?v=...).',
      };
    }
  } catch {
    return {
      status: 'error',
      message: 'Invalid URL format. Please ensure the link starts with http:// or https:// and contains no illegal characters.',
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.)/, '');
  const pathname = parsed.pathname.toLowerCase();

  // Check direct file URLs
  const isDirectFile = DIRECT_EXTENSIONS.some((ext) => pathname.endsWith(ext));
  if (isDirectFile) {
    const directPlatform = SUPPORTED_PLATFORMS.find((p) => p.id === 'direct')!;
    const rawExt = pathname.split('.').pop() || 'mp4';
    const isAudio = ['mp3', 'wav', 'ogg', 'm4a'].includes(rawExt);

    const targetExt: SupportedMediaExtension = isSupportedMediaExtension(rawExt)
      ? rawExt
      : isAudio
      ? 'mp3'
      : 'mp4';

    return {
      status: 'valid',
      platform: directPlatform,
      preview: {
        originalUrl: parsed.href,
        platformId: 'direct',
        platformName: 'Direct Media URL',
        title: decodeURIComponent(pathname.split('/').pop() || 'Direct Media File'),
        author: parsed.hostname,
        duration: 'Direct Stream',
        estimatedResolution: isAudio ? 'Audio Stream' : 'Original Resolution',
        thumbnailPlaceholderColor: '#1C1F29',
        detectedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        formats: isAudio
          ? [
              {
                id: 'direct-audio',
                label: `Original Audio (${rawExt.toUpperCase()})`,
                quality: 'Source Bitrate',
                extension: targetExt,
                type: 'audio',
                estimatedSize: 'Variable Size',
                bitrateOrResolution: 'Original Stream',
              },
            ]
          : [
              {
                id: 'direct-video',
                label: `Original Video (${rawExt.toUpperCase()})`,
                quality: 'Source Quality',
                extension: targetExt,
                type: 'video',
                estimatedSize: 'Variable Size',
                bitrateOrResolution: 'Source File',
              },
              {
                id: 'direct-audio-extracted',
                label: 'Extracted Audio (MP3)',
                quality: '320 kbps',
                extension: 'mp3',
                type: 'audio',
                estimatedSize: '~8.2 MB',
                bitrateOrResolution: '320 kbps HQ',
              },
            ],
      },
    };
  }

  // Check matched supported platforms
  for (const plat of SUPPORTED_PLATFORMS) {
    if (plat.id === 'direct') continue;
    const isMatch = plat.domains.some((d) => hostname === d || hostname.endsWith(`.${d}`));
    if (isMatch) {
      return {
        status: 'valid',
        platform: plat,
        preview: generateDemoPreview(plat, parsed.href),
      };
    }
  }

  // Domain not supported
  return {
    status: 'unsupported',
    inputUrl: parsed.href,
    domain: hostname,
    message: `UniSave does not currently support media from "${hostname}". Supported platforms include YouTube, Instagram, Facebook, TikTok, X, Reddit, Vimeo, Pinterest, SoundCloud, and direct media files.`,
  };
}

function generateDemoPreview(platform: PlatformInfo, url: string): SimulatedMediaPreview {
  const titlesByPlatform: Record<PlatformId, { title: string; author: string; duration: string; color: string }> = {
    youtube: {
      title: 'Cinematic Visual Showcase — 4K Ultra High Definition Demo',
      author: 'Creator Studios Official',
      duration: '04:18',
      color: '#281315',
    },
    instagram: {
      title: 'Architectural Design Highlights & Creative Reel Showcase',
      author: '@design.curations',
      duration: '00:45',
      color: '#251522',
    },
    facebook: {
      title: 'Documentary Clip: Exploring Modern High-Speed Transit Systems',
      author: 'Global Tech Highlights',
      duration: '03:12',
      color: '#121D2C',
    },
    tiktok: {
      title: 'Cinematography Transition Tutorial and Color Grading Workflow',
      author: '@visualcraftsman',
      duration: '01:00',
      color: '#152123',
    },
    twitter: {
      title: 'Product Launch Keynote Teaser & Features Overview',
      author: '@NextTechHQ',
      duration: '01:42',
      color: '#161922',
    },
    reddit: {
      title: 'High-speed drone footage through misty mountain canyons (r/drones)',
      author: 'u/aeroshot_pilot',
      duration: '00:58',
      color: '#251914',
    },
    vimeo: {
      title: 'The Silent Horizon — Award-Winning Independent Short Film',
      author: 'Nordic Visual Arts',
      duration: '08:35',
      color: '#131F2A',
    },
    pinterest: {
      title: 'Minimalist Interior Design Aesthetics & Home Styling Inspiration',
      author: 'Studio Nordic Space',
      duration: '00:30',
      color: '#251417',
    },
    soundcloud: {
      title: 'Atmospheric Ambient Chillwave Session — Vol. 04 [Original Mix]',
      author: 'Astral Echoes Music',
      duration: '06:40',
      color: '#281E12',
    },
    direct: {
      title: 'Direct Media File Sample',
      author: 'Direct Server Host',
      duration: '02:00',
      color: '#1C1F29',
    },
    unknown: {
      title: 'Unknown Media Item',
      author: 'Unknown Author',
      duration: '00:00',
      color: '#14161D',
    },
  };

  const meta = titlesByPlatform[platform.id] || titlesByPlatform.unknown;

  const defaultVideoFormats: MediaFormatOption[] = [
    {
      id: 'video-1080p',
      label: 'Full HD 1080p',
      quality: '1080p (1920x1080)',
      extension: 'mp4',
      type: 'video',
      estimatedSize: '48.5 MB',
      bitrateOrResolution: '1080p @ 60fps',
    },
    {
      id: 'video-720p',
      label: 'Standard HD 720p',
      quality: '720p (1280x720)',
      extension: 'mp4',
      type: 'video',
      estimatedSize: '24.2 MB',
      bitrateOrResolution: '720p @ 30fps',
    },
    {
      id: 'video-480p',
      label: 'Compact 480p',
      quality: '480p (854x480)',
      extension: 'mp4',
      type: 'video',
      estimatedSize: '11.8 MB',
      bitrateOrResolution: '480p SD',
    },
    {
      id: 'audio-320',
      label: 'High Quality Audio (MP3)',
      quality: '320 kbps (HQ)',
      extension: 'mp3',
      type: 'audio',
      estimatedSize: '9.8 MB',
      bitrateOrResolution: '320 kbps Stereo',
    },
    {
      id: 'audio-128',
      label: 'Standard Audio (MP3)',
      quality: '128 kbps',
      extension: 'mp3',
      type: 'audio',
      estimatedSize: '4.1 MB',
      bitrateOrResolution: '128 kbps Stereo',
    },
  ];

  const soundcloudFormats: MediaFormatOption[] = [
    {
      id: 'audio-320',
      label: 'Lossless / Studio HQ (MP3)',
      quality: '320 kbps Stereo',
      extension: 'mp3',
      type: 'audio',
      estimatedSize: '15.4 MB',
      bitrateOrResolution: '320 kbps',
    },
    {
      id: 'audio-128',
      label: 'Standard Quality (MP3)',
      quality: '128 kbps Stereo',
      extension: 'mp3',
      type: 'audio',
      estimatedSize: '6.2 MB',
      bitrateOrResolution: '128 kbps',
    },
    {
      id: 'audio-m4a',
      label: 'AAC Format (M4A)',
      quality: '256 kbps AAC',
      extension: 'm4a',
      type: 'audio',
      estimatedSize: '11.0 MB',
      bitrateOrResolution: '256 kbps',
    },
  ];

  return {
    originalUrl: url,
    platformId: platform.id,
    platformName: platform.name,
    title: meta.title,
    author: meta.author,
    duration: meta.duration,
    estimatedResolution: platform.id === 'soundcloud' ? 'Audio Stream' : '1080p FHD',
    thumbnailPlaceholderColor: meta.color,
    detectedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    formats: platform.id === 'soundcloud' ? soundcloudFormats : defaultVideoFormats,
  };
}