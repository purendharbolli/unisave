import type { PlatformInfo } from './types';

export const SUPPORTED_PLATFORMS: PlatformInfo[] = [
  {
    id: 'direct',
    name: 'Direct URLs',
    badge: 'MP4, MP3, WebM & more',
    domains: ['*direct*'],
    supportedFormats: ['video', 'audio'],
    availability: 'supported',
    statusText: 'Active — Permitted HTTP/HTTPS streaming',
  },
  {
    id: 'youtube',
    name: 'YouTube',
    badge: 'Video & Audio',
    domains: ['youtube.com', 'youtu.be', 'music.youtube.com'],
    supportedFormats: ['video', 'audio'],
    availability: 'restricted',
    statusText: 'Restricted — Not publicly downloadable',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    badge: 'Reels & Posts',
    domains: ['instagram.com', 'instagr.am'],
    supportedFormats: ['video', 'audio'],
    availability: 'restricted',
    statusText: 'Restricted — Not publicly downloadable',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    badge: 'Videos & Watch',
    domains: ['facebook.com', 'fb.watch', 'fb.com'],
    supportedFormats: ['video', 'audio'],
    availability: 'restricted',
    statusText: 'Restricted — Not publicly downloadable',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    badge: 'Videos & Sounds',
    domains: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
    supportedFormats: ['video', 'audio'],
    availability: 'restricted',
    statusText: 'Restricted — Not publicly downloadable',
  },
  {
    id: 'twitter',
    name: 'X (Twitter)',
    badge: 'Video & GIF',
    domains: ['x.com', 'twitter.com', 't.co'],
    supportedFormats: ['video', 'audio'],
    availability: 'restricted',
    statusText: 'Restricted — Not publicly downloadable',
  },
  {
    id: 'reddit',
    name: 'Reddit',
    badge: 'v.redd.it Clips',
    domains: ['reddit.com', 'redd.it', 'v.redd.it'],
    supportedFormats: ['video', 'audio'],
    availability: 'restricted',
    statusText: 'Restricted — Not publicly downloadable',
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    badge: 'HD & 4K Streams',
    domains: ['vimeo.com', 'player.vimeo.com'],
    supportedFormats: ['video', 'audio'],
    availability: 'restricted',
    statusText: 'Restricted — Official API required',
  },
  {
    id: 'pinterest',
    name: 'Pinterest',
    badge: 'Video Pins',
    domains: ['pinterest.com', 'pin.it'],
    supportedFormats: ['video'],
    availability: 'restricted',
    statusText: 'Restricted — Not publicly downloadable',
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    badge: 'Tracks & Sets',
    domains: ['soundcloud.com', 'snd.sc'],
    supportedFormats: ['audio'],
    availability: 'restricted',
    statusText: 'Restricted — Official API required',
  },
];

export type ClientUrlValidation =
  | { ok: true; url: string }
  | { ok: false; message: string };

const MAX_URL_LENGTH = 2048;

/**
 * Performs basic synchronous client-side URL syntax checks before sending `POST /api/inspect`.
 * Authoritative SSRF, protocol, DNS, port, and provider validation run server-side.
 */
export function validateClientUrlInput(rawInput: string): ClientUrlValidation {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: 'Please paste or type a media URL before clicking Get Media.',
    };
  }

  if (trimmed.length > MAX_URL_LENGTH) {
    return {
      ok: false,
      message: `URL exceeds the maximum allowed length of ${MAX_URL_LENGTH} characters.`,
    };
  }

  if (/[\x00-\x1f\x7f\s\\]/.test(trimmed)) {
    return {
      ok: false,
      message: 'URL contains invalid spaces, line breaks, or backslashes.',
    };
  }

  // Only add https:// when no explicit URI scheme was supplied; never mask javascript:/ftp:/file:
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      message: 'Invalid URL format. Please enter a valid http:// or https:// media link.',
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return {
      ok: false,
      message: `Unsupported URL scheme "${protocol}". Only public http:// and https:// URLs are permitted.`,
    };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return {
      ok: false,
      message: 'URLs with embedded credentials are not permitted.',
    };
  }

  const normalizedHost = parsed.hostname.replace(/\.+$/, '').toLowerCase();
  if (!normalizedHost || !normalizedHost.includes('.')) {
    return {
      ok: false,
      message: 'Please provide a valid public web address with a domain name.',
    };
  }

  return { ok: true, url: parsed.href };
}
