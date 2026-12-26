import { useEffect, useMemo, useState } from "react";

// gen.wav's verified credits, pulled live from Muso.AI and shown in the site's
// own style (instead of Muso's stock card).
const MUSO_PROFILE_ID = "fb018981-8ec2-4e04-baf0-76e50250d9a4";
const MUSO_PROFILE_URL = `https://muso.ai/profile/${MUSO_PROFILE_ID}/credits`;
const MUSO_API = `https://api.platform.muso.ai/embed/v1/profile/${MUSO_PROFILE_ID}`;
const PAGE_SIZE = 50; // Muso's max page size

// Publishable key (mpk_…) from platform.muso.ai → Keys → Publishable, with
// enigma-labs.com registered as an allowed domain. It's read-only and meant to
// be public, so it's fine in the browser bundle. Without it (or if Muso is
// down) the section shows just the link to the Muso profile.
const MUSO_KEY = process.env.REACT_APP_MUSO_KEY || "";

type MusoArtist = { id: string; name: string };
type MusoCredit = {
  credits: { parent: string; child: string }[];
  track: { id: string; title: string; spotifyId?: string | null };
  album: { title?: string; albumArt?: string | null };
  artists: MusoArtist[];
  releaseDate?: string;
  link?: string; // our own placements (EXTRA_CREDITS) link to YouTube
  pending?: boolean; // waiting on Muso verification
};
type MusoProfile = { creditCount?: number; collaboratorsCount?: number };

type FilterKey = "all" | "producer" | "mixing" | "engineer" | "songwriter" | "artist" | "vocals";

