"use client";

import { Music2 } from "lucide-react";
import { InstallButton } from "./install-button";

export function Header() {
  return (
    <header className="sticky top-0 z-40 w-full border-b border-border bg-background/80 backdrop-blur-lg">
      <div className="container mx-auto px-4 h-16 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-accent flex items-center justify-center">
            <Music2 className="w-5 h-5 text-accent-foreground" />
          </div>
          <div>
            <h1 className="font-bold text-foreground tracking-tight">
              Releases
            </h1>
            <p className="text-xs text-muted-foreground hidden sm:block">
              Nieuwe Muziek Reviews
            </p>
          </div>
        </div>

        <InstallButton />
      </div>
    </header>
  );
}
