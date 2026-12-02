'use client';

import React, { useEffect, useRef } from 'react';
import { X, Shield, FileText, Info, Check } from 'lucide-react';

interface PolicyModalProps {
  type: 'privacy' | 'terms' | 'about' | null;
  onClose: () => void;
}

export const PolicyModal: React.FC<PolicyModalProps> = ({ type, onClose }) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const prevActiveElementRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Focus trapping, Escape key dismissal, and restoring focus
  useEffect(() => {
    if (!type) return;

    // Remember element that had focus before opening
    prevActiveElementRef.current = document.activeElement as HTMLElement | null;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Escape key closes modal
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }

      // Trap Tab navigation inside modal
      if (e.key === 'Tab' && modalRef.current) {
        const focusableElements = modalRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );

        if (focusableElements.length === 0) return;

        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === firstElement || !modalRef.current.contains(active)) {
            e.preventDefault();
            lastElement.focus();
          }
        } else {
          if (active === lastElement || !modalRef.current.contains(active)) {
            e.preventDefault();
            firstElement.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    // Initial focus on the close button or first focusable element
    const initialTimer = setTimeout(() => {
      if (modalRef.current) {
        const closeBtn = modalRef.current.querySelector<HTMLElement>('button[aria-label="Close dialog"]');
        if (closeBtn) {
          closeBtn.focus();
        } else {
          modalRef.current.focus();
        }
      }
    }, 50);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      clearTimeout(initialTimer);
      // Restore focus to triggering element
      if (prevActiveElementRef.current) {
        prevActiveElementRef.current.focus();
      }
    };
  }, [type]);

  if (!type) return null;

  // Backdrop click dismisses modal; clicking inside dialog card does not
  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div
      onClick={handleBackdropClick}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 sm:p-6 overflow-y-auto animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="policy-modal-title"
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="bg-[#14161D] border border-[#1C1F29] rounded-2xl max-w-2xl w-full p-6 sm:p-8 shadow-2xl relative my-8 max-h-[85vh] flex flex-col focus:outline-none"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-5 border-b border-[#1C1F29] shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#1C1F29] border border-white/5 text-[#7775FF] flex items-center justify-center">
              {type === 'privacy' && <Shield className="w-5 h-5" />}
              {type === 'terms' && <FileText className="w-5 h-5" />}
              {type === 'about' && <Info className="w-5 h-5" />}
            </div>
            <div>
              <h3 id="policy-modal-title" className="text-lg sm:text-xl font-bold text-[#F5F5F7]">
                {type === 'privacy' && 'Privacy Policy'}
                {type === 'terms' && 'Terms of Use'}
                {type === 'about' && 'About UniSave'}
              </h3>
              <p className="text-xs text-[#9295A5]">UniSave Universal Media Utility</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="touch-target p-2 rounded-lg text-[#9295A5] hover:text-[#F5F5F7] hover:bg-[#1C1F29] transition-colors focus:outline-none focus:ring-2 focus:ring-[#7775FF]/50"
            aria-label="Close dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="overflow-y-auto py-5 space-y-4 text-sm text-[#9295A5] leading-relaxed pr-1">
          {type === 'privacy' && (
            <>
              <p>
                <strong className="text-[#F5F5F7]">1. Zero Data Collection:</strong> UniSave operates on a strict zero-knowledge architecture. We do not require account registration, email addresses, passwords, or personal credentials.
              </p>
              <p>
                <strong className="text-[#F5F5F7]">2. No Link History or Persistent Profiling:</strong> Submitted URLs are inspected ephemerally without saving link history, user profiles, or raw client IP addresses in permanent storage. Short-lived hashed rate-limit and ticket bindings expire automatically.
              </p>
              <p>
                <strong className="text-[#F5F5F7]">3. No Tracking Cookies or Third-Party Analytics:</strong> UniSave does not use advertising tracking beacons, marketing cookies, or third-party behavioral analytics trackers.
              </p>
              <p>
                <strong className="text-[#F5F5F7]">4. Client-Side Clipboard Safety:</strong> The clipboard paste feature operates strictly on your local browser using the standard HTML5 Clipboard API. Data is never transmitted without your explicit interaction.
              </p>
            </>
          )}

          {type === 'terms' && (
            <>
              <p>
                <strong className="text-[#F5F5F7]">1. Personal & Backup Utility:</strong> UniSave is provided solely as a media archiving utility for personal, non-commercial backup, and fair-use educational purposes.
              </p>
              <p>
                <strong className="text-[#F5F5F7]">2. Respect for Intellectual Property:</strong> Users are responsible for ensuring that their use complies with copyright law, content licenses, and the terms of service of respective source platforms.
              </p>
              <p>
                <strong className="text-[#F5F5F7]">3. Platform Permissions:</strong> UniSave does not circumvent digital rights management (DRM) or authentication paywalls. Availability is strictly subject to public availability and platform API permissions.
              </p>
              <p>
                <strong className="text-[#F5F5F7]">4. Supported Scope Notice:</strong> UniSave currently inspects and streams permitted public direct media links only (up to 100 MB). Restricted third-party social platforms are recognized honestly and blocked from public downloading.
              </p>
            </>
          )}

          {type === 'about' && (
            <>
              <p>
                <strong className="text-[#F5F5F7]">UniSave</strong> is an open, modern media utility engineered to provide a clean, dignified alternative to spam-ridden downloader sites.
              </p>
              <p>
                Our philosophy is simple: one unified input, instant format selection, lightning-fast performance, and absolute respect for your screen time and device security.
              </p>
              <div className="p-3.5 rounded-xl bg-[#0B0C10] border border-[#1C1F29] space-y-2 text-xs">
                <span className="font-semibold text-white block">Project Specifications:</span>
                <div className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Stack: Next.js App Router, TypeScript, Tailwind CSS, Lucide Icons</span>
                </div>
                <div className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Color Theme: Minimalist Deep Dark (#0B0C10) with Violet Accent (#7775FF)</span>
                </div>
                <div className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Safe-area and touch-target optimization for iPhone Safari</span>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="pt-4 border-t border-[#1C1F29] flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="touch-target px-5 py-2.5 rounded-xl bg-[#1C1F29] hover:bg-[#7775FF] text-white text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-[#7775FF]/50"
          >
            Close Window
          </button>
        </div>
      </div>
    </div>
  );
};