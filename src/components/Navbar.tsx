'use client';

import React, { useState, useEffect } from 'react';
import { ArrowDownToLine, Menu, X } from 'lucide-react';

interface NavbarProps {
  onOpenPolicy: (type: 'privacy' | 'terms' | 'about') => void;
}

export const Navbar: React.FC<NavbarProps> = ({ onOpenPolicy }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 20);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Prevent background scrolling when mobile menu drawer is open
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const mediaQuery = window.matchMedia('(min-width: 768px)');
    const handleViewportChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setMobileMenuOpen(false);
      }
    };
    mediaQuery.addEventListener('change', handleViewportChange);

    return () => {
      document.body.style.overflow = originalOverflow;
      mediaQuery.removeEventListener('change', handleViewportChange);
    };
  }, [mobileMenuOpen]);

  const closeMobile = () => setMobileMenuOpen(false);

  return (
    <header
      className={`sticky top-0 z-40 w-full transition-all duration-200 ${
        scrolled
          ? 'bg-[#0B0C10]/90 backdrop-blur-md border-b border-[#1C1F29]/80 shadow-lg shadow-black/20'
          : 'bg-transparent border-b border-transparent'
      }`}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 sm:h-20">
          {/* Logo */}
          <a
            href="#"
            className="flex items-center gap-2.5 group focus:outline-none"
            aria-label="UniSave Home"
          >
            <div className="w-10 h-10 rounded-xl bg-[#14161D] border border-[#1C1F29] flex items-center justify-center text-[#7775FF] transition-all group-hover:border-[#7775FF]/60 group-hover:bg-[#1C1F29] group-hover:shadow-[0_0_15px_rgba(119,117,255,0.25)]">
              <ArrowDownToLine className="w-5 h-5 stroke-[2.2] transition-transform group-hover:translate-y-0.5" />
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-lg tracking-tight text-[#F5F5F7] group-hover:text-white transition-colors">
                UniSave
              </span>
              <span className="text-[10px] tracking-widest uppercase text-[#9295A5] -mt-1 font-mono">
                Utility
              </span>
            </div>
          </a>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-1.5" aria-label="Main Navigation">
            <a
              href="#"
              className="px-3.5 py-2 text-sm font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] rounded-lg transition-colors"
            >
              Home
            </a>
            <a
              href="#platforms"
              className="px-3.5 py-2 text-sm font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] rounded-lg transition-colors"
            >
              Platforms
            </a>
            <a
              href="#how-it-works"
              className="px-3.5 py-2 text-sm font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] rounded-lg transition-colors"
            >
              How it works
            </a>
            <button
              type="button"
              onClick={() => onOpenPolicy('about')}
              className="px-3.5 py-2 text-sm font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] rounded-lg transition-colors"
            >
              About
            </button>
            <button
              type="button"
              onClick={() => onOpenPolicy('privacy')}
              className="px-3.5 py-2 text-sm font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] rounded-lg transition-colors"
            >
              Privacy
            </button>
          </nav>

          {/* Right Action / Status Badge */}
          <div className="hidden md:flex items-center gap-3">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#14161D] border border-[#1C1F29] text-xs text-[#9295A5]">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>Phase 1 Frontend</span>
            </div>
          </div>

          {/* Mobile Menu Button */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="md:hidden touch-target flex items-center justify-center w-11 h-11 rounded-lg bg-[#14161D] border border-[#1C1F29] text-[#F5F5F7] hover:bg-[#1C1F29] focus:outline-none focus:ring-2 focus:ring-[#7775FF]/50"
            aria-expanded={mobileMenuOpen}
            aria-label="Toggle mobile menu"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer / Overlay */}
      {mobileMenuOpen && (
        <div className="md:hidden fixed inset-x-0 top-16 sm:top-20 bg-[#0B0C10]/98 border-b border-[#1C1F29] backdrop-blur-xl px-5 py-6 shadow-2xl transition-all">
          <div className="flex flex-col gap-2">
            <a
              href="#"
              onClick={closeMobile}
              className="touch-target flex items-center px-4 py-3 rounded-xl text-base font-medium text-[#F5F5F7] hover:bg-[#14161D] active:bg-[#1C1F29] transition-colors"
            >
              Home
            </a>
            <a
              href="#platforms"
              onClick={closeMobile}
              className="touch-target flex items-center px-4 py-3 rounded-xl text-base font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] active:bg-[#1C1F29] transition-colors"
            >
              Platforms
            </a>
            <a
              href="#how-it-works"
              onClick={closeMobile}
              className="touch-target flex items-center px-4 py-3 rounded-xl text-base font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] active:bg-[#1C1F29] transition-colors"
            >
              How it works
            </a>
            <button
              type="button"
              onClick={() => {
                closeMobile();
                onOpenPolicy('about');
              }}
              className="touch-target flex items-center text-left px-4 py-3 rounded-xl text-base font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] active:bg-[#1C1F29] transition-colors"
            >
              About
            </button>
            <button
              type="button"
              onClick={() => {
                closeMobile();
                onOpenPolicy('privacy');
              }}
              className="touch-target flex items-center text-left px-4 py-3 rounded-xl text-base font-medium text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#14161D] active:bg-[#1C1F29] transition-colors"
            >
              Privacy Policy
            </button>
          </div>

          <div className="mt-6 pt-5 border-t border-[#1C1F29] flex items-center justify-between text-xs text-[#9295A5]">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              Phase 1 Frontend Active
            </span>
            <span>v0.1.0</span>
          </div>
        </div>
      )}
    </header>
  );
};