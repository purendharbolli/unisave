import { z } from 'zod';
import type { PlatformId } from '../types';

export const PLATFORM_IDS: readonly PlatformId[] = [
  'youtube',
  'instagram',
  'facebook',
  'tiktok',
  'twitter',
  'reddit',
  'vimeo',
  'pinterest',
  'soundcloud',
  'direct',
  'unknown',
] as const;

export const PlatformIdSchema = z.enum([
  'youtube',
  'instagram',
  'facebook',
  'tiktok',
  'twitter',
  'reddit',
  'vimeo',
  'pinterest',
  'soundcloud',
  'direct',
  'unknown',
]);

export const MediaExtensionSchema = z.enum([
  'mp4',
  'mp3',
  'webm',
  'm4a',
  'mov',
  'mkv',
  'ogg',
  'wav',
]);
export type SupportedMediaExtension = z.infer<typeof MediaExtensionSchema>;

export const MediaTypeSchema = z.enum(['video', 'audio']);
export type MediaKind = z.infer<typeof MediaTypeSchema>;

export const IntegrationStatusSchema = z.enum([
  'SUPPORTED',
  'RESTRICTED',
  'UNSUPPORTED',
  'TEMPORARILY_UNAVAILABLE',
]);
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

export const IntegrationModeSchema = z.enum([
  'direct_url',
  'official_api',
  'owner_oauth',
  'restricted',
]);
export type IntegrationMode = z.infer<typeof IntegrationModeSchema>;

export const JobStatusSchema = z.enum([
  'queued',
  'fetching',
  'processing',
  'uploading',
  'ready',
  'failed',
  'expired',
]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const ApiErrorCodeSchema = z.enum([
  'INVALID_URL',
  'UNSUPPORTED_PROTOCOL',
  'BLOCKED_TARGET',
  'PLATFORM_RESTRICTED',
  'MEDIA_TOO_LARGE',
  'DURATION_EXCEEDED',
  'UNSUPPORTED_MEDIA_TYPE',
  'RATE_LIMITED',
  'SERVICE_UNAVAILABLE',
  'UPSTREAM_ERROR',
  'UPSTREAM_TIMEOUT',
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'INTERNAL_ERROR',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ALLOWED_DIRECT_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
] as const;

export const InspectRequestSchema = z.object({
  url: z
    .string({ error: 'A media URL is required.' })
    .trim()
    .min(1, 'URL cannot be empty.')
    .max(2048, 'URL exceeds maximum allowed length of 2048 characters.'),
});
export type InspectRequest = z.infer<typeof InspectRequestSchema>;

export const ServerMediaFormatOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  quality: z.string().min(1).max(80),
  extension: MediaExtensionSchema,
  type: MediaTypeSchema,
  mimeType: z.string().min(1).max(100),
  sizeBytes: z.number().int().nonnegative().optional(),
  bitrateOrResolution: z.string().min(1).max(80),
  requiresProcessing: z.boolean(),
});
export type ServerMediaFormatOption = z.infer<typeof ServerMediaFormatOptionSchema>;

export const InspectedMediaSchema = z.object({
  title: z.string().min(1).max(300),
  filename: z.string().min(1).max(255).optional(),
  author: z.string().min(1).max(160).optional(),
  durationSeconds: z.number().nonnegative().optional(),
  contentType: z.string().min(1).max(100),
  contentLengthBytes: z.number().int().nonnegative().optional(),
  isDirectStream: z.boolean(),
  acceptsRanges: z.boolean(),
  lastModified: z.string().min(1).max(100).optional(),
  finalUrl: z.string().url().optional(),
  formats: z.array(ServerMediaFormatOptionSchema),
});
export type InspectedMedia = z.infer<typeof InspectedMediaSchema>;

export const InspectResponseSchema = z.object({
  requestId: z.string().min(1),
  canonicalUrl: z.string().url(),
  platformId: PlatformIdSchema,
  platformName: z.string().min(1),
  integrationStatus: IntegrationStatusSchema,
  integrationMode: IntegrationModeSchema,
  media: InspectedMediaSchema.optional(),
  notice: z.string().optional(),
});
export type InspectResponse = z.infer<typeof InspectResponseSchema>;

export const CreateJobRequestSchema = z.object({
  url: z
    .string({ error: 'A media URL is required.' })
    .trim()
    .min(1, 'URL cannot be empty.')
    .max(2048, 'URL exceeds maximum allowed length of 2048 characters.'),
  formatId: z
    .string({ error: 'A format selection is required.' })
    .trim()
    .min(1, 'Format ID cannot be empty.')
    .max(64, 'Format ID exceeds maximum length.')
    .regex(/^[a-z0-9][a-z0-9-_]*$/i, 'Invalid format identifier.'),
});
export type CreateJobRequest = z.infer<typeof CreateJobRequestSchema>;

export const CreateJobResponseSchema = z.object({
  jobId: z.string().min(1),
  status: z.literal('queued'),
  pollUrl: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export type CreateJobResponse = z.infer<typeof CreateJobResponseSchema>;

export const DownloadTicketRequestSchema = CreateJobRequestSchema;
export type DownloadTicketRequest = CreateJobRequest;

export const DownloadTicketResponseSchema = z.object({
  requestId: z.string().min(1),
  token: z.string().min(16).max(256),
  downloadUrl: z.string().min(1),
  expiresAt: z.string().datetime(),
  expiresInSeconds: z.number().int().positive(),
});
export type DownloadTicketResponse = z.infer<typeof DownloadTicketResponseSchema>;

export const JobErrorSchema = z.object({
  code: ApiErrorCodeSchema,
  message: z.string().min(1),
});

export const JobStatusResponseSchema = z.object({
  jobId: z.string().min(1),
  status: JobStatusSchema,
  stageLabel: z.string().min(1),
  downloadToken: z.string().min(1).optional(),
  fileSizeBytes: z.number().int().nonnegative().optional(),
  fileName: z.string().min(1).max(255).optional(),
  expiresAt: z.string().datetime().optional(),
  error: JobErrorSchema.optional(),
});
export type JobStatusResponse = z.infer<typeof JobStatusResponseSchema>;

export const ApiErrorResponseSchema = z.object({
  requestId: z.string().min(1),
  error: z.object({
    code: ApiErrorCodeSchema,
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
