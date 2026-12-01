'use client';

import React, { useState, useEffect } from 'react';
import {
  Film,
  Music,
  CheckCircle2,
  Clock,
  Sparkles,
  Info,
  Download,
  X,
} from 'lucide-react';
import { SimulatedMediaPreview, MediaFormatOption } from '@/lib/types';

interface MediaPreviewCardProps {
  preview: SimulatedMediaPreview;
  onClear: () => void;
}

export const MediaPreviewCard: React.FC<MediaPreviewCardProps> = ({ preview, onClear }) => {
  const [activeTab, setActiveTab] = useState<'all' | 'video' | 'audio'>('all');
  const [clickedFormat, setClickedFormat] = useState<MediaFormatOption | null>(null);

  // Escape key handler to close the format preview modal
  useEffect(() => {
    if (!clickedFormat) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setClickedFormat(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [clickedFormat]);

  const filteredFormats = preview.formats.filter((f) => {
    if (activeTab === 'all') return true;
    return f.type === activeTab;
  });

  return (
    <div className="w-full bg-[#14161D] border border-[#1C1F29] rounded-2xl p-5 sm:p-7 shadow-2xl relative overflow-hidden transition-all animate-fade-in">
      {/* Explicit Phase 1 Demo Banner */}
      <div className="mb-6 rounded-xl bg-amber-500/10 border border-amber-500/20 px-4 py-3 flex items-start gap-3">
        <Info className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="text-xs sm:text-sm text-amber-200/90 leading-relaxed">
          <span className="font-semibold text-amber-300 uppercase tracking-wider text-[11px] block mb-0.5">
            Simulated Demo Preview (Phase 1 Frontend Only)
          </span>
          This is an interactive design preview illustrating available options for{' '}
          <strong className="text-white">{preview.platformName}</strong>. No media extraction or backend
          transcoding is performed in Phase 1.
        </div>
      </div>

      {/* Header bar with Platform badge and Close */}
      <div className="flex items-center justify-between gap-4 pb-5 border-b border-[#1C1F29]">
        <div className="flex items-center gap-2.5">
          <span className="px-3 py-1 rounded-full text-xs font-semibold bg-[#7775FF]/15 text-[#A78BFA] border border-[#7775FF]/30">
            {preview.platformName}
          </span>
          <span className="text-xs text-[#9295A5]">Verified URL pattern</span>
        </div>
        <button
          type="button"
          onClick={onClear}
          className="text-xs text-[#9295A5] hover:text-[#F5F5F7] px-2.5 py-1 rounded-md hover:bg-[#1C1F29] transition-colors flex items-center gap-1 focus:outline-none focus:ring-1 focus:ring-[#7775FF]"
          aria-label="Dismiss preview"
        >
          <X className="w-3.5 h-3.5" />
          <span>Clear</span>
        </button>
      </div>

      {/* Media Metadata Grid */}
      <div className="mt-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
        {/* Visual Preview Box */}
        <div
          className="md:col-span-4 aspect-video rounded-xl border border-white/5 flex flex-col items-center justify-center p-4 relative overflow-hidden text-center group"
          style={{ backgroundColor: preview.thumbnailPlaceholderColor }}
        >
          <div className="w-12 h-12 rounded-full bg-white/10 backdrop-blur-md flex items-center justify-center text-white mb-2 shadow-lg">
            {preview.platformId === 'soundcloud' ? (
              <Music className="w-6 h-6 text-[#A78BFA]" />
            ) : (
              <Film className="w-6 h-6 text-[#7775FF]" />
            )}
          </div>
          <span className="text-xs font-medium text-white/80 uppercase tracking-wider">
            {preview.platformName} Stream
          </span>
          <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/70 backdrop-blur-sm text-[10px] font-mono text-white flex items-center gap-1">
            <Clock className="w-3 h-3 text-[#9295A5]" />
            {preview.duration}
          </div>
        </div>

        {/* Text Info */}
        <div className="md:col-span-8 flex flex-col justify-center space-y-2">
          <h3 className="text-base sm:text-lg font-semibold text-[#F5F5F7] leading-snug line-clamp-2">
            {preview.title}
          </h3>
          <div className="flex flex-wrap items-center gap-y-1 gap-x-4 text-xs text-[#9295A5]">
            <span>Creator: <strong className="text-[#F5F5F7] font-medium">{preview.author}</strong></span>
            <span>•</span>
            <span>Duration: <strong className="text-[#F5F5F7] font-medium">{preview.duration}</strong></span>
            <span>•</span>
            <span>Streams: <strong className="text-[#A78BFA] font-medium">{preview.formats.length} formats available</strong></span>
          </div>

          <div className="pt-1">
            <span className="text-[11px] text-[#9295A5] break-all line-clamp-1 opacity-70">
              Source: {preview.originalUrl}
            </span>
          </div>
        </div>
      </div>

      {/* Format Selection Tabs */}
      <div className="mt-7 pt-6 border-t border-[#1C1F29]">
        <div className="flex items-center justify-between mb-4">
          <h4 className="text-sm font-semibold uppercase tracking-wider text-[#9295A5]">
            Select Download Format
          </h4>
          <div className="flex rounded-lg bg-[#0B0C10] p-1 border border-[#1C1F29]">
            <button
              type="button"
              onClick={() => setActiveTab('all')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${
                activeTab === 'all'
                  ? 'bg-[#1C1F29] text-white shadow-sm'
                  : 'text-[#9295A5] hover:text-[#F5F5F7]'
              }`}
            >
              All Formats
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('video')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${
                activeTab === 'video'
                  ? 'bg-[#1C1F29] text-white shadow-sm'
                  : 'text-[#9295A5] hover:text-[#F5F5F7]'
              }`}
            >
              Video
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('audio')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${
                activeTab === 'audio'
                  ? 'bg-[#1C1F29] text-white shadow-sm'
                  : 'text-[#9295A5] hover:text-[#F5F5F7]'
              }`}
            >
              Audio
            </button>
          </div>
        </div>

        {/* Formats List */}
        <div className="space-y-2.5">
          {filteredFormats.map((format) => (
            <div
              key={format.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[#0B0C10] border border-[#1C1F29] hover:border-[#7775FF]/40 transition-colors"
            >
              <div className="flex items-center gap-3">
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                    format.type === 'video'
                      ? 'bg-[#7775FF]/10 text-[#7775FF] border border-[#7775FF]/20'
                      : 'bg-[#A78BFA]/10 text-[#A78BFA] border border-[#A78BFA]/20'
                  }`}
                >
                  {format.type === 'video' ? <Film className="w-4 h-4" /> : <Music className="w-4 h-4" />}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[#F5F5F7]">{format.label}</span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-[#1C1F29] text-[#9295A5]">
                      .{format.extension}
                    </span>
                  </div>
                  <div className="text-xs text-[#9295A5] flex items-center gap-2 mt-0.5">
                    <span>{format.bitrateOrResolution}</span>
                    <span>•</span>
                    <span>Approx. {format.estimatedSize}</span>
                  </div>
                </div>
              </div>

              {/* Download trigger button */}
              <button
                type="button"
                onClick={() => setClickedFormat(format)}
                className="touch-target px-4 py-2 rounded-lg bg-[#1C1F29] hover:bg-[#7775FF] text-[#F5F5F7] hover:text-white text-xs font-medium transition-all flex items-center justify-center gap-1.5 border border-white/5 hover:border-transparent active:scale-[0.98] focus:outline-none focus:ring-2 focus:ring-[#7775FF]/50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Phase 2 Notification dialog when a format is clicked */}
      {clickedFormat && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setClickedFormat(null);
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby="format-dialog-title"
        >
          <div className="bg-[#14161D] border border-[#1C1F29] rounded-2xl p-6 max-w-md w-full shadow-2xl relative">
            <div className="w-12 h-12 rounded-xl bg-[#7775FF]/15 border border-[#7775FF]/30 text-[#A78BFA] flex items-center justify-center mb-4">
              <Sparkles className="w-6 h-6" />
            </div>

            <h4 id="format-dialog-title" className="text-lg font-bold text-[#F5F5F7] mb-2">
              Phase 1 Interface Ready
            </h4>

            <p className="text-sm text-[#9295A5] leading-relaxed mb-4">
              You selected <strong className="text-white">{clickedFormat.label}</strong> (.{clickedFormat.extension}).
            </p>

            <div className="p-3.5 rounded-xl bg-[#0B0C10] border border-[#1C1F29] text-xs text-[#9295A5] space-y-2 mb-6">
              <div className="flex items-center gap-2 text-[#A78BFA] font-medium">
                <CheckCircle2 className="w-4 h-4" />
                <span>Frontend validation and layout verified</span>
              </div>
              <p>
                In accordance with Phase 1 constraints, downloader APIs and external media extraction are intentionally not connected yet. This action will trigger real file extraction in Phase 2.
              </p>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setClickedFormat(null)}
                className="touch-target w-full sm:w-auto px-5 py-2.5 rounded-xl bg-[#7775FF] hover:bg-[#6763F0] text-white text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-[#7775FF]/50"
              >
                Understood
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};