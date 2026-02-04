"use client";

import { ExternalLink, Disc3, Music } from "lucide-react";

interface ReleaseCardProps {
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

export function ReleaseCard({
  title,
  artist,
  type,
  releaseDate,
  rating,
  reviewUrl,
  imageUrl,
  source,
  genres,
}: ReleaseCardProps) {
  const formattedDate = new Date(releaseDate).toLocaleDateString("nl-NL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  return (
    <div className="group flex gap-4 p-4 bg-card rounded-lg border border-border hover:border-accent/50 transition-all duration-300 hover:bg-secondary/50">
      {/* Album artwork */}
      <div className="relative shrink-0 w-20 h-20 md:w-24 md:h-24 rounded-md overflow-hidden bg-secondary">
        <img
          src={imageUrl || "/placeholder.svg"}
          alt={`${title} by ${artist}`}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          crossOrigin="anonymous"
          onError={(e) => {
            const target = e.target as HTMLImageElement;
            target.style.display = "none";
            target.parentElement?.classList.add(
              "flex",
              "items-center",
              "justify-center"
            );
            const icon = document.createElement("div");
            icon.innerHTML =
              type === "album"
                ? '<svg class="w-8 h-8 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>'
                : '<svg class="w-8 h-8 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
            target.parentElement?.appendChild(icon);
          }}
        />
        <div className="absolute top-1 left-1">
          {type === "album" ? (
            <Disc3 className="w-4 h-4 text-foreground/80 drop-shadow-lg" />
          ) : (
            <Music className="w-4 h-4 text-foreground/80 drop-shadow-lg" />
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0 flex flex-col justify-center">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-semibold text-foreground truncate text-sm md:text-base">
              {title}
            </h3>
            <p className="text-muted-foreground text-sm truncate">{artist}</p>
          </div>
          
          {/* Review link */}
          <a
            href={reviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="p-1.5 rounded-full bg-secondary hover:bg-accent hover:text-accent-foreground transition-colors shrink-0"
            aria-label="Lees review"
            title="Lees review"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
        </div>

        {/* Meta info */}
        <div className="flex items-center gap-2 mt-2 flex-wrap">
          <span className="text-xs px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground capitalize">
            {type}
          </span>
          <span className="text-xs text-muted-foreground">{formattedDate}</span>
          {rating && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-accent/20 text-accent font-medium">
              {rating}
            </span>
          )}
          <span className="text-xs text-muted-foreground ml-auto hidden sm:block">
            {source}
          </span>
        </div>

        {/* Genres */}
        {genres && genres.length > 0 && (
          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
            {genres.slice(0, 3).map((genre) => (
              <span
                key={genre}
                className="text-xs px-2 py-0.5 rounded-full bg-secondary/50 text-muted-foreground"
              >
                {genre}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
