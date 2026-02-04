"use client";

import useSWR from "swr";
import { ReleaseCard } from "./release-card";
import { Loader2, RefreshCw, AlertCircle, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useState, useMemo } from "react";

// Auto-refresh interval: 1 hour in milliseconds
const REFRESH_INTERVAL = 60 * 60 * 1000;

interface ReleaseItem {
  id: string;
  title: string;
  artist: string;
  type: "album" | "single";
  releaseDate: string;
  rating?: string;
  reviewUrl: string;
  imageUrl: string;
  source: string;
  genres?: string[];
}

type TypeFilter = "all" | "album" | "single";

// Genre categories for filtering
const GENRE_CATEGORIES = [
  { id: "all", label: "Alle genres" },
  { id: "indie", label: "Indie", keywords: ["indie", "lo-fi", "slacker"] },
  { id: "alternative", label: "Alternative", keywords: ["alternative", "alt-"] },
  { id: "rock", label: "Rock", keywords: ["rock", "grunge"] },
  { id: "post-punk", label: "Post-Punk", keywords: ["post-punk", "punk", "art punk"] },
  { id: "shoegaze", label: "Shoegaze", keywords: ["shoegaze", "dream pop", "noise pop"] },
  { id: "garage", label: "Garage", keywords: ["garage", "lo-fi garage"] },
  { id: "folk", label: "Folk", keywords: ["folk", "singer-songwriter", "americana"] },
  { id: "electronic", label: "Electronic", keywords: ["electronic", "synth", "electro"] },
  { id: "experimental", label: "Experimental", keywords: ["experimental", "art rock", "avant"] },
];

const fetcher = (url: string) => fetch(url).then((res) => res.json());

export function ReleaseList() {
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [genreFilter, setGenreFilter] = useState<string>("all");
  const [isGenreOpen, setIsGenreOpen] = useState(false);

  const {
    data: releases,
    error,
    isLoading,
    mutate,
  } = useSWR<ReleaseItem[]>("/api/releases", fetcher, {
    revalidateOnFocus: false,
    revalidateOnReconnect: true,
    refreshInterval: REFRESH_INTERVAL,
  });

  // Filter and sort releases
  const filteredAndSortedReleases = useMemo(() => {
    if (!releases) return [];

    let result = [...releases];

    // Filter by type
    if (typeFilter !== "all") {
      result = result.filter((release) => release.type === typeFilter);
    }

    // Filter by genre
    if (genreFilter !== "all") {
      const category = GENRE_CATEGORIES.find((c) => c.id === genreFilter);
      if (category && category.keywords) {
        result = result.filter((release) =>
          release.genres?.some((genre) =>
            category.keywords!.some((keyword) =>
              genre.toLowerCase().includes(keyword.toLowerCase())
            )
          )
        );
      }
    }

    // Sort by date (newest first)
    result.sort(
      (a, b) =>
        new Date(b.releaseDate).getTime() - new Date(a.releaseDate).getTime()
    );

    return result;
  }, [releases, typeFilter, genreFilter]);

  const currentGenreLabel =
    GENRE_CATEGORIES.find((c) => c.id === genreFilter)?.label || "Alle genres";

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-4">
        <Loader2 className="w-8 h-8 animate-spin text-accent" />
        <p className="text-muted-foreground">Releases laden...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-4">
        <AlertCircle className="w-8 h-8 text-destructive" />
        <p className="text-muted-foreground">
          Er ging iets mis bij het laden van releases
        </p>
        <Button
          onClick={() => mutate()}
          variant="outline"
          size="sm"
          className="gap-2"
        >
          <RefreshCw className="w-4 h-4" />
          Opnieuw proberen
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Type filter tabs */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          onClick={() => setTypeFilter("all")}
          className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
            typeFilter === "all"
              ? "bg-accent text-accent-foreground"
              : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
          }`}
        >
          Alles
        </button>
        <button
          onClick={() => setTypeFilter("album")}
          className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
            typeFilter === "album"
              ? "bg-accent text-accent-foreground"
              : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
          }`}
        >
          Albums
        </button>
        <button
          onClick={() => setTypeFilter("single")}
          className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
            typeFilter === "single"
              ? "bg-accent text-accent-foreground"
              : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
          }`}
        >
          Singles
        </button>
        <Button
          onClick={() => mutate()}
          variant="ghost"
          size="icon"
          className="ml-auto text-muted-foreground hover:text-foreground"
          aria-label="Vernieuw releases"
        >
          <RefreshCw className="w-4 h-4" />
        </Button>
      </div>

      {/* Genre filter dropdown */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative">
          <button
            onClick={() => setIsGenreOpen(!isGenreOpen)}
            className="flex items-center gap-2 bg-secondary text-secondary-foreground text-sm rounded-lg px-3 py-2 border border-border hover:bg-secondary/80 transition-colors"
          >
            <span>{currentGenreLabel}</span>
            <ChevronDown
              className={`w-4 h-4 transition-transform ${isGenreOpen ? "rotate-180" : ""}`}
            />
          </button>
          {isGenreOpen && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setIsGenreOpen(false)}
              />
              <div className="absolute top-full left-0 mt-1 bg-card border border-border rounded-lg shadow-lg z-20 min-w-[160px] py-1 max-h-64 overflow-y-auto">
                {GENRE_CATEGORIES.map((category) => (
                  <button
                    key={category.id}
                    onClick={() => {
                      setGenreFilter(category.id);
                      setIsGenreOpen(false);
                    }}
                    className={`w-full text-left px-4 py-2 text-sm transition-colors ${
                      genreFilter === category.id
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-secondary"
                    }`}
                  >
                    {category.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Release count */}
      <p className="text-sm text-muted-foreground">
        {filteredAndSortedReleases.length} releases gevonden
      </p>

      {/* Release list */}
      <div className="space-y-3">
        {filteredAndSortedReleases.map((release) => (
          <ReleaseCard
            key={release.id}
            title={release.title}
            artist={release.artist}
            type={release.type}
            releaseDate={release.releaseDate}
            rating={release.rating}
            reviewUrl={release.reviewUrl}
            imageUrl={release.imageUrl}
            source={release.source}
            genres={release.genres}
          />
        ))}
      </div>

      {filteredAndSortedReleases.length === 0 && (
        <div className="text-center py-12">
          <p className="text-muted-foreground">
            Geen releases gevonden voor deze filters
          </p>
        </div>
      )}
    </div>
  );
}
