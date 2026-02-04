"use client";

import { useState, useEffect } from "react";
import { Download, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function InstallButton() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstallable, setIsInstallable] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [showBanner, setShowBanner] = useState(false);

  useEffect(() => {
    // Check if already installed
    if (window.matchMedia("(display-mode: standalone)").matches) {
      setIsInstalled(true);
      return;
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      setIsInstallable(true);
      
      // Show banner after a delay for better UX
      setTimeout(() => setShowBanner(true), 2000);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setIsInstallable(false);
      setDeferredPrompt(null);
      setShowBanner(false);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener(
        "beforeinstallprompt",
        handleBeforeInstallPrompt
      );
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;

    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;

    if (outcome === "accepted") {
      setIsInstalled(true);
    }

    setDeferredPrompt(null);
    setIsInstallable(false);
    setShowBanner(false);
  };

  const dismissBanner = () => {
    setShowBanner(false);
  };

  if (isInstalled) {
    return (
      <div className="flex items-center gap-2 text-accent text-sm">
        <Check className="w-4 h-4" />
        <span>Geïnstalleerd</span>
      </div>
    );
  }

  if (!isInstallable) {
    return null;
  }

  return (
    <>
      {/* Floating install banner for mobile */}
      {showBanner && (
        <div className="fixed bottom-4 left-4 right-4 md:hidden z-50 animate-in slide-in-from-bottom-4 duration-300">
          <div className="bg-card border border-border rounded-lg p-4 shadow-lg flex items-center gap-3">
            <div className="flex-1">
              <p className="font-medium text-foreground text-sm">
                Installeer Releases
              </p>
              <p className="text-muted-foreground text-xs">
                Krijg snelle toegang vanaf je homescreen
              </p>
            </div>
            <Button
              onClick={handleInstallClick}
              size="sm"
              className="bg-accent text-accent-foreground hover:bg-accent/90 shrink-0"
            >
              <Download className="w-4 h-4 mr-1" />
              Installeer
            </Button>
            <button
              onClick={dismissBanner}
              className="p-1 text-muted-foreground hover:text-foreground transition-colors"
              aria-label="Sluiten"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Header button for desktop */}
      <Button
        onClick={handleInstallClick}
        variant="outline"
        size="sm"
        className="hidden md:flex items-center gap-2 border-accent/50 text-accent hover:bg-accent hover:text-accent-foreground transition-colors bg-transparent"
      >
        <Download className="w-4 h-4" />
        Installeer App
      </Button>
    </>
  );
}
