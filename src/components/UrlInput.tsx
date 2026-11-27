'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Link2,
  ClipboardPaste,
  X,
  ArrowRight,
  Loader2,
  AlertTriangle,
  HelpCircle,
  Sparkles,
  Check,
} from 'lucide-react';
import { detectPlatform } from '@/lib/platformDetector';
import { UrlValidationResult } from '@/lib/types';
import { MediaPreviewCard } from './MediaPreviewCard';

interface UrlInputProps {
  onPlatformSelect?: (url: string) => void;
}

export const UrlInput: React.FC<UrlInputProps> = () => {
  const [url, setUrl] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [validationResult, setValidationResult] = useState<UrlValidationResult>({ status: 'idle' });
  const [copiedStatus, setCopiedStatus] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Clear paste error message after 4s
  useEffect(() => {
    if (pasteError) {
      const timer = setTimeout(() => setPasteError(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [pasteError]);

  const handleClear = () => {
    setUrl('');
    setValidationResult({ status: 'idle' });
    setPasteError(null);
    inputRef.current?.focus();
  };

  const handlePaste = async () => {
    setPasteError(null);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          setUrl(text.trim());
          setCopiedStatus(true);
          setTimeout(() => setCopiedStatus(false), 1500);
          inputRef.current?.focus();
          return;
        } else {
          setPasteError('Clipboard is currently empty.');
        }
      } else {
        setPasteError('Clipboard API is not supported in this browser environment. Please paste manually (Ctrl+V or Cmd+V).');
      }
    } catch (err: any) {
      setPasteError(
        'Clipboard access was denied by your browser. Please allow clipboard permissions or paste directly into the box.'
      );
    }
    inputRef.current?.focus();
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!url.trim()) {
      setValidationResult({
        status: 'error',
        message: 'Please paste or type a media URL before clicking Get Media.',
      });
      inputRef.current?.focus();
      return;
    }

    setIsLoading(true);
    setValidationResult({ status: 'loading' });

    // Simulate standard frontend URL parsing / network resolution time (600ms)
    setTimeout(() => {
      const res = detectPlatform(url);
      setValidationResult(res);
      setIsLoading(false);
    }, 550);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleSubmit();
    }
  };

  const handleQuickDemo = (demoUrl: string) => {
    setUrl(demoUrl);
    setIsLoading(true);
    setValidationResult({ status: 'loading' });
    setTimeout(() => {
      const res = detectPlatform(demoUrl);
      setValidationResult(res);
      setIsLoading(false);
    }, 400);
  };

  return (
    <div className="w-full max-w-3xl mx-auto space-y-6">
      {/* URL Input Container Card */}
      <div className="relative group">
        <form
          onSubmit={handleSubmit}
          className={`relative rounded-2xl bg-[#14161D] border transition-all duration-300 shadow-xl p-2 sm:p-2.5 ${
            validationResult.status === 'error'
              ? 'border-red-500/50 ring-2 ring-red-500/20'
              : validationResult.status === 'unsupported'
              ? 'border-amber-500/50 ring-2 ring-amber-500/20'
              : 'border-[#1C1F29] hover:border-[#7775FF]/40 focus-within:border-[#7775FF] focus-within:ring-4 focus-within:ring-[#7775FF]/20 focus-within:shadow-[0_0_25px_rgba(119,117,255,0.15)]'
          }`}
        >
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            {/* Input icon and text field */}
            <div className="flex items-center flex-1 min-w-0 px-3 py-2 sm:py-2.5">
              <Link2 className="w-5 h-5 text-[#9295A5] shrink-0 mr-3 group-focus-within:text-[#7775FF] transition-colors" />
              <input
                ref={inputRef}
                type="url"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (validationResult.status !== 'idle') {
                    setValidationResult({ status: 'idle' });
                  }
                }}
                onKeyDown={handleKeyDown}
                placeholder="Paste media link here (e.g. YouTube, Instagram, X, TikTok...)"
                aria-label="Media URL input"
                disabled={isLoading}
                autoComplete="off"
                spellCheck="false"
                className="w-full bg-transparent text-[#F5F5F7] placeholder-[#9295A5]/60 text-sm sm:text-base focus:outline-none disabled:opacity-50"
              />

              {/* Clear button */}
              {url && (
                <button
                  type="button"
                  onClick={handleClear}
                  className="touch-target p-1.5 rounded-md text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#1C1F29] transition-colors focus:outline-none"
                  aria-label="Clear input"
                  title="Clear input"
                >
                  <X className="w-4 h-4" />
                </button>
              )}

              {/* Paste button */}
              <button
                type="button"
                onClick={handlePaste}
                disabled={isLoading}
                className="touch-target ml-1 p-2 rounded-lg text-xs font-medium text-[#9295A5] hover:text-white bg-[#1C1F29]/70 hover:bg-[#1C1F29] border border-white/5 transition-all flex items-center gap-1.5 shrink-0 focus:outline-none focus:ring-1 focus:ring-[#7775FF]"
                aria-label="Paste from clipboard"
                title="Paste from clipboard"
              >
                {copiedStatus ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400">Pasted</span>
                  </>
                ) : (
                  <>
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span className="hidden xs:inline">Paste</span>
                  </>
                )}
              </button>
            </div>

            {/* Submit / Get Media Button */}
            <button
              type="submit"
              disabled={isLoading}
              className="touch-target h-12 sm:h-12 px-6 rounded-xl bg-[#7775FF] hover:bg-[#6763F0] active:scale-[0.98] text-white font-medium text-sm sm:text-base transition-all duration-200 flex items-center justify-center gap-2 shadow-lg shadow-[#7775FF]/20 disabled:opacity-60 disabled:cursor-not-allowed shrink-0"
              aria-label="Get Media options"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Checking link...</span>
                </>
              ) : (
                <>
                  <span>Get Media</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </form>

        {/* Subtle glow backdrop */}
        <div className="absolute -inset-0.5 rounded-2xl bg-gradient-to-r from-[#7775FF]/10 to-[#A78BFA]/10 -z-10 blur-xl opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" />
      </div>

      {/* Paste Permission / Error Feedback */}
      {pasteError && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/20 px-4 py-2.5 flex items-center gap-2 text-xs text-amber-300 animate-fade-in">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
          <span>{pasteError}</span>
        </div>
      )}

      {/* Validation / Error States */}
      {validationResult.status === 'error' && (
        <div className="rounded-xl bg-red-500/10 border border-red-500/25 p-4 flex items-start gap-3 animate-fade-in">
          <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          <div className="text-sm text-red-200/90 leading-relaxed">
            <span className="font-semibold text-red-300 block mb-0.5">Invalid Media Link</span>
            {validationResult.message}
          </div>
        </div>
      )}

      {/* Unsupported Domain State */}
      {validationResult.status === 'unsupported' && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 p-4 sm:p-5 flex items-start gap-3.5 animate-fade-in">
          <HelpCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-sm text-amber-200/90 space-y-2">
            <span className="font-semibold text-amber-300 block">
              Domain Not Supported: {validationResult.domain}
            </span>
            <p className="leading-relaxed">{validationResult.message}</p>
            <div className="pt-2 text-xs text-amber-300/80">
              Tip: You can test with any link from YouTube, Instagram, X, TikTok, or Reddit.
            </div>
          </div>
        </div>
      )}

      {/* Valid State: Render Media Preview */}
      {validationResult.status === 'valid' && (
        <MediaPreviewCard preview={validationResult.preview} onClear={handleClear} />
      )}

      {/* Quick Test Demo Links Bar */}
      <div className="pt-1 flex flex-wrap items-center justify-center gap-2 text-xs text-[#9295A5]">
        <span className="flex items-center gap-1 text-[#9295A5]">
          <Sparkles className="w-3.5 h-3.5 text-[#7775FF]" />
          Try demo link:
        </span>
        <button
          type="button"
          onClick={() => handleQuickDemo('https://www.youtube.com/watch?v=dQw4w9WgXcQ')}
          className="px-2.5 py-1 rounded-md bg-[#14161D] hover:bg-[#1C1F29] border border-[#1C1F29] text-[#F5F5F7] hover:text-white transition-colors"
        >
          YouTube Demo
        </button>
        <button
          type="button"
          onClick={() => handleQuickDemo('https://www.instagram.com/reel/C123456789/')}
          className="px-2.5 py-1 rounded-md bg-[#14161D] hover:bg-[#1C1F29] border border-[#1C1F29] text-[#F5F5F7] hover:text-white transition-colors"
        >
          Instagram Reel
        </button>
        <button
          type="button"
          onClick={() => handleQuickDemo('https://x.com/design/status/1234567890')}
          className="px-2.5 py-1 rounded-md bg-[#14161D] hover:bg-[#1C1F29] border border-[#1C1F29] text-[#F5F5F7] hover:text-white transition-colors"
        >
          X (Twitter)
        </button>
        <button
          type="button"
          onClick={() => handleQuickDemo('https://soundcloud.com/artist/sample-track')}
          className="px-2.5 py-1 rounded-md bg-[#14161D] hover:bg-[#1C1F29] border border-[#1C1F29] text-[#F5F5F7] hover:text-white transition-colors"
        >
          SoundCloud
        </button>
      </div>
    </div>
  );
};
