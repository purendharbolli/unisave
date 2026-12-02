'use client';

import React from 'react';
import { ArrowDownToLine } from 'lucide-react';

interface FooterProps {
  onOpenPolicy: (type: 'privacy' | 'terms' | 'about') => void;
}

export const Footer: React.FC<FooterProps> = ({ onOpenPolicy }) => {
  const currentYear = new Date().getFullYear();

  return (
    <footer className="border-t border-[#1C1F29] bg-[#0B0C10] text-[#9295A5] pt-12 pb-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col md:flex-row items-center justify-between gap-8 pb-10 border-b border-[#1C1F29]/60">
          {/* Logo and Tagline */}
          <div className="flex flex-col items-center md:items-start space-y-2 text-center md:text-left">
            <a href="#" className="flex items-center gap-2.5 group focus:outline-none" aria-label="UniSave Home">
              <div className="w-8 h-8 rounded-lg bg-[#14161D] border border-[#1C1F29] flex items-center justify-center text-[#7775FF] transition-all group-hover:border-[#7775FF]/60 group-hover:bg-[#1C1F29]">
                <ArrowDownToLine className="w-4 h-4 stroke-[2.2]" />
              </div>
              <span className="font-bold text-base tracking-tight text-[#F5F5F7] group-hover:text-white transition-colors">
                UniSave
              </span>
            </a>
            <p className="text-xs text-[#9295A5] max-w-sm">
              Everything you want to save. In one place. Minimalist universal media utility.
            </p>
          </div>

          {/* Links Grid */}
          <nav className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2.5 text-xs font-medium text-[#9295A5]" aria-label="Footer Navigation">
            <a href="#" className="hover:text-[#F5F5F7] transition-colors">
              Home
            </a>
            <a href="#platforms" className="hover:text-[#F5F5F7] transition-colors">
              Supported Platforms
            </a>
            <a href="#how-it-works" className="hover:text-[#F5F5F7] transition-colors">
              How it Works
            </a>
            <button
              type="button"
              onClick={() => onOpenPolicy('about')}
              className="hover:text-[#F5F5F7] transition-colors focus:outline-none focus:underline"
            >
              About
            </button>
            <button
              type="button"
              onClick={() => onOpenPolicy('privacy')}
              className="hover:text-[#F5F5F7] transition-colors focus:outline-none focus:underline"
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => onOpenPolicy('terms')}
              className="hover:text-[#F5F5F7] transition-colors focus:outline-none focus:underline"
            >
              Terms of Use
            </button>
          </nav>
        </div>

        {/* Copyright and Phase Status */}
        <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#9295A5]/80 text-center sm:text-left">
          <p>© {currentYear} UniSave. All rights reserved. For personal archiving & fair use only.</p>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            <span>Direct Public Media • No Permanent Storage</span>
          </div>
        </div>
      </div>
    </footer>
  );
};