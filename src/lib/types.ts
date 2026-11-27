export type PlatformId =
  | 'youtube'
  | 'instagram'
  | 'facebook'
  | 'tiktok'
  | 'twitter'
  | 'reddit'
  | 'vimeo'
  | 'pinterest'
  | 'soundcloud'
  | 'direct'
  | 'unknown';

export interface PlatformInfo {
  id: PlatformId;
  name: string;
  badge: string;
  domains: string[];
  supportedFormats: ('video' | 'audio')[];
  statusText: string;
}

export interface MediaFormatOption {
  id: string;
  label: string;
  quality: string;
  extension: 'mp4' | 'mp3' | 'webm' | 'm4a';
  type: 'video' | 'audio';
  estimatedSize: string;
  bitrateOrResolution: string;
}

export interface SimulatedMediaPreview {
  originalUrl: string;
  platformId: PlatformId;
  platformName: string;
  title: string;
  author: string;
  duration: string;
  estimatedResolution: string;
  thumbnailPlaceholderColor: string;
  formats: MediaFormatOption[];
  detectedAt: string;
}

export type UrlValidationResult =
  | { status: 'idle' }
  | { status: 'loading'; message?: string }
  | { status: 'valid'; platform: PlatformInfo; preview: SimulatedMediaPreview }
  | { status: 'unsupported'; inputUrl: string; domain: string; message: string }
  | { status: 'error'; message: string };
