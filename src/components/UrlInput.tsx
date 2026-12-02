'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Clipboard,
  Info,
  Link2,
  Loader2,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  InspectSubmissionGuard,
  type DownloadTriggerFn,
  type InspectClientOptions,
  type TicketClientOptions,
} from '@/lib/mediaApi';
import { validateClientUrlInput } from '@/lib/platformDetector';
import type { UrlValidationResult } from '@/lib/types';
import { MediaPreviewCard } from './MediaPreviewCard';

export interface UrlInputProps {
  inspectOptions?: Omit<InspectClientOptions, 'signal'>;
  ticketOptions?: Omit<TicketClientOptions, 'signal'>;
  triggerFn?: DownloadTriggerFn;
}

export const UrlInput: React.FC<UrlInputProps> = ({
  inspectOptions,
  ticketOptions,
  triggerFn,
}) => {
  const [url, setUrl] = useState('');
  const [validation, setValidation] = useState<UrlValidationResult>({
    status: 'idle',
  });
  const [pasteError, setPasteError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const guardRef = useRef<InspectSubmissionGuard | null>(null);

  if (!guardRef.current) {
    guardRef.current = new InspectSubmissionGuard();
  }

  useEffect(() => {
    const guard = guardRef.current;
    return () => {
      guard?.cancel();
    };
  }, []);

  const isLoading = validation.status === 'loading';

  const handleClearInput = () => {
    guardRef.current?.cancel();
    setUrl('');
    setValidation({ status: 'idle' });
    setPasteError(null);
    inputRef.current?.focus();
  };

  const handleCancelInspect = () => {
    guardRef.current?.cancel();
    setValidation({ status: 'idle' });
    setPasteError(null);
    inputRef.current?.focus();
  };

  const handleDismissFeedback = () => {
    setValidation({ status: 'idle' });
    setPasteError(null);
    inputRef.current?.focus();
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextValue = e.target.value;
    if (guardRef.current?.isInFlight()) {
      guardRef.current.cancel();
    }
    setUrl(nextValue);
    setPasteError(null);
    if (validation.status !== 'idle') {
      setValidation({ status: 'idle' });
    }
  };

  const handlePaste = async () => {
    setPasteError(null);
    if (isLoading) {
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          guardRef.current?.cancel();
          setUrl(text.trim());
          if (validation.status !== 'idle') {
            setValidation({ status: 'idle' });
          }
          inputRef.current?.focus();
        } else {
          setPasteError('Clipboard is empty. Please copy a media URL first.');
        }
      } else {
        setPasteError(
          'Clipboard access unavailable. Please press Ctrl+V or Cmd+V inside the box.'
        );
        inputRef.current?.focus();
      }
    } catch {
      setPasteError(
        'Clipboard permission denied. Please press Ctrl+V or Cmd+V directly.'
      );
      inputRef.current?.focus();
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setPasteError(null);

    const guard = guardRef.current;
    if (!guard || guard.isInFlight()) {
      return;
    }

    const clientCheck = validateClientUrlInput(url);
    if (!clientCheck.ok) {
      setValidation({
        status: 'error',
        code: 'INVALID_URL',
        message: clientCheck.message,
      });
      return;
    }

    setValidation({
      status: 'loading',
      message: 'Inspecting media metadata and stream availability...',
    });

    const outcome = await guard.submit(clientCheck.url, inspectOptions);
    if (outcome.ignored) {
      return;
    }

    setValidation(outcome.result);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    } else if (e.key === 'Escape') {
      if (isLoading) {
        e.preventDefault();
        handleCancelInspect();
      } else if (url.length > 0) {
        e.preventDefault();
        handleClearInput();
      }
    }
  };

  const unsupportedHeading =
    validation.status === 'unsupported'
      ? validation.platformName.trim().toLowerCase() === 'unsupported source'
        ? 'Unsupported Source'
        : `${validation.platformName} — Unsupported Source`
      : '';

  return (
    <div className="w-full max-w-3xl mx-auto">
      {/* Main Input Form Container */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="relative group"
        noValidate
      >
        <div
          className={`flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 p-2 rounded-2xl bg-[#14161D] border transition-all duration-200 shadow-2xl ${
            validation.status === 'error'
              ? 'border-red-500/60 shadow-red-500/5'
              : validation.status === 'restricted' ||
                  validation.status === 'unsupported'
                ? 'border-amber-500/50 shadow-amber-500/5'
                : 'border-[#1C1F29] focus-within:border-[#7775FF] focus-within:shadow-[#7775FF]/15'
          }`}
        >
          {/* Left Icon + URL Text Input */}
          <div className="relative flex-1 flex items-center">
            <div className="pl-3 sm:pl-4 pr-2.5 text-[#9295A5]">
              <Link2 className="w-5 h-5" aria-hidden="true" />
            </div>

            <input
              ref={inputRef}
              type="url"
              value={url}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              readOnly={isLoading}
              aria-busy={isLoading}
              placeholder="Paste a direct media URL (e.g., https://example.com/video.mp4)"
              aria-label="Direct media URL input"
              className="w-full bg-transparent text-[#F5F5F7] placeholder-[#9295A5]/70 text-sm sm:text-base py-3 pr-9 focus:outline-none read-only:opacity-60"
              autoComplete="off"
              spellCheck={false}
            />

            {/* Clear Input Button */}
            {url.length > 0 && !isLoading && (
              <button
                type="button"
                onClick={handleClearInput}
                aria-label="Clear URL input"
                className="absolute right-2 p-1.5 rounded-lg text-[#9295A5] hover:text-white hover:bg-[#1C1F29] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Right Action Controls (Paste/Cancel + Inspect) */}
          <div className="flex items-center gap-2 px-1 sm:px-0">
            {isLoading ? (
              <button
                type="button"
                onClick={handleCancelInspect}
                aria-label="Cancel media inspection"
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-3 rounded-xl bg-[#1C1F29] hover:bg-red-500/15 hover:text-red-300 text-[#F5F5F7] text-xs sm:text-sm font-medium border border-white/10 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
              >
                <X className="w-4 h-4" aria-hidden="true" />
                <span>Cancel</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handlePaste()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-3 rounded-xl bg-[#1C1F29] hover:bg-[#252936] text-[#F5F5F7] text-xs sm:text-sm font-medium border border-white/5 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF]"
                title="Paste link from clipboard"
              >
                <Clipboard className="w-4 h-4 text-[#A78BFA]" aria-hidden="true" />
                <span>Paste</span>
              </button>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-5 sm:px-6 py-3 rounded-xl bg-[#7775FF] hover:bg-[#6663FF] disabled:opacity-60 text-white text-sm font-semibold shadow-lg shadow-[#7775FF]/25 transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Inspecting...</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" aria-hidden="true" />
                  <span>Get Media</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* Supported scope hint */}
      <p className="mt-3 text-center text-xs text-[#9295A5]">
        Supports direct <code className="text-[#F5F5F7]">http://</code> or{' '}
        <code className="text-[#F5F5F7]">https://</code> links to permitted audio &amp;
        video files (up to 100 MB). Social network pages are restricted.
      </p>

      {/* Paste error alert */}
      {pasteError && (
        <div
          role="status"
          className="mt-3 flex items-center justify-center gap-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-4 py-2.5"
        >
          <Info className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{pasteError}</span>
        </div>
      )}

      {/* Loading Status Feedback */}
      {validation.status === 'loading' && (
        <div
          role="status"
          aria-live="polite"
          className="mt-5 rounded-2xl bg-[#14161D] border border-[#1C1F29] px-5 py-4 flex items-center justify-between gap-3 text-sm text-[#F5F5F7]"
        >
          <div className="flex items-center gap-3">
            <Loader2
              className="w-4 h-4 animate-spin text-[#7775FF] shrink-0"
              aria-hidden="true"
            />
            <span>
              {validation.message ??
                'Inspecting media headers and stream availability...'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleCancelInspect}
            className="text-xs font-medium text-[#9295A5] hover:text-white underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF] rounded px-1"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Error State Feedback */}
      {validation.status === 'error' && (
        <div
          role="alert"
          className="mt-5 rounded-2xl bg-red-500/10 border border-red-500/30 p-4 sm:p-5 text-left flex items-start gap-3.5"
        >
          <AlertCircle
            className="w-5 h-5 text-red-400 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-1 flex-1">
            <h3 className="text-sm font-semibold text-red-200">
              Unable to inspect media URL
            </h3>
            <p className="text-xs sm:text-sm text-red-200/90 leading-relaxed">
              {validation.message}
            </p>
          </div>
          <button
            type="button"
            onClick={handleDismissFeedback}
            className="p-1 rounded-lg text-red-300/80 hover:text-white hover:bg-red-500/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Restricted Social Platform Feedback */}
      {validation.status === 'restricted' && (
        <div
          role="status"
          className="mt-5 rounded-2xl bg-amber-500/10 border border-amber-500/30 p-4 sm:p-5 text-left flex items-start gap-3.5"
        >
          <ShieldAlert
            className="w-5 h-5 text-amber-400 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-1.5 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-amber-200">
                {validation.platformName}
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-amber-500/20 text-amber-300 border border-amber-500/30">
                Restricted Platform
              </span>
            </div>
            <p className="text-xs sm:text-sm text-amber-100/90 leading-relaxed">
              {validation.message}
            </p>
          </div>
          <button
            type="button"
            onClick={handleDismissFeedback}
            className="p-1 rounded-lg text-amber-300/80 hover:text-white hover:bg-amber-500/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            aria-label="Dismiss notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Unsupported URL Feedback */}
      {validation.status === 'unsupported' && (
        <div
          role="status"
          className="mt-5 rounded-2xl bg-[#14161D] border border-amber-500/30 p-4 sm:p-5 text-left flex items-start gap-3.5"
        >
          <Info
            className="w-5 h-5 text-amber-400 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-1 flex-1">
            <h3 className="text-sm font-semibold text-[#F5F5F7]">
              {unsupportedHeading}
            </h3>
            <p className="text-xs sm:text-sm text-[#9295A5] leading-relaxed">
              {validation.message}
            </p>
          </div>
          <button
            type="button"
            onClick={handleDismissFeedback}
            className="p-1 rounded-lg text-[#9295A5] hover:text-white hover:bg-[#1C1F29] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7775FF]"
            aria-label="Dismiss notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Real Inspected Direct Media Preview */}
      {validation.status === 'valid' && (
        <MediaPreviewCard
          preview={validation.preview}
          onClear={handleClearInput}
          ticketOptions={ticketOptions}
          triggerFn={triggerFn}
        />
      )}
    </div>
  );
};
