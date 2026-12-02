'use client';

import React from 'react';
import {
  UserX,
  Ban,
  Layers,
  Smartphone,
  ShieldCheck,
  MousePointerClick,
} from 'lucide-react';

export const Features: React.FC = () => {
  const featureList = [
    {
      title: 'No registration',
      description:
        'Access all features immediately without account creation, email sign-ups, subscriptions, or credit card requirements.',
      icon: UserX,
      tag: 'Zero Sign-In',
    },
    {
      title: 'No advertisements',
      description:
        'A distraction-free, clean utility interface. No misleading pop-ups, fake download buttons, or third-party ad networks.',
      icon: Ban,
      tag: 'Ad-Free',
    },
    {
      title: 'Audio and video options',
      description:
        'Inspect verified direct video and audio streams (MP4, WebM, MOV, MKV, MP3, M4A, OGG, WAV) with accurate file metadata.',
      icon: Layers,
      tag: 'Direct Streams',
    },
    {
      title: 'Mobile-friendly',
      description:
        'Tailored specifically for modern mobile browsers, with dedicated touch targets and safe-area optimization for iPhone Safari.',
      icon: Smartphone,
      tag: 'iOS & Android',
    },
    {
      title: 'Privacy-conscious',
      description:
        'Your media requests are processed without saving personal identifiers, IP logs, or search history to permanent storage.',
      icon: ShieldCheck,
      tag: 'Zero Logging',
    },
    {
      title: 'Simple interface',
      description:
        'A single input with automatic platform detection, instant clipboard paste, and one-tap download preparation.',
      icon: MousePointerClick,
      tag: 'Minimalist SaaS',
    },
  ];

  return (
    <section id="features" className="scroll-mt-20 sm:scroll-mt-24 py-16 sm:py-24 border-t border-[#1C1F29]/60 relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="text-center max-w-2xl mx-auto space-y-3 mb-12 sm:mb-16">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#14161D] border border-[#1C1F29] text-xs font-semibold text-[#7775FF] uppercase tracking-wider">
            Premium Experience
          </div>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-[#F5F5F7] tracking-tight">
            Designed for Speed and Clarity
          </h2>
          <p className="text-sm sm:text-base text-[#9295A5] leading-relaxed">
            Everything you expect from a modern utility tool, built with high engineering standards.
          </p>
        </div>

        {/* 6 Feature Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
          {featureList.map((feat) => {
            const Icon = feat.icon;
            return (
              <div
                key={feat.title}
                className="p-6 sm:p-7 rounded-2xl bg-[#14161D] border border-[#1C1F29] hover:border-[#7775FF]/40 hover:bg-[#181A23] transition-all duration-200 flex flex-col justify-between group"
              >
                <div>
                  <div className="flex items-center justify-between mb-5">
                    <div className="w-11 h-11 rounded-xl bg-[#1C1F29] border border-white/5 text-[#7775FF] group-hover:bg-[#7775FF]/15 group-hover:border-[#7775FF]/30 group-hover:text-[#A78BFA] flex items-center justify-center transition-all duration-200">
                      <Icon className="w-5 h-5 stroke-[1.8]" />
                    </div>
                    <span className="text-[11px] font-mono font-medium text-[#9295A5] px-2.5 py-1 rounded-md bg-[#0B0C10] border border-[#1C1F29]">
                      {feat.tag}
                    </span>
                  </div>

                  <h3 className="text-base sm:text-lg font-bold text-[#F5F5F7] mb-2 group-hover:text-white transition-colors">
                    {feat.title}
                  </h3>
                  <p className="text-sm text-[#9295A5] leading-relaxed">
                    {feat.description}
                  </p>
                </div>

                <div className="mt-6 pt-4 border-t border-[#1C1F29]/60 flex items-center gap-1.5 text-xs text-[#9295A5]">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>Standard feature</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};