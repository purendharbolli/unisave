'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Calendar,
  Clock,
  Download,
  FileAudio,
  FileVideo,
  HardDrive,
  Loader2,
  Radio,
  RotateCcw,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import {
  DOWNLOAD_COOLDOWN_MS,
  formatLastModified,
  formatMediaBytes,
  formatMediaDuration,
  getMonotonicNowMs,
  initiateDownloadWithTicket,
  requestDownloadTicket,
  sanitizeDownloadFilename,
  type DownloadTriggerFn,
  type TicketClientOptions,
} from '@/lib/mediaApi';
import type { DirectMediaFormatOption, DirectMediaPreview } from '@/lib/types';

export interface MediaPreviewCardProps {
  preview: DirectMediaPreview;
  onClear: () => void;
  ticketOptions?: Omit<TicketClientOptions, 'signal'>;
  triggerFn?: DownloadTriggerFn;
  monotonicNowFn?: () => number;
  cooldownMs?: number;
}

type FormatDownloadStatus =
  | { state: 'idle' }
  | { state: 'requesting' }
  | {
      state: 'requested';
      cooldownActive: boolean;
      expiresInSeconds: number;
    }
  | { state: 'expired'; message: string }
  | { state: 'error'; message: string };

export const MediaPreviewCard: React.FC<MediaPreviewCardProps> = ({
  preview,
  onClear,
  ticketOptions,
  triggerFn,
  monotonicNowFn,
  cooldownMs = DOWNLOAD_COOLDOWN_MS,
}) => {
  const [activeTab, setActiveTab] = useState<'all' | 'video' | 'audio'>('all');
  const [formatStates, setFormatStates] = useState<
    Record<string, FormatDownloadStatus>
  >({});

  // Synchronous per-format guards against rapid clicks and stale controllers
  const inFlightFormatsRef = useRef<Set<string>>(new Set());
  const cooldownTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const cooldownUntilRef = useRef<Record<string, number>>({});
  const abortControllersRef = useRef<Record<string, AbortController>>({});
  const mountedRef = useRef(true);

  const abortAllActiveRequests = () => {
    Object.values(abortControllersRef.current).forEach((controller) =>
      controller.abort()
    );
    abortControllersRef.current = {};
    inFlightFormatsRef.current.clear();
    Object.values(cooldownTimersRef.current).forEach((timer) =>
      clearTimeout(timer)
    );
    cooldownTimersRef.current = {};
    cooldownUntilRef.current = {};
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortAllActiveRequests();
    };
  }, []);

  // Reset per-format state if a new preview is loaded
  useEffect(() => {
    abortAllActiveRequests();
    setFormatStates({});
    setActiveTab('all');
  }, [preview.requestId]);

  const directFormats = useMemo(
    () => preview.formats.filter((fmt) => !fmt.requiresProcessing),
    [preview.formats]
  );

  const videoCount = useMemo(
    () => directFormats.filter((fmt) => fmt.type === 'video').length,
    [directFormats]
  );
  const audioCount = useMemo(
    () => directFormats.filter((fmt) => fmt.type === 'audio').length,
    [directFormats]
  );

  const visibleFormats = useMemo(() => {
    if (activeTab === 'all') return directFormats;
    return directFormats.filter((fmt) => fmt.type === activeTab);
  }, [activeTab, directFormats]);

  const primaryTitle = preview.filename || preview.title;
  const secondaryTitle =
    preview.filename && preview.title && preview.filename !== preview.title
      ? preview.title
      : null;

  const formattedSize =
    preview.contentLengthBytes !== undefined
      ? formatMediaBytes(preview.contentLengthBytes)
      : 'Size not reported by server';
  const formattedLastModified = formatLastModified(preview.lastModified);
  const formattedDuration = formatMediaDuration(preview.durationSeconds);

  const setFormatStateSafe = (
    formatId: string,
    nextState: FormatDownloadStatus
  ) => {
    if (!mountedRef.current) return;
    setFormatStates((prev) => ({
      ...prev,
      [formatId]: nextState,
    }));
  };

  const handleDownloadClick = async (format: DirectMediaFormatOption) => {
    if (inFlightFormatsRef.current.has(format.id)) {
      return;
    }
    const nowUiMonotonicMs = getMonotonicNowMs();
    const cooldownUntil = cooldownUntilRef.current[format.id];
    if (cooldownUntil !== undefined && nowUiMonotonicMs < cooldownUntil) {
      return;
    }
    const existing = formatStates[format.id];
    if (existing?.state === 'requested' && existing.cooldownActive) {
      return;
    }

    inFlightFormatsRef.current.add(format.id);
    setFormatStateSafe(format.id, { state: 'requesting' });

    abortControllersRef.current[format.id]?.abort();
    const controller = new AbortController();
    abortControllersRef.current[format.id] = controller;

    const effectiveMonotonicFn =
      monotonicNowFn ?? ticketOptions?.monotonicNowFn;

    try {
      const ticketResult = await requestDownloadTicket(
        preview.canonicalUrl,
        format.id,
        {
          ...ticketOptions,
          monotonicNowFn: effectiveMonotonicFn,
          signal: controller.signal,
        }
      );

      if (!mountedRef.current || controller.signal.aborted) return;

      if (!ticketResult.ok) {
        delete cooldownUntilRef.current[format.id];
        setFormatStateSafe(format.id, {
          state: 'error',
          message: ticketResult.message,
        });
        return;
      }

      const targetFilename = sanitizeDownloadFilename(
        preview.filename || preview.title,
        format.extension
      );

      const launchResult = initiateDownloadWithTicket(ticketResult.ticket, {
        issuedMonotonicMs: ticketResult.issuedMonotonicMs,
        nowMonotonicMs: getMonotonicNowMs(effectiveMonotonicFn),
        filename: targetFilename,
        expectedExtension: format.extension,
        triggerFn,
      });

      if (!launchResult.ok) {
        delete cooldownUntilRef.current[format.id];
        if (launchResult.reason === 'EXPIRED' || launchResult.reason === 'CONSUMED') {
          setFormatStateSafe(format.id, {
            state: 'expired',
            message: launchResult.message,
          });
        } else {
          setFormatStateSafe(format.id, {
            state: 'error',
            message: launchResult.message,
          });
        }
        return;
      }

      // Engage synchronous cooldown guard BEFORE `finally` clears `inFlightFormatsRef`
      if (cooldownMs > 0) {
        cooldownUntilRef.current[format.id] = getMonotonicNowMs() + cooldownMs;
      }
      setFormatStateSafe(format.id, {
        state: 'requested',
        cooldownActive: true,
        expiresInSeconds: ticketResult.ticket.expiresInSeconds,
      });

      if (cooldownTimersRef.current[format.id]) {
        clearTimeout(cooldownTimersRef.current[format.id]);
      }

      cooldownTimersRef.current[format.id] = setTimeout(() => {
        delete cooldownUntilRef.current[format.id];
        if (!mountedRef.current) return;
        setFormatStates((prev) => {
          const current = prev[format.id];
          if (current?.state !== 'requested') return prev;
          return {
            ...prev,
            [format.id]: {
              ...current,
              cooldownActive: false,
            },
          };
        });
      }, cooldownMs);
    } catch {
      delete cooldownUntilRef.current[format.id];
      if (mountedRef.current && !controller.signal.aborted) {
        setFormatStateSafe(format.id, {
          state: 'error',
          message: 'Download request was cancelled or could not be completed.',
        });
      }
    } finally {
      inFlightFormatsRef.current.delete(format.id);
      if (abortControllersRef.current[format.id] === controller) {
        delete abortControllersRef.current[format.id];
      }
    }
  };

  return (
    <div
      className="mt-6 w-full max-w-3xl mx-auto rounded-2xl bg-[#14161D] border border-[#1C1F29] shadow-2xl overflow-hidden text-left animate-fade-in"
      role="region"
      aria-label="Inspected media details and download options"
    >
      {/* Verified Stream Header */}
      <div className="px-5 py-3.5 bg-[#0F1118] border-b border-[#1C1F29] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Verified Direct Media
          </span>
          <span className="text-[#9295A5] hidden sm:inline">
            {preview.platformName}
          </span>
        </div>

        <button
          type="button"
          onClick={onClear}
          className="p-1.5 rounded-lg text-[#9295A5] hover:text-white hover:bg-[#1C1F29] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF] transition-colors"
          aria-label="Clear media preview"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Metadata Summary */}
      <div className="p-5 sm:p-6 border-b border-[#1C1F29] space-y-4">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-xl bg-[#1C1F29] border border-white/5 flex items-center justify-center shrink-0 text-[#A78BFA]">
            {audioCount > 0 && videoCount === 0 ? (
              <FileAudio className="w-6 h-6" aria-hidden="true" />
            ) : (
              <FileVideo className="w-6 h-6" aria-hidden="true" />
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-base sm:text-lg font-bold text-[#F5F5F7] break-words">
              {primaryTitle}
            </h3>
            {secondaryTitle && (
              <p className="text-xs sm:text-sm text-[#9295A5] break-words">
                {secondaryTitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0C10] border border-[#1C1F29] text-[#F5F5F7]">
            <span className="text-[#9295A5]">Type:</span>
            <span className="font-mono text-[#A78BFA]">{preview.contentType}</span>
          </span>

          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0C10] border border-[#1C1F29] text-[#F5F5F7]">
            <HardDrive className="w-3.5 h-3.5 text-[#9295A5]" aria-hidden="true" />
            <span>{formattedSize}</span>
          </span>

          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0C10] border border-[#1C1F29] text-[#9295A5]">
            <Radio className="w-3.5 h-3.5 text-[#7775FF]" aria-hidden="true" />
            <span>
              {preview.acceptsRanges
                ? 'Byte-range requests supported'
                : 'Sequential stream'}
            </span>
          </span>

          {formattedDuration && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0C10] border border-[#1C1F29] text-[#F5F5F7]">
              <Clock className="w-3.5 h-3.5 text-[#9295A5]" aria-hidden="true" />
              <span>{formattedDuration}</span>
            </span>
          )}

          {formattedLastModified && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0C10] border border-[#1C1F29] text-[#9295A5]">
              <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Updated {formattedLastModified}</span>
            </span>
          )}

          {preview.author && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0C10] border border-[#1C1F29] text-[#9295A5]">
              <User className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{preview.author}</span>
            </span>
          )}
        </div>
      </div>

      {/* Format Filter & Options */}
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 bg-[#0B0C10] p-1 rounded-xl border border-[#1C1F29]">
            <button
              type="button"
              onClick={() => setActiveTab('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF] ${
                activeTab === 'all'
                  ? 'bg-[#7775FF] text-white'
                  : 'text-[#9295A5] hover:text-white'
              }`}
            >
              All ({directFormats.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('video')}
              disabled={videoCount === 0}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF] ${
                activeTab === 'video'
                  ? 'bg-[#7775FF] text-white'
                  : 'text-[#9295A5] hover:text-white disabled:opacity-40 disabled:cursor-not-allowed'
              }`}
            >
              Video ({videoCount})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('audio')}
              disabled={audioCount === 0}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF] ${
                activeTab === 'audio'
                  ? 'bg-[#7775FF] text-white'
                  : 'text-[#9295A5] hover:text-white disabled:opacity-40 disabled:cursor-not-allowed'
              }`}
            >
              Audio ({audioCount})
            </button>
          </div>

          <span className="text-[11px] text-[#9295A5]">
            Downloads use one-time tickets (valid for 120 seconds)
          </span>
        </div>

        <div className="space-y-3">
          {visibleFormats.length === 0 ? (
            <p className="text-xs text-[#9295A5] py-4 text-center rounded-xl bg-[#0B0C10] border border-[#1C1F29]">
              No direct {activeTab} streams are available for this URL.
            </p>
          ) : (
            visibleFormats.map((format) => {
              const status = formatStates[format.id] ?? { state: 'idle' };
              const sizeLabel =
                format.sizeBytes !== undefined
                  ? formatMediaBytes(format.sizeBytes)
                  : formattedSize;
              const isBusy =
                status.state === 'requesting' ||
                (status.state === 'requested' && status.cooldownActive);

              return (
                <div
                  key={format.id}
                  data-format-id={format.id}
                  className="rounded-xl bg-[#0B0C10] border border-[#1C1F29] p-4 transition-colors hover:border-[#7775FF]/40"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-[#14161D] border border-[#1C1F29] flex items-center justify-center shrink-0 text-[#A78BFA]">
                        {format.type === 'audio' ? (
                          <FileAudio className="w-5 h-5" aria-hidden="true" />
                        ) : (
                          <FileVideo className="w-5 h-5" aria-hidden="true" />
                        )}
                      </div>

                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[#F5F5F7]">
                            {format.label}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-[#1C1F29] text-[10px] font-mono uppercase text-[#A78BFA]">
                            {format.extension}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#9295A5]">
                          <span>{format.quality}</span>
                          <span>•</span>
                          <span>{format.bitrateOrResolution}</span>
                          <span>•</span>
                          <span>{sizeLabel}</span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDownloadClick(format)}
                      className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF] ${
                        status.state === 'requested'
                          ? 'bg-[#7775FF]/15 text-[#A78BFA] border border-[#7775FF]/35 hover:bg-[#7775FF]/25 disabled:opacity-60 disabled:cursor-not-allowed'
                          : 'bg-[#7775FF] hover:bg-[#6663FF] text-white shadow-lg shadow-[#7775FF]/20 disabled:opacity-60 disabled:cursor-not-allowed'
                      }`}
                    >
                      {status.state === 'requesting' ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          <span>Preparing browser download...</span>
                        </>
                      ) : status.state === 'requested' ? (
                        status.cooldownActive ? (
                          <>
                            <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
                            <span>Download request sent</span>
                          </>
                        ) : (
                          <>
                            <RotateCcw className="w-4 h-4" aria-hidden="true" />
                            <span>Request New Ticket</span>
                          </>
                        )
                      ) : status.state === 'expired' || status.state === 'error' ? (
                        <>
                          <RotateCcw className="w-4 h-4" aria-hidden="true" />
                          <span>Retry Download</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-4 h-4" aria-hidden="true" />
                          <span>Download {format.extension.toUpperCase()}</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Honest inline ticket lifecycle feedback */}
                  {status.state === 'requested' && (
                    <p
                      role="status"
                      className="mt-3 pt-2.5 border-t border-[#1C1F29] text-xs text-[#9295A5] flex items-center gap-2"
                    >
                      <ArrowUpRight
                        className="w-3.5 h-3.5 shrink-0 text-[#A78BFA]"
                        aria-hidden="true"
                      />
                      <span>
                        Download request sent to your browser using a one-time{' '}
                        {status.expiresInSeconds}-second ticket. Check your browser
                        downloads to confirm completion; if blocked or failed, request a
                        new ticket.
                      </span>
                    </p>
                  )}

                  {status.state === 'expired' && (
                    <p
                      role="alert"
                      className="mt-3 pt-2.5 border-t border-[#1C1F29] text-xs text-amber-300 flex items-center gap-2"
                    >
                      <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{status.message}</span>
                    </p>
                  )}

                  {status.state === 'error' && (
                    <p
                      role="alert"
                      className="mt-3 pt-2.5 border-t border-[#1C1F29] text-xs text-red-300 flex items-center gap-2"
                    >
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{status.message}</span>
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