// Placements that aren't on Muso yet, sorted in by release date. Each one
// drops out by itself once Muso lists a credit with the same title.
// pending: true marks ones still waiting on Muso verification (not shown on the site).
const yt = (id: string) => ({ link: `https://www.youtube.com/watch?v=${id}`, art: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` });
const EXTRA_CREDITS: MusoCredit[] = [
  { title: "Cascanueces", artists: ["Black Imperator", "Maffio"], roles: ["Engineer"], releaseDate: "2026-12-18", pending: false, ...yt("Y80ED5rulDg") },
  { title: "Alibi", artists: ["Sevdaliza", "Pabllo Vittar", "Yseult"], roles: ["Background Vocals"], releaseDate: "2024-06-28", pending: true, ...yt("qVqFuokjRMc") },
  { title: "Mi Amiga Es Una P", artists: ["FARIANA"], roles: ["Engineer"], releaseDate: "2024-09-20", pending: true, ...yt("KUno0iPPBDY"), art: "https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/04/28/2f/04282f41-043d-867a-d950-468c38ebb2e9/198846095301.jpg/600x600bb.jpg" }
].map((x) => ({
  track: { id: `extra-${x.title}`, title: x.title },
  album: { albumArt: x.art, title: x.title },
  artists: x.artists.map((name) => ({ id: name, name })),
  credits: x.roles.map((child) => ({ parent: "", child })),
  releaseDate: x.releaseDate,
  link: x.link,
  pending: x.pending
}));
const titleKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");

// Corrected roles where Muso's listing is wrong, matched by the start of the
// title (so remixes / versions are covered). Engineer = Recording.
const ROLE_OVERRIDES: [string, string[]][] = [
  ["rompediscoteka", ["Engineer", "Mixing"]],
  ["yasuriyamilet", ["Engineer", "Mixing", "Mastering", "Producer"]],
  ["techyasuri", ["Engineer"]],
  ["palclub", ["Engineer"]]
];
const withRoleOverrides = (c: MusoCredit): MusoCredit => {
  const key = titleKey(c.track.title);
  const hit = ROLE_OVERRIDES.find(([prefix]) => key.startsWith(prefix));
  return hit ? { ...c, credits: hit[1].map((child) => ({ parent: "", child })) } : c;
};

// KHR!S João singles taken off the list (the Sol y Mar album tracks stay).
// Matched by exact title, so new releases aren't hidden by accident.
const HIDDEN_TITLES = new Set(
  ["Textin' Me", "Los Ignoro", "Sin Destino", "Milán", "Tsunami (Olvídalo)", "The World is a Stage", "FRIO", "Problemas", "Alkaline"].map(
    (t) => t.toLowerCase().replace(/[^a-z0-9]/g, "")
  )
);

// Roles shown on each card / used by the filters, in display order.
const ROLE_LABELS: Record<string, string> = {
  Producer: "Producer",
  Mixing: "Mixing",
  Mastering: "Mastering",
  Engineer: "Recording",
  Composer: "Composer",
  Lyricist: "Lyricist",
  "Primary Artist": "Artist",
  "Featured Artist": "Featured",
  "Background Vocals": "Vocals"
};

const FILTERS: { key: FilterKey; label: string; short?: string; match: (roles: string[]) => boolean }[] = [
  { key: "all", label: "All", match: () => true },
  { key: "producer", label: "Producer", match: (r) => r.includes("Producer") },
  { key: "mixing", label: "Mixing & Mastering", short: "Mixing", match: (r) => r.includes("Mixing") || r.includes("Mastering") },
  { key: "engineer", label: "Recording", match: (r) => r.includes("Engineer") },
  { key: "songwriter", label: "Songwriter", match: (r) => r.includes("Composer") || r.includes("Lyricist") },
  { key: "artist", label: "Artist", match: (r) => r.includes("Primary Artist") || r.includes("Featured Artist") },
  { key: "vocals", label: "Vocals", match: (r) => r.includes("Background Vocals") }
];

// Stream totals, added up by hand on 2026-12-20 (neither Muso's public API nor
// Spotify's exposes play counts, so update these manually):
// - Personal catalogue: Spotify plays on all Muso-credited tracks (~220K) +
//   YouTube views on the Music page videos (~12K).
// - Production catalogue: all of the above + YouTube views on placements
//   (FARIANA ~21.3M, Sevdaliza "Alibi" ~287.5M).
const STREAM_TOTALS = [
  { value: "230K+", label: "Artist" },
  { value: "308M+", label: "Total" }
];

type MusoChart = { position: number; chartName: string; percentage: number | null };

async function musoGet<T>(path: string): Promise<T> {
  const res = await fetch(`${MUSO_API}${path}`, {
    headers: { "x-api-key": MUSO_KEY, accept: "application/json" }
  });
  if (!res.ok) throw new Error(`Muso ${res.status}`);
  const body = await res.json();
  return body.data as T;
}

async function loadAllCredits(): Promise<MusoCredit[]> {
  const all: MusoCredit[] = [];
  // Hard cap of 10 pages (500 credits) so a bad totalCount can't loop forever.
  for (let page = 0; page < 10; page++) {
    const data = await musoGet<{ totalCount: number; items: MusoCredit[] }>(
      `/credits?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`
    );
    all.push(...(data.items || []));
    if (!data.items?.length || all.length >= data.totalCount) break;
  }
  return all;
}

const rolesOf = (c: MusoCredit) => c.credits.map((r) => r.child);

const linkFor = (c: MusoCredit) =>
  c.link ||
  (c.track.spotifyId ? `https://open.spotify.com/track/${c.track.spotifyId}` : `https://muso.ai/track/${c.track.id}`);

const MusoCredits = () => {
  const [credits, setCredits] = useState<MusoCredit[] | null>(null);
  const [profile, setProfile] = useState<MusoProfile | null>(null);
  const [charts, setCharts] = useState<MusoChart[]>([]);
  const [failed, setFailed] = useState(!MUSO_KEY);
  const [filter, setFilter] = useState<FilterKey>("all");

  useEffect(() => {
    if (!MUSO_KEY) return;
    let cancelled = false;
    Promise.all([
      loadAllCredits(),
      musoGet<MusoProfile>("").catch(() => null),
      musoGet<MusoChart[]>("/charts").catch(() => [] as MusoChart[])
    ])
      .then(([items, prof, ch]) => {
        if (cancelled) return;
        // Newest first.
        items.sort((a, b) => (b.releaseDate || "").localeCompare(a.releaseDate || ""));
        items = items.filter((c) => !HIDDEN_TITLES.has(titleKey(c.track.title)));
        const onMuso = new Set(items.map((c) => titleKey(c.track.title)));
        setCredits(
          [...EXTRA_CREDITS.filter((c) => !onMuso.has(titleKey(c.track.title))), ...items.map(withRoleOverrides)].sort((a, b) =>
            (b.releaseDate || "").localeCompare(a.releaseDate || "")
          )
        );
        setProfile(prof);
        // Muso chart rankings, best (smallest "top %") first.
        setCharts((ch || []).filter((c) => c.percentage).sort((a, b) => (a.percentage ?? 0) - (b.percentage ?? 0)));
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    const f = FILTERS.find((x) => x.key === filter)!;
    return (credits || []).filter((c) => f.match(rolesOf(c)));
  }, [credits, filter]);

  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const f of FILTERS) out[f.key] = (credits || []).filter((c) => f.match(rolesOf(c))).length;
    return out;
  }, [credits]);


  const viewAllButton = (
    <a href={MUSO_PROFILE_URL} target="_blank" rel="noopener noreferrer" className="muso-cta">
      View all credits on Muso.AI →
    </a>
  );

  if (failed) {
    return (
      <div className="muso-credits" style={{ textAlign: "center", height: "auto", minHeight: 0 }}>
        <p style={{ color: "#d4d4d4", marginBottom: "1rem" }}>
          Verified production, engineering, mixing and songwriting credits.
        </p>
        {viewAllButton}
      </div>
    );
  }

  return (
    <div className="muso-credits">
      <div className="muso-stats">
        {STREAM_TOTALS.map((s) => (
          <div key={s.label}>
            <span className="muso-stat-num">{s.value}</span>
            <span className="muso-stat-label">{s.label} streams</span>
          </div>
        ))}
        <div>
          <span className="muso-stat-num">{profile?.creditCount ?? credits?.length ?? "—"}</span>
          <span className="muso-stat-label">Verified credits</span>
        </div>
        <div>
          <span className="muso-stat-num">{profile?.collaboratorsCount ?? "—"}</span>
          <span className="muso-stat-label">Collaborators</span>
        </div>
        <div>
          <span className="muso-stat-num">{credits ? counts.producer : "—"}</span>
          <span className="muso-stat-label">Productions</span>
        </div>
        <div>
          <span className="muso-stat-num">{credits ? counts.mixing : "—"}</span>
          <span className="muso-stat-label">Mixes &amp; masters</span>
        </div>
      </div>

      {charts.length > 0 && (
        <div className="muso-ranks" aria-label="Muso.AI chart rankings">
          {charts.map((c) => (
            <span key={c.chartName} className="muso-rank" title={`#${c.position.toLocaleString()} on Muso.AI's ${c.chartName} chart`}>
              Top {c.percentage}% <span className="muso-label-full">{c.chartName}</span>
              <span className="muso-label-short">{c.chartName.replace(/^(.+) Engineers$/, "$1")}</span>
            </span>
          ))}
        </div>
      )}

      <div className="muso-filters" role="tablist" aria-label="Filter credits by role">
        {FILTERS.filter((f) => f.key === "all" || !credits || counts[f.key] > 0).map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            className={`muso-chip${filter === f.key ? " is-active" : ""}`}
            onClick={() => {
              setFilter(f.key);
            }}
          >
            {f.short ? (
              <>
                <span className="muso-label-full">{f.label}</span>
                <span className="muso-label-short">{f.short}</span>
              </>
            ) : (
              f.label
            )}
            {credits && <span className="muso-chip-count">{counts[f.key]}</span>}
          </button>
        ))}
      </div>

      {!credits ? (
        <div className="muso-grid" aria-busy="true">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="muso-card muso-card--loading" />
          ))}
        </div>
      ) : (
        <div className="muso-grid">
          {filtered.map((c, i) => {
            const roles = Array.from(new Set(rolesOf(c).map((r) => ROLE_LABELS[r]).filter(Boolean)));
            return (
              <a
                key={`${c.track.id}-${i}`}
                href={linkFor(c)}
                target="_blank"
                rel="noopener noreferrer"
                className="muso-card"
                title={`${c.track.title} — ${c.artists.map((a) => a.name).join(", ")}`}
              >
                <div className="muso-art">
                  {c.album.albumArt ? (
                    <img src={c.album.albumArt} alt={c.album.title || c.track.title} loading="lazy" />
                  ) : (
                    <span aria-hidden="true">♪</span>
                  )}
                </div>
                <div className="muso-info">
                  <span className="muso-title">{c.track.title}</span>
                  <span className="muso-artists">{c.artists.map((a) => a.name).join(", ")}</span>
                  <span className="muso-roles">
                    {roles.map((r) => (
                      <span key={r} className="muso-role">
                        {r}
                      </span>
                    ))}
                  </span>
                  {c.releaseDate && <span className="muso-year">{c.releaseDate.slice(0, 4)}</span>}
                </div>
              </a>
            );
          })}
        </div>
      )}

      <div className="muso-actions">
        {viewAllButton}
      </div>
      <p className="muso-source">Credits verified by Muso.AI</p>
    </div>
  );
};

export default MusoCredits;
