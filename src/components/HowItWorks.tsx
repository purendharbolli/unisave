'use client';

import React from 'react';
import { Copy, ClipboardCheck, SlidersHorizontal, ArrowRight } from 'lucide-react';

export const HowItWorks: React.FC = () => {
  const steps = [
    {
      number: '01',
      title: 'Copy a media link',
      description:
        'Copy a direct link to a permitted public video or audio file (MP4, WebM, MOV, MKV, MP3, M4A, OGG, WAV). Restricted social platforms are blocked.',
      icon: Copy,
      badge: 'Step 1',
    },
    {
      number: '02',
      title: 'Paste it into UniSave',
      description:
        'Insert the link into the UniSave input field manually or tap the Paste button for instant one-click clipboard retrieval.',
      icon: ClipboardCheck,
      badge: 'Step 2',
    },
    {
      number: '03',
      title: 'Choose an available format',
      description:
        'Review verified stream details and launch a streamed direct download using a short-lived one-time ticket.',
      icon: SlidersHorizontal,
      badge: 'Step 3',
    },
  ];

  return (
    <section id="how-it-works" className="scroll-mt-20 sm:scroll-mt-24 py-16 sm:py-24 border-t border-[#1C1F29]/60 relative bg-[#0B0C10]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center max-w-2xl mx-auto space-y-3 mb-12 sm:mb-16">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#14161D] border border-[#1C1F29] text-xs font-semibold text-[#A78BFA] uppercase tracking-wider">
            Simple 3-Step Process
          </div>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-[#F5F5F7] tracking-tight">
            How UniSave Works
          </h2>
          <p className="text-sm sm:text-base text-[#9295A5] leading-relaxed">
            Fast, zero-friction media retrieval without plugins, software installations, or convoluted steps.
          </p>
        </div>

        {/* 3 Step Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-8 relative">
          {steps.map((step) => {
            const Icon = step.icon;
            return (
              <div
                key={step.number}
                className="relative rounded-2xl bg-[#14161D] border border-[#1C1F29] p-6 sm:p-8 flex flex-col justify-between hover:border-[#7775FF]/40 transition-all duration-200 group"
              >
                <div>
                  {/* Top Bar with Number and Badge */}
                  <div className="flex items-center justify-between mb-6">
                    <span className="font-mono text-3xl sm:text-4xl font-black text-[#1C1F29] group-hover:text-[#7775FF]/30 transition-colors">
                      {step.number}
                    </span>
                    <span className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#1C1F29] text-[#A78BFA] border border-white/5 uppercase tracking-wider">
                      {step.badge}
                    </span>
                  </div>

                  {/* Icon */}
                  <div className="w-12 h-12 rounded-xl bg-[#1C1F29] border border-[#1C1F29] text-[#7775FF] group-hover:bg-[#7775FF]/15 group-hover:border-[#7775FF]/30 group-hover:text-white flex items-center justify-center transition-all duration-200 mb-5">
                    <Icon className="w-6 h-6 stroke-[1.8]" />
                  </div>

                  {/* Content */}
                  <h3 className="text-lg sm:text-xl font-bold text-[#F5F5F7] mb-2.5 group-hover:text-white transition-colors">
                    {step.title}
                  </h3>
                  <p className="text-sm text-[#9295A5] leading-relaxed">
                    {step.description}
                  </p>
                </div>

                {/* Bottom line hint */}
                <div className="mt-6 pt-4 border-t border-[#1C1F29] flex items-center gap-1.5 text-xs text-[#9295A5] group-hover:text-[#A78BFA] transition-colors">
                  <span>Fast processing</span>
                  <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-1" />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};