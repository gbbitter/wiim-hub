import { NextResponse } from "next/server";

// Decode HTML entities to readable text
function decodeHtmlEntities(text: string): string {
  const entities: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&apos;': "'",
    '&nbsp;': ' ',
    '&ndash;': '–',
    '&mdash;': '—',
    '&lsquo;': "'",
    '&rsquo;': "'",
    '&ldquo;': '"',
    '&rdquo;': '"',
    '&hellip;': '...',
    '&copy;': '©',
    '&reg;': '®',
    '&trade;': '™',
  };

  // Replace named entities
  let decoded = text;
  for (const [entity, char] of Object.entries(entities)) {
    decoded = decoded.split(entity).join(char);
  }

  // Replace numeric entities (&#8216; &#8217; &#8220; &#8221; etc.)
  decoded = decoded.replace(/&#(\d+);/g, (_, code) => {
    return String.fromCharCode(Number.parseInt(code, 10));
  });

  // Replace hex entities (&#x2019; etc.)
  decoded = decoded.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
    return String.fromCharCode(Number.parseInt(hex, 16));
  });

  return decoded.trim();
}

// Extract image URL from RSS item XML
function extractImageFromRSS(itemXml: string, description: string): string {
  // Try media:content or media:thumbnail (most common for album art)
  const mediaContent = itemXml.match(/<media:content[^>]+url="([^"]+)"/i);
  if (mediaContent) return mediaContent[1];

  const mediaThumbnail = itemXml.match(/<media:thumbnail[^>]+url="([^"]+)"/i);
  if (mediaThumbnail) return mediaThumbnail[1];

  // Try enclosure with image type
  const enclosure = itemXml.match(/<enclosure[^>]+url="([^"]+)"[^>]*type="image[^"]*"/i);
  if (enclosure) return enclosure[1];

  // Try image URL in any url attribute
  const urlAttr = itemXml.match(/url="([^"]+\.(jpg|jpeg|png|webp|gif))"/i);
  if (urlAttr) return urlAttr[1];

  // Try og:image or twitter:image in content
  const ogImage = itemXml.match(/og:image[^>]+content="([^"]+)"/i);
  if (ogImage) return ogImage[1];

  // Try img src in description (decoded HTML)
  const decodedDesc = description.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  const imgMatch = decodedDesc.match(/<img[^>]+src="([^"]+)"/i);
  if (imgMatch) return imgMatch[1];

  // Try srcset
  const srcsetMatch = decodedDesc.match(/srcset="([^"\s]+)/i);
  if (srcsetMatch) return srcsetMatch[1];

  // Try any image URL in content
  const imageUrlMatch = itemXml.match(/(https?:\/\/[^"\s<>]+\.(jpg|jpeg|png|webp|gif))/i);
  if (imageUrlMatch) return imageUrlMatch[1];

  return "";
}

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

// RSS feed URLs from indie/alternative/rock music review sites
const RSS_FEEDS = [
  // International - Indie/Alternative focused
    {
//    url: "https://www.musicbutler.io/users/feeds/299d17cc-fb7e-4ad2-8a56-a2068151681a/",
//   source: "Music Butler",
//  region: "INT",
  },
  {
 //   url: "https://pitchfork.com/feed/feed-album-reviews/rss",
 //  source: "Pitchfork",
 // region: "INT",
  },
  {
  //  url: "https://www.stereogum.com/category/music/feed/",
  //  source: "Stereogum",
  //  region: "INT",
  },
  {
    url: "https://www.indieisnotagenre.com/music/feed/",
    source: "IndieIsNotAGenre",
    region: "INT",
  },
  {
    url: "https://post-punk.com/category/music/feed/",
    source: "Post-Punk",
    region: "INT",
  },
  {
 //   url: "https://www.brooklynvegan.com/category/new-music/feed/",
 //   source: "Brookly Vegan",
 //   region: "INT",
  },
  {
//    url: "https://diymag.com/feed",
//    source: "DIY Magazine",
//    region: "INT",
  },
  {
 //   url: "https://www.clashmusic.com/feed/",
 //   source: "Clash Magazine",
 //   region: "INT",
  },
  {
  //  url: "https://www.loudersound.com/feeds/all",
  //  source: "Louder Sound",
  //  region: "INT",
  },
  {
  //  url: "https://consequenceofsound.net/feed/",
   // source: "Consequence",
  //  region: "INT",
  },
  {
  //  url: "https://thequietus.com/feed",
 //  source: "The Quietus",
  //  region: "INT",
  },
  {
 //   url: "https://www.nme.com/feed",
 //   source: "NME",
 //   region: "INT",
  },
  {
 //   url: "https://exclaim.ca/music/feed",
//    source: "Exclaim!",
//    region: "INT",
  },
  // Netherlands
  {
    url: "https://3voor12.vpro.nl/feed/artikelen.rss",
    source: "3voor12",
    region: "NL",
  },
  {
    url: "https://oor.nl/music/feed/",
    source: "OOR",
    region: "NL",
  },
  {
    url: "https://www.festivalinfo.nl/rss/",
    source: "FestivalInfo",
    region: "NL",
  },
  {
//    url: "https://www.kindamuzik.net/feed/",
//    source: "KindaMuzik",
//    region: "NL",
  },
  {
 //   url: "https://www.written-in-music.nl/feed/",
 //   source: "Written in Music",
  //  region: "NL",
  },
  // Belgium
  {
    url: "https://www.dansendebansen.be/feed/",
    source: "Dansende Bansen",
    region: "BE",
  },
  {
  //  url: "https://luminousdash.be/feed/",
  //  source: "Luminous Dash",
  //  region: "BE",
  },
  {
//    url: "https://www.peek-a-boo-magazine.be/feed/",
 //   source: "Peek-A-Boo",
 //   region: "BE",
  },
];

async function parseRSSFeed(
  feedUrl: string,
  source: string
): Promise<ReleaseItem[]> {
  try {
    const response = await fetch(feedUrl, {
      next: { revalidate: 3600 }, // Cache for 1 hour
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; ReleasesPWA/1.0)",
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch ${feedUrl}`);
    }

    const xml = await response.text();
    const items: ReleaseItem[] = [];

    // Simple XML parsing for RSS items
    const itemMatches = xml.match(/<item[\s\S]*?<\/item>/g) || [];

    for (const itemXml of itemMatches.slice(0, 10)) {
      const rawTitle = extractXmlContent(itemXml, "title") || "Untitled";
      const title = decodeHtmlEntities(rawTitle);
      const link = extractXmlContent(itemXml, "link") || "";
      const pubDate = extractXmlContent(itemXml, "pubDate") || "";
      const description = extractXmlContent(itemXml, "description") || "";

      // Try to extract image from various RSS sources
      let imageUrl = extractImageFromRSS(itemXml, description);

      // Parse artist and album from title (already decoded)
      const { artist, album, type } = parseTitle(title);

      items.push({
        id: `${source}-${Buffer.from(link).toString("base64").slice(0, 10)}`,
        title: album,
        artist: artist,
        type: type,
        releaseDate: pubDate
          ? new Date(pubDate).toISOString()
          : new Date().toISOString(),
        reviewUrl: link,
        imageUrl:
          imageUrl ||
          `https://placehold.co/300x300/1a1a1a/666666?text=${encodeURIComponent(album.slice(0, 10))}`,
        source: source,
      });
    }

    return items;
  } catch (error) {
    console.error(`Error parsing RSS feed ${feedUrl}:`, error);
    return [];
  }
}

