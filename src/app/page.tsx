'use client';

import React, { useState } from 'react';
import { Navbar } from '@/components/Navbar';
import { HeroSection } from '@/components/HeroSection';
import { PlatformList } from '@/components/PlatformList';
import { HowItWorks } from '@/components/HowItWorks';
import { Features } from '@/components/Features';
import { AboutSection } from '@/components/AboutSection';
import { Footer } from '@/components/Footer';
import { PolicyModal } from '@/components/PolicyModal';

export default function HomePage() {
  const [modalType, setModalType] = useState<'privacy' | 'terms' | 'about' | null>(null);

  return (
    <div className="flex flex-col min-h-screen bg-[#0B0C10] text-[#F5F5F7] selection:bg-[#7775FF]/30 selection:text-white">
      {/* Navigation */}
      <Navbar onOpenPolicy={(type) => setModalType(type)} />

      {/* Main Content Area */}
      <main className="flex-1">
        {/* Hero with URL Input and Simulated Demo Preview */}
        <HeroSection />

        {/* Platform recognition */}
        <PlatformList />

        {/* 3 Step Guide */}
        <HowItWorks />

        {/* Premium feature cards */}
        <Features />

        {/* Architectural About & Roadmap */}
        <AboutSection />
      </main>

      {/* Footer */}
      <Footer onOpenPolicy={(type) => setModalType(type)} />

      {/* Modal for Privacy, Terms & About */}
      <PolicyModal type={modalType} onClose={() => setModalType(null)} />
    </div>
  );
}
