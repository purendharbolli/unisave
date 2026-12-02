'use client';

import React from 'react';
import { Cpu, CheckCircle2 } from 'lucide-react';

export const AboutSection: React.FC = () => {
  return (
    <section id="about" className="scroll-mt-20 sm:scroll-mt-24 py-16 sm:py-24 border-t border-[#1C1F29]/60 bg-[#0B0C10] relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          {/* Left Description */}
          <div className="lg:col-span-7 space-y-5">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#14161D] border border-[#1C1F29] text-xs font-semibold text-[#A78BFA] uppercase tracking-wider">
              About UniSave
            </div>
            <h2 className="text-2xl sm:text-4xl font-extrabold text-[#F5F5F7] tracking-tight leading-snug">
              Modern media utility built for simplicity, speed, and privacy.
            </h2>
            <p className="text-sm sm:text-base text-[#9295A5] leading-relaxed">
              Traditional web media utilities are notorious for bloated malware banners, deceptive click-jacking buttons, and invasive tracking scripts. UniSave was conceived as an antidote: a clean, high-performance interface that lets creators and consumers retrieve their media without friction.
            </p>

            <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm text-[#F5F5F7]">
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-[#14161D] border border-[#1C1F29]">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold block text-sm">Clean Architecture</span>
                  <span className="text-xs text-[#9295A5]">Built with Next.js App Router and TypeScript.</span>
                </div>
              </div>
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-[#14161D] border border-[#1C1F29]">
                <CheckCircle2 className="w-5 h-5 text-[#7775FF] shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold block text-sm">No Permanent Storage</span>
                  <span className="text-xs text-[#9295A5]">Zero logs, zero cookies, zero user profiling.</span>
                </div>
              </div>
            </div>
          </div>

          {/* Right Architecture Card */}
          <div className="lg:col-span-5">
            <div className="rounded-2xl bg-[#14161D] border border-[#1C1F29] p-6 sm:p-7 shadow-xl space-y-5">
              <div className="flex items-center justify-between pb-4 border-b border-[#1C1F29]">
                <div className="flex items-center gap-2 text-sm font-bold text-[#F5F5F7]">
                  <Cpu className="w-4 h-4 text-[#7775FF]" />
                  <span>Integration Status</span>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  Direct Media Live
                </span>
              </div>

              <div className="space-y-3.5">
                <div className="p-3.5 rounded-xl bg-[#0B0C10] border border-emerald-500/30">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-bold text-white">Direct Media Inspection & Streaming</span>
                    <span className="text-emerald-400 font-mono text-[11px]">Active</span>
                  </div>
                  <p className="text-xs text-[#9295A5]">
                    Live header inspection, one-time 120s download tickets, and streamed downloads up to 100 MB with no permanent storage.
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[#0B0C10] border border-[#1C1F29]">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-semibold text-[#F5F5F7]">Security & Transport Hardening</span>
                    <span className="text-emerald-400 font-mono text-[11px]">Enforced</span>
                  </div>
                  <p className="text-xs text-[#9295A5]">
                    SSRF-protected DNS pinning, distributed Redis rate limiting, stream concurrency leases, and magic-byte validation.
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[#0B0C10] border border-[#1C1F29]">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-semibold text-[#F5F5F7]">Third-Party Social Platforms</span>
                    <span className="text-amber-300 font-mono text-[11px]">Restricted</span>
                  </div>
                  <p className="text-xs text-[#9295A5]">
                    Social media links are recognized honestly and kept restricted unless permitted via official authorized APIs.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};