function extractXmlContent(xml: string, tag: string): string {
  const cdataMatch = xml.match(
    new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`, "i")
  );
  if (cdataMatch) return cdataMatch[1].trim();

  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? match[1].trim().replace(/<!\[CDATA\[(.*?)\]\]>/g, "$1") : "";
}

function parseTitle(title: string): {
  artist: string;
  album: string;
  type: "album" | "single";
} {
  let artist = "";
  let album = title;
  let type: "album" | "single" = "album";

  // Clean up common review suffixes
  const cleanTitle = title
    .replace(/\s*[\-–—]\s*(Album|Track|Single|EP)\s*Review\s*$/i, "")
    .replace(/\s*Review\s*$/i, "")
    .replace(/\s*\[.*?\]\s*$/g, "")
    .replace(/\s*\(.*?review.*?\)\s*$/gi, "")
    .trim();

  // Try multiple parsing patterns
  // Pattern 1: "Artist: Album"
  if (cleanTitle.includes(": ")) {
    const colonIndex = cleanTitle.indexOf(": ");
    artist = cleanTitle.slice(0, colonIndex).trim();
    album = cleanTitle.slice(colonIndex + 2).trim();
  }
  // Pattern 2: "Artist – Album" or "Artist - Album" (en-dash, em-dash, hyphen)
  else if (/\s+[–—-]\s+/.test(cleanTitle)) {
    const parts = cleanTitle.split(/\s+[–—-]\s+/);
    if (parts.length >= 2) {
      artist = parts[0].trim();
      album = parts.slice(1).join(" - ").trim();
    }
  }
  // Pattern 3: "'Album' by Artist" or "Album by Artist"
  else if (/\sby\s/i.test(cleanTitle)) {
    const byMatch = cleanTitle.match(/^['"]?(.+?)['"]?\s+by\s+(.+)$/i);
    if (byMatch) {
      album = byMatch[1].trim().replace(/^['"]|['"]$/g, "");
      artist = byMatch[2].trim();
    }
  }
  // Pattern 4: "Artist, 'Album'" or "Artist, Album"
  else if (cleanTitle.includes(", ")) {
    const parts = cleanTitle.split(", ");
    if (parts.length >= 2) {
      artist = parts[0].trim();
      album = parts.slice(1).join(", ").trim().replace(/^['"]|['"]$/g, "");
    }
  }
  // Pattern 5: Check for quoted album title anywhere
  else {
    const quotedMatch = cleanTitle.match(/^(.+?)\s+['""'](.+?)['""']$/);
    if (quotedMatch) {
      artist = quotedMatch[1].trim();
      album = quotedMatch[2].trim();
    }
  }

  // Clean up extracted values
  artist = artist.replace(/^['""']|['""']$/g, "").trim();
  album = album.replace(/^['""']|['""']$/g, "").trim();

  // If artist is still empty, try to use the full title
  if (!artist && album) {
    // Check if it looks like just an artist name (short, no separators)
    if (album.length < 30 && !album.includes(" - ")) {
      artist = album;
      album = "Nieuwe release";
    }
  }

  // Detect type based on keywords
  const lowerTitle = title.toLowerCase();
  const lowerAlbum = album.toLowerCase();
  
  if (
    lowerTitle.includes("single") ||
    lowerTitle.includes(" ep ") ||
    lowerTitle.includes(" ep]") ||
    lowerTitle.includes("(ep)") ||
    lowerAlbum.includes(" ep") ||
    lowerTitle.includes("track review") ||
    lowerTitle.includes("new track") ||
    lowerTitle.includes("new song") ||
    lowerTitle.includes("share") ||
    lowerTitle.includes("debut") ||
    lowerTitle.includes("premiere")
  ) {
    type = "single";
  }

  return { 
    artist: artist || "Artiest", 
    album: album || title, 
    type 
  };
}

// Fallback mock data with indie/alternative/rock releases
function getMockReleases(): ReleaseItem[] {
  return [
    {
      id: "1",
      title: "Wall of Eyes",
      artist: "The Smile",
      type: "album",
      releaseDate: "2024-01-26T00:00:00Z",
      rating: "8.7",
      reviewUrl: "https://pitchfork.com/reviews/albums/the-smile-wall-of-eyes/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Wall+of+Eyes",
      source: "Pitchfork",
      genres: ["art rock", "alternative rock", "experimental rock"],
    },
    {
      id: "2",
      title: "Bright Future",
      artist: "Adrianne Lenker",
      type: "album",
      releaseDate: "2024-03-22T00:00:00Z",
      rating: "8.9",
      reviewUrl: "https://pitchfork.com/reviews/albums/adrianne-lenker-bright-future/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Bright+Future",
      source: "Pitchfork",
      genres: ["indie folk", "singer-songwriter", "folk"],
    },
    {
      id: "3",
      title: "Tigers Blood",
      artist: "Waxahatchee",
      type: "album",
      releaseDate: "2024-03-22T00:00:00Z",
      rating: "9.0",
      reviewUrl: "https://pitchfork.com/reviews/albums/waxahatchee-tigers-blood/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Tigers+Blood",
      source: "Pitchfork",
      genres: ["indie rock", "indie folk", "alternative country"],
    },
    {
      id: "4",
      title: "Happiness Bastards",
      artist: "The Black Crowes",
      type: "album",
      releaseDate: "2024-03-15T00:00:00Z",
      rating: "7.5",
      reviewUrl: "https://www.stereogum.com/black-crowes-happiness-bastards/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Happiness",
      source: "Stereogum",
      genres: ["rock", "blues rock", "southern rock"],
    },
    {
      id: "5",
      title: "Romance",
      artist: "Fontaines D.C.",
      type: "album",
      releaseDate: "2024-08-23T00:00:00Z",
      rating: "8.4",
      reviewUrl: "https://pitchfork.com/reviews/albums/fontaines-dc-romance/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Romance",
      source: "Pitchfork",
      genres: ["post-punk", "art punk", "indie rock"],
    },
    {
      id: "6",
      title: "Here in the Pitch",
      artist: "Jessica Pratt",
      type: "album",
      releaseDate: "2024-05-03T00:00:00Z",
      rating: "8.6",
      reviewUrl: "https://pitchfork.com/reviews/albums/jessica-pratt-here-in-the-pitch/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Here+in+Pitch",
      source: "Pitchfork",
      genres: ["indie folk", "dream pop", "psychedelic folk"],
    },
    {
      id: "7",
      title: "Hyperdrama",
      artist: "Justice",
      type: "album",
      releaseDate: "2024-04-26T00:00:00Z",
      rating: "8.2",
      reviewUrl: "https://pitchfork.com/reviews/albums/justice-hyperdrama/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Hyperdrama",
      source: "Pitchfork",
      genres: ["electronic", "french house", "electro"],
    },
    {
      id: "8",
      title: "Lives Outgrown",
      artist: "Beth Gibbons",
      type: "album",
      releaseDate: "2024-05-17T00:00:00Z",
      rating: "8.8",
      reviewUrl: "https://pitchfork.com/reviews/albums/beth-gibbons-lives-outgrown/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Lives+Outgrown",
      source: "Pitchfork",
      genres: ["art pop", "chamber pop", "experimental"],
    },
    {
      id: "9",
      title: "Jubilee Road",
      artist: "Pip Blom",
      type: "album",
      releaseDate: "2024-02-09T00:00:00Z",
      rating: "7.8",
      reviewUrl: "https://3voor12.vpro.nl/pip-blom-jubilee-road/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Jubilee+Road",
      source: "3voor12",
      genres: ["indie rock", "indie pop", "dutch indie"],
    },
    {
      id: "10",
      title: "Cool It Down",
      artist: "Yeah Yeah Yeahs",
      type: "album",
      releaseDate: "2024-09-30T00:00:00Z",
      rating: "8.1",
      reviewUrl: "https://pitchfork.com/reviews/albums/yeah-yeah-yeahs-cool-it-down/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Cool+It+Down",
      source: "Pitchfork",
      genres: ["indie rock", "art punk", "dance-punk"],
    },
    {
      id: "11",
      title: "Manning Fireworks",
      artist: "MJ Lenderman",
      type: "album",
      releaseDate: "2024-09-06T00:00:00Z",
      rating: "8.9",
      reviewUrl: "https://pitchfork.com/reviews/albums/mj-lenderman-manning-fireworks/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Manning",
      source: "Pitchfork",
      genres: ["indie rock", "alt-country", "slacker rock"],
    },
    {
      id: "12",
      title: "Dark Matter",
      artist: "Pearl Jam",
      type: "album",
      releaseDate: "2024-04-19T00:00:00Z",
      rating: "7.2",
      reviewUrl: "https://www.stereogum.com/pearl-jam-dark-matter/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Dark+Matter",
      source: "Stereogum",
      genres: ["rock", "grunge", "alternative rock"],
    },
    {
      id: "13",
      title: "Javelin",
      artist: "Sufjan Stevens",
      type: "album",
      releaseDate: "2023-10-06T00:00:00Z",
      rating: "8.5",
      reviewUrl: "https://pitchfork.com/reviews/albums/sufjan-stevens-javelin/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Javelin",
      source: "Pitchfork",
      genres: ["indie folk", "chamber pop", "singer-songwriter"],
    },
    {
      id: "14",
      title: "Sling",
      artist: "Adrianne Lenker",
      type: "single",
      releaseDate: "2024-02-15T00:00:00Z",
      reviewUrl: "https://www.stereogum.com/adrianne-lenker-sling/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Sling",
      source: "Stereogum",
      genres: ["indie folk", "singer-songwriter"],
    },
    {
      id: "15",
      title: "Starburster",
      artist: "Fontaines D.C.",
      type: "single",
      releaseDate: "2024-04-10T00:00:00Z",
      reviewUrl: "https://www.nme.com/fontaines-dc-starburster/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Starburster",
      source: "NME",
      genres: ["post-punk", "art punk"],
    },
    {
      id: "16",
      title: "De Nansen",
      artist: "Eefje de Visser",
      type: "album",
      releaseDate: "2024-03-01T00:00:00Z",
      rating: "8.3",
      reviewUrl: "https://3voor12.vpro.nl/eefje-de-visser-de-nansen/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=De+Nansen",
      source: "3voor12",
      genres: ["dutch pop", "indie pop", "art pop"],
    },
    {
      id: "17",
      title: "Funeral for Justice",
      artist: "MDOU MOCTAR",
      type: "album",
      releaseDate: "2024-05-03T00:00:00Z",
      rating: "8.7",
      reviewUrl: "https://pitchfork.com/reviews/albums/mdou-moctar-funeral-for-justice/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Funeral",
      source: "Pitchfork",
      genres: ["desert blues", "tuareg rock", "world music"],
    },
    {
      id: "18",
      title: "Only God Was Above Us",
      artist: "Vampire Weekend",
      type: "album",
      releaseDate: "2024-04-05T00:00:00Z",
      rating: "8.3",
      reviewUrl: "https://pitchfork.com/reviews/albums/vampire-weekend-only-god-was-above-us/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Only+God",
      source: "Pitchfork",
      genres: ["indie rock", "indie pop", "baroque pop"],
    },
    {
      id: "19",
      title: "No Name",
      artist: "Jack White",
      type: "album",
      releaseDate: "2024-08-02T00:00:00Z",
      rating: "7.8",
      reviewUrl: "https://pitchfork.com/reviews/albums/jack-white-no-name/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=No+Name",
      source: "Pitchfork",
      genres: ["garage rock", "blues rock", "rock"],
    },
    {
      id: "20",
      title: "Prelude to Ecstasy",
      artist: "The Last Dinner Party",
      type: "album",
      releaseDate: "2024-02-02T00:00:00Z",
      rating: "8.0",
      reviewUrl: "https://pitchfork.com/reviews/albums/the-last-dinner-party-prelude-to-ecstasy/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Prelude",
      source: "Pitchfork",
      genres: ["art rock", "baroque pop", "indie rock"],
    },
    {
      id: "21",
      title: "Cutouts",
      artist: "The Smile",
      type: "album",
      releaseDate: "2024-10-04T00:00:00Z",
      rating: "8.2",
      reviewUrl: "https://pitchfork.com/reviews/albums/the-smile-cutouts/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Cutouts",
      source: "Pitchfork",
      genres: ["art rock", "experimental rock", "alternative"],
    },
    {
      id: "22",
      title: "Why Would I Watch",
      artist: "Hot Chip",
      type: "single",
      releaseDate: "2024-06-12T00:00:00Z",
      reviewUrl: "https://www.stereogum.com/hot-chip-why-would-i-watch/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Why+Would",
      source: "Stereogum",
      genres: ["electronic", "synth-pop", "indie electronic"],
    },
    {
      id: "23",
      title: "Bless This Mess",
      artist: "U.S. Girls",
      type: "album",
      releaseDate: "2024-03-08T00:00:00Z",
      rating: "7.9",
      reviewUrl: "https://pitchfork.com/reviews/albums/us-girls-bless-this-mess/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Bless+This",
      source: "Pitchfork",
      genres: ["art pop", "experimental pop", "indie pop"],
    },
    {
      id: "24",
      title: "Songs of a Lost World",
      artist: "The Cure",
      type: "album",
      releaseDate: "2024-11-01T00:00:00Z",
      rating: "8.5",
      reviewUrl: "https://pitchfork.com/reviews/albums/the-cure-songs-of-a-lost-world/",
      imageUrl: "https://placehold.co/300x300/1a1a1a/22c55e?text=Lost+World",
      source: "Pitchfork",
      genres: ["post-punk", "gothic rock", "alternative rock"],
    },
  ];
}

export async function GET() {
  try {
    // Try to fetch from RSS feeds
    const feedPromises = RSS_FEEDS.map((feed) =>
      parseRSSFeed(feed.url, feed.source)
    );
    const results = await Promise.all(feedPromises);
    let releases = results.flat();

    // If no releases from RSS, use mock data
    if (releases.length === 0) {
      releases = getMockReleases();
    }

    // Sort by release date (newest first)
    releases.sort(
      (a, b) =>
        new Date(b.releaseDate).getTime() - new Date(a.releaseDate).getTime()
    );

    return NextResponse.json(releases);
  } catch (error) {
    console.error("Error fetching releases:", error);
    return NextResponse.json(getMockReleases());
  }
}
