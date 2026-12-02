'use client';

import React from 'react';
import { ArrowDownToLine, ShieldCheck, Zap } from 'lucide-react';
import { UrlInput } from './UrlInput';

export const HeroSection: React.FC = () => {
  return (
    <section className="relative pt-12 sm:pt-20 pb-16 sm:pb-24 px-4 sm:px-6 lg:px-8 text-center overflow-hidden">
      {/* Background Subtle Radial Glow */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-4xl h-96 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-[#7775FF]/10 via-[#1C1F29]/20 to-transparent pointer-events-none -z-10" />

      <div className="max-w-4xl mx-auto space-y-6 sm:space-y-8">
        {/* Small introductory badge */}
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#14161D] border border-[#1C1F29] text-xs font-semibold text-[#A78BFA] tracking-wide uppercase shadow-sm">
          <span className="w-1.5 h-1.5 rounded-full bg-[#7775FF]" />
          <span>FREE MEDIA UTILITY</span>
        </div>

        {/* Main Heading */}
        <h1 className="text-3xl sm:text-5xl lg:text-6xl font-extrabold text-[#F5F5F7] tracking-tight leading-[1.12]">
          Everything you want to save.{' '}
          <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#F5F5F7] via-[#A78BFA] to-[#7775FF]">
            In one place.
          </span>
        </h1>

        {/* Subtitle */}
        <p className="max-w-2xl mx-auto text-base sm:text-lg text-[#9295A5] leading-relaxed">
          Paste a supported media link and access available audio or video download options in seconds.
        </p>

        {/* URL Input Component */}
        <div className="pt-2">
          <UrlInput />
        </div>

        {/* Trust & Guarantee Markers */}
        <div className="pt-4 flex flex-wrap items-center justify-center gap-y-2 gap-x-6 text-xs text-[#9295A5]">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>No account required</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Zap className="w-4 h-4 text-[#7775FF]" />
            <span>Zero ad clutter</span>
          </div>
          <div className="flex items-center gap-1.5">
            <ArrowDownToLine className="w-4 h-4 text-[#A78BFA]" />
            <span>Direct audio &amp; video streams</span>
          </div>
        </div>
      </div>
    </section>
  );
};
