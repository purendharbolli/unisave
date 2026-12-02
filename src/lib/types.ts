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

export type MediaFormatExtension =
  | 'mp4'
  | 'mp3'
  | 'webm'
  | 'm4a'
  | 'mov'
  | 'mkv'
  | 'ogg'
  | 'wav';

export interface PlatformInfo {
  id: PlatformId;
  name: string;
  badge: string;
  domains: string[];
  supportedFormats: ('video' | 'audio')[];
  availability: 'supported' | 'restricted';
  statusText: string;
}

export interface DirectMediaFormatOption {
  id: string;
  label: string;
  quality: string;
  extension: MediaFormatExtension;
  type: 'video' | 'audio';
  mimeType: string;
  sizeBytes?: number;
  bitrateOrResolution: string;
  requiresProcessing: boolean;
}

export interface DirectMediaPreview {
  requestId: string;
  canonicalUrl: string;
  platformId: PlatformId;
  platformName: string;
  title: string;
  filename?: string;
  author?: string;
  durationSeconds?: number;
  contentType: string;
  contentLengthBytes?: number;
  isDirectStream: boolean;
  acceptsRanges: boolean;
  lastModified?: string;
  formats: DirectMediaFormatOption[];
}

export type UrlValidationResult =
  | { status: 'idle' }
  | { status: 'loading'; message?: string }
  | { status: 'valid'; preview: DirectMediaPreview }
  | { status: 'restricted'; platformId: PlatformId; platformName: string; message: string }
  | { status: 'unsupported'; platformName: string; message: string }
  | { status: 'error'; code?: string; message: string };
