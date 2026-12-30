import { useEffect, useState } from "react";
import { Row, Col, Container, Alert } from "react-bootstrap";
import axios from "axios";
import { Link } from "react-router-dom";
import { trackFormSubmit, trackFormView } from "./analytics";
import { scrollToId } from "./hashLink";

// Free plugins page — linked from the footer only, not the nav bar.
// Top: a card per plugin (image, name, description) that scrolls down to that
// plugin's section. Each section has its own signup/download box and a
// collapsible "How to use it" panel. One newsletter signup unlocks every
// download (remembered in this browser), but only the form they filled out
// downloads (or, for web apps like Stemcell, redirects) automatically.

const API_BASE_URL = `${process.env.REACT_APP_API_BASE_URL || ''}/api`;

export type Plugin = {
  id: string;
  name: string;
  tagline: string; // short description on the top card
  description: string;
  // Flow Effect plugins ship a file; web apps (Stemcell) have a url instead.
  file?: string;
  fileName?: string;
  // Optional Windows build — Windows visitors get this instead of `file`.
  fileWindows?: string;
  fileNameWindows?: string;
  url?: string;
  // Paid version (e.g. the Stemcell VST/AU) — shown as a white button on the card.
  buy?: { url: string; label: string };
  label?: string; // small kicker above the name, default "Free plugin"
  subCategory?: string; // structured data, default "Audio effect plugin"
  howTo?: { title: string; body: string }[]; // replaces the Flow Effect steps
  image: string;
  imageWidth: number;
  imageHeight: number;
  imageAlt: string;
  // Straight from each plugin's own parameter list.
  modules: { name: string; detail: string }[];
  signalFlow?: string;
  finalStep: string;
};

// Newest first: the first plugin is also the link preview image for /plugins and
// /tools (scripts/prerender-page-meta.js). Give a new one a 1200x630 card at
// public/og/plugins/<id>.jpg; without a card its screenshot is used.
export const PLUGINS: Plugin[] = [
  {
    id: "ohmwood",
    name: "Ohmwood",
    tagline: "A free polyphonic analog-style synth plugin: three oscillators, a ladder filter, up to 16 voices, LFO, chorus, delay and reverb. VST3, AU and standalone.",
    description:
      "Ohmwood is a free polyphonic synthesizer plugin with a warm analog-style sound: three oscillators plus noise into a 24 dB ladder filter, up to 16 voices in poly, mono or unison, a tempo-synced LFO, and chorus, delay and reverb built in. 41 presets for basses, leads, keys, pads and more. VST3, AU and standalone for Mac (Apple Silicon and Intel), VST3 and standalone for Windows.",
    file: "https://ohmwood.enigma-labs.com/downloads/Ohmwood-EnigmaLabs-macOS.pkg",
    fileName: "Ohmwood-EnigmaLabs-macOS.pkg",
    fileWindows: "https://ohmwood.enigma-labs.com/downloads/Ohmwood-EnigmaLabs-Windows.zip",
    fileNameWindows: "Ohmwood-EnigmaLabs-Windows.zip",
    label: "Free synth plugin · VST3 · AU · Mac & Windows",
    subCategory: "Synthesizer plugin (VST3, AU)",
    image: "/plugins/Ohmwood/ohmwood-synth.jpg",
    imageWidth: 2360,
    imageHeight: 1756,
    imageAlt: "Ohmwood free polyphonic synth plugin — oscillators, mixer, ladder filter, modulation, contours, voicing, LFO, chorus, delay and reverb",
    modules: [
      { name: "Oscillators", detail: "Three oscillators plus noise — triangle, saw, square and pulse waves from 32' to 2'" },
      { name: "Ladder Filter", detail: "24 dB/octave with emphasis into self-oscillation, drive, key tracking and its own contour" },
      { name: "Voicing", detail: "Up to 16 voices — poly, legato mono with glide, or unison" },
      { name: "LFO", detail: "Six shapes, free or tempo-synced from 4 bars to 1/32, to pitch, filter or volume" },
      { name: "Effects", detail: "Stereo chorus, ping-pong delay that follows your tempo, and reverb" },
      { name: "Presets", detail: "41 presets: basses, leads, keys, plucks, pads, strings, brass and FX" }
    ],
    howTo: [
      { title: "Download Ohmwood", body: "Sign up and the download for your computer starts automatically: an installer on Mac, a zip on Windows." },
      { title: "Install it", body: "Mac: open Ohmwood-EnigmaLabs-macOS.pkg and follow the installer; it adds the VST3, AU and standalone app. Windows: unzip and copy Ohmwood-EnigmaLabs.vst3 to C:\\Program Files\\Common Files\\VST3; the standalone app is in the zip too." },
      { title: "Allow it to run", body: "This early build isn't signed yet. Mac: if the installer is blocked, open System Settings → Privacy & Security and click Open Anyway. Windows: if SmartScreen appears, click More info → Run anyway. Then rescan plugins in your DAW." }
    ],
    finalStep: "Load Ohmwood on an instrument track, pick a preset, and shape it with the filter, contours and effects. Learn more at ohmwood.enigma-labs.com."
  },
  {
    id: "stemcell",
    name: "Stemcell",
    tagline: "A free online granular synth — record or load any sound and grow it into pads, drones, and textures. Web-based, nothing to download.",
    description:
      "Stemcell turns any sound into a playable instrument. Record your mic or load a source, drag to pick a region, and the granular engine breaks it into grains you can stretch, scatter, pitch, and play from your keyboard — then mutate it into something new. A free web-based synth that runs right in your browser — no download, no install, no DAW needed.",
    url: "https://stemcell.enigma-labs.com",
    buy: { url: "https://stemcell.enigma-labs.com/#plugin", label: "Buy the Stemcell plugin (VST3 / AU) — $9.99" },
    label: "Free synth · Web",
    subCategory: "Granular synthesizer (free online synth)",
    image: encodeURI("/stemcell synth.png"),
    imageWidth: 3024,
    imageHeight: 1500,
    imageAlt: "Stemcell granular synth — source waveform, granular engine, organism visualizer, effects, mutations, and keyboard",
    modules: [
      { name: "Source", detail: "Record from your mic or load a sound, then drag to select the region to play" },
      { name: "Granular Engine", detail: "Position, grain size, density, spray, speed, pitch, pitch spray, texture, stereo, mix" },
      { name: "Effects", detail: "High-pass, low-pass, delay (time, feedback, mix), reverb, master" },
      { name: "Mutations", detail: "Frozen Memory, Broken Radio, Liquid Metal, Dream Choir, Dust Storm, Glass Rain, Alien Flute, Endless Drone" },
      { name: "Surprise Me", detail: "Randomize everything for instant happy accidents — save the ones you like" },
      { name: "Keyboard", detail: "Play with A–; keys, Z/X for octave, space to preview, M for mono/poly" }
    ],
    howTo: [
      { title: "Sign up to open Stemcell", body: "Join the newsletter and you'll be sent straight to stemcell.enigma-labs.com." },
      { title: "Load a source", body: "Hit REC to record from your mic, or load a sound, then drag across the waveform to pick the region to play." },
      { title: "Play it", body: "Play notes with the A–; keys on your computer keyboard (Z/X changes octave, M switches mono/poly)." }
    ],
    finalStep: "Shape the grains with the granular engine, try a mutation or hit Surprise Me, then add effects and save your sound."
  },
  {
    id: "texture-console",
    name: "Enigma Texture Console",
    tagline: "A free Chroma Console-style quad texture engine: character, movement, diffusion, and degrade.",
    description:
      "Love the Chroma Console sound but not the price tag? Enigma Texture Console is a free, Chroma Console-inspired quad texture engine — saturate it, move it, smear it, age it, and space it out, all in one effect.",
    file: encodeURI("/plugins/Texture Console/Enigma_Texture_Console_v32.fmx"),
    fileName: "Enigma_Texture_Console_v32.fmx",
    image: encodeURI("/plugins/Texture Console/TextureConsoleV32.png"),
    imageWidth: 1592,
    imageHeight: 1194,
    imageAlt: "Enigma Texture Console plugin — Character, Movement, Diffusion, and Degrade modules with filter and reverb",
    modules: [
      { name: "Character", detail: "Drive, Sweeten, Crush, Cassette" },
      { name: "Movement", detail: "Chorus, Phaser, Tremolo, Vibrato — free or tempo-synced (straight, dotted, triplet)" },
      { name: "Diffusion", detail: "Echo, Space, Tape Lag, Cascade — free or tempo-synced (straight, dotted, triplet)" },
      { name: "Degrade", detail: "Aging, Flutter, Dropout, Interference" },
      { name: "Reverb", detail: "Size, damping, mix" },
      { name: "Filter", detail: "Lowpass, bandpass, highpass with modulation" }
    ],
    finalStep: "Turn modules on and off, dial in the amounts, and use Dry/Wet to blend the effect with your dry signal."
  },
  {
    id: "vocal-sauce",
    name: "Enigma Vocal Sauce",
    tagline: "A free vocal chain in one plugin: preamp, EQ, 1176-style and LA-2A-style compression, Pultec-style EQ, and de-esser.",
    description:
      "Your whole vocal chain in one free plugin. Warm it up with the preamp, shape it with the EQ, catch peaks with a fast FET comp, smooth it with an opto leveler, add low-end weight and air with a Pultec-style EQ, then tame the S's.",
    file: encodeURI("/plugins/Vocal Sauce/Enigma_Vocal_Sauce_v21.fmx"),
    fileName: "Enigma_Vocal_Sauce_v21.fmx",
    image: encodeURI("/plugins/Vocal Sauce/Enigma Vocal Sauce.png"),
    imageWidth: 1590,
    imageHeight: 1196,
    imageAlt: "Enigma Vocal Sauce plugin — preamp, parametric EQ, 1176-style comp, 2A-style comp, Pultec-style EQ, and de-esser",
    modules: [
      { name: "Pre-Amp", detail: "Warm drive, tone tilt, and output level" },
      { name: "Parametric EQ", detail: "5-band EQ with a graphic curve you can see" },
      { name: "1176-Style Comp", detail: "Fast FET compression — 4:1, 8:1, 12:1, or 20:1, with attack and release" },
      { name: "2A-Style Comp", detail: "Smooth 3:1 opto leveler (CLA-2A / LA-2A style) — peak reduction and gain" },
      { name: "Pultec-Style EQ", detail: "Low boost and cut at 30, 60, or 100 Hz, plus high air at 8–16 kHz" },
      { name: "De-Esser", detail: "Frequency, threshold, and max range to tame sibilance" }
    ],
    signalFlow: "Pre-Amp → EQ → 1176 → 2A → Pultec → De-Esser",
    finalStep: "Put it on your vocal track and work top to bottom — drive, EQ, compression, air, then de-ess. Double-click any knob to reset it."
  }
];

const pluginShortName = (p: Plugin) => p.name.replace(/^Enigma /, "");

// Google's Flow Music plugin installer (Flow Effect lives inside it). Google
// only ships it for macOS — "Plugins currently work on macOS only" — so Mac
// visitors download it straight from here; everyone else gets Google's page.
const FLOW_MAC_DMG = "/plugins/FlowMusic-0.6.4-mac.dmg";
const FLOW_HELP_URL = "https://support.google.com/flow/answer/18631279?hl=en&ref_topic=17084184";

// iPadOS reports a Mac user agent, so rule out touch devices too.
const isMacDesktop = () => {
  try {
    const ua = navigator.userAgent || "";
    const platform = (navigator as any).userAgentData?.platform || navigator.platform || "";
    return /mac/i.test(platform || ua) && !/iphone|ipad|ipod/i.test(ua) && (navigator.maxTouchPoints || 0) <= 1;
  } catch {
    return false;
  }
};

const SIGNED_UP_KEY = "enigma_plugins_signed_up";
const PAGE_TITLE = "Free Plugins & Free Synths: Ohmwood Synth VST, Texture Console, Vocal Sauce & Stemcell | Enigma Labs";
const PAGE_DESCRIPTION =
  "Free plugins from Enigma Labs: Ohmwood, a free polyphonic analog-style synth plugin (VST3, AU, Mac & Windows), Enigma Texture Console, a free Chroma Console-style multi-effect, Enigma Vocal Sauce, a free vocal chain plugin with preamp, EQ, 1176- and LA-2A-style compression, Pultec-style EQ, and de-esser, and Stemcell, a free online granular synth — a web-based synth that runs in your browser, no download. Free VST3/AU via Flow Effect (Mac).";
const PLUGIN_KEYWORDS =
  "Ohmwood, Ohmwood synth, Ohmwood VST, free synth plugin, free Windows synth plugin, free synth VST, free VST synth, free VST3 synth, free AU synth, free polyphonic synth, free analog synth plugin, free analog synth VST, free virtual analog synth, free subtractive synth, free ladder filter synth, free bass synth plugin, free lead synth plugin, free pad synth plugin, free synth for Logic Pro, free synth for Ableton, free synth for FL Studio, free Mac synth plugin, free plugin, free plugins, free VST plugin, free AU plugin, free audio plugin, free effect plugin, free multi-effect plugin, free chorus plugin, free phaser plugin, free tape delay plugin, free reverb plugin, free saturation plugin, free lo-fi plugin, free Chroma Console alternative, Chroma Console style plugin, free vocal plugin, free vocal chain plugin, free vocal preset plugin, free 1176 plugin, free LA-2A plugin, free CLA-2A alternative, free Pultec EQ plugin, free de-esser plugin, free synth, free synths, free online synth, free online synths, online synth, online synthesizer, free synthesizer, web based synth, web synth, browser synth, free browser synth, free web synth, synth in browser, play synth online, no download synth, free granular synth, granular synth online, online granular synth, free granular synthesizer, granular synthesizer, granular sampler, free sampler synth, free ambient synth, free drone synth, free pad synth, texture synth, mic sampler synth, Stemcell, Stemcell synth, Stemcell granular synth, Enigma Texture Console, Enigma Vocal Sauce, Google Flow Music plugin, Flow Effect plugin, Enigma Labs plugins";

// Email links to existing subscribers add ?subscriber=1 — they're already on
// the list, so skip the signup box (and remember it in this browser).
const readSignedUp = () => {
  try {
    if (new URLSearchParams(window.location.search).get("subscriber") === "1") {
      localStorage.setItem(SIGNED_UP_KEY, "1");
      return true;
    }
    return localStorage.getItem(SIGNED_UP_KEY) === "1";
  } catch {
    return new URLSearchParams(window.location.search).get("subscriber") === "1";
  }
};

const isWindowsVisitor = () => {
  try {
    const platform = (navigator as any).userAgentData?.platform || navigator.platform || navigator.userAgent || "";
    return /win/i.test(platform);
  } catch {
    return false;
  }
};

// The file (and name) to give this visitor: the Windows build on Windows when there is one.
const downloadFor = (plugin: Plugin) =>
  plugin.fileWindows && isWindowsVisitor()
    ? { href: plugin.fileWindows, name: plugin.fileNameWindows || "" }
    : { href: plugin.file, name: plugin.fileName || "" };

function startDownload(plugin: Plugin) {
  const { href, name } = downloadFor(plugin);
  if (!href) return;
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ── Shared styles ────────────────────────────────────────────────────────

const GREEN = "#68FF00";
const cardStyle = {
  backgroundColor: "#111",
  border: `1px solid ${GREEN}`,
  borderRadius: "20px",
  boxShadow: "0 0 30px rgba(104, 255, 0, 0.15)",
  width: "100%",
  padding: "2.25rem 1.75rem"
};
const inputStyle = {
  display: "block",
  margin: "0 auto 1rem",
  width: "100%",
  maxWidth: "360px",
  padding: "0.85rem 1.15rem",
  borderRadius: "2rem",
  border: "1px solid #333",
  backgroundColor: "#1a1a1a",
  color: "#fff",
  fontSize: "1rem",
  outline: "none"
};
const buttonStyle = {
  marginTop: "1.5rem",
  padding: "0.85rem 2.5rem",
  backgroundColor: GREEN,
  color: "#000",
  border: "none",
  borderRadius: "2rem",
  fontWeight: 700,
  textTransform: "uppercase" as const,
  letterSpacing: "0.05em",
  fontSize: "1rem",
  cursor: "pointer",
  display: "inline-block",
  textDecoration: "none"
};
const stepNumber = {
  flexShrink: 0,
  width: 34,
  height: 34,
  borderRadius: "50%",
  border: `1px solid ${GREEN}`,
  color: GREEN,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontWeight: 700
};
const codeStyle = { color: GREEN };

// ── Page ─────────────────────────────────────────────────────────────────

const Plugins = () => {
  const [signedUp, setSignedUp] = useState(readSignedUp);
  const [isMac] = useState(isMacDesktop);

  useEffect(() => {
    // Chroma Console (Hologram Electronics), 1176 / LA-2A (Universal Audio),
    // CLA-2A (Waves), and Pultec are other companies' names — used only as
    // "-style" comparisons, never as these plugins' names, plus a
    // non-affiliation note at the bottom of the page.
    document.title = PAGE_TITLE;
    document.querySelector('meta[name="description"]')?.setAttribute("content", PAGE_DESCRIPTION);

    // Search keywords + structured data (free, $0 apps) — added on this page
    // only and removed again when leaving it.
    let keywords = document.querySelector('meta[name="keywords"]');
    const createdKeywords = !keywords;
    if (!keywords) {
      keywords = document.createElement("meta");
      keywords.setAttribute("name", "keywords");
      document.head.appendChild(keywords);
    }
    const previousKeywords = keywords.getAttribute("content");
    keywords.setAttribute("content", PLUGIN_KEYWORDS);
    const jsonLd = document.createElement("script");
    jsonLd.type = "application/ld+json";
    jsonLd.text = JSON.stringify(
      PLUGINS.map((p) => ({
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: p.name,
        applicationCategory: "MultimediaApplication",
        applicationSubCategory: p.subCategory || "Audio effect plugin",
        operatingSystem: p.url ? "Web browser" : p.fileWindows ? "macOS, Windows" : "macOS",
        description: p.tagline,
        image: `${window.location.origin}${p.image}`,
        url: `${window.location.origin}/plugins#${p.id}`,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        publisher: { "@type": "Organization", name: "Enigma Labs", url: window.location.origin }
      }))
    );
    document.head.appendChild(jsonLd);

    // /plugins#vocal-sauce etc. jumps straight to that plugin.
    const hashId = window.location.hash.replace("#", "");
    let hashTimer: number | undefined;
    if (PLUGINS.some((p) => p.id === hashId)) {
      hashTimer = window.setTimeout(() => document.getElementById(hashId)?.scrollIntoView({ block: "start" }), 150);
    }

    trackFormView("plugin");
    return () => {
      if (hashTimer) window.clearTimeout(hashTimer);
      jsonLd.remove();
      if (createdKeywords) keywords?.remove();
      else if (previousKeywords !== null) keywords?.setAttribute("content", previousKeywords);
    };
  }, []);

  return (
    <Container className="aboutContainer">
      <Row style={{ margin: "1%", marginTop: "1rem" }}>
        <Col xs={12} style={{ textAlign: "center" }}>
          <h1 className="subpage-title aboutTitle">Free Plugins &amp; Synths</h1>
        </Col>
      </Row>

      {/* Plugin cards — click to jump to that plugin's section */}
      <Row style={{ margin: "1%", marginTop: "3%" }}>
        {PLUGINS.map((p) => (
          <Col key={p.id} xs={12} md={6} lg={4} style={{ marginBottom: "1.5rem" }}>
            <button
              type="button"
              onClick={() => scrollToId(p.id)}
              aria-label={`Go to ${p.name}`}
              className="plugin-card"
              style={{
                display: "block",
                width: "100%",
                height: "100%",
                textAlign: "left",
                background: "#111",
                border: "1px solid #2b2b2b",
                borderRadius: 18,
                padding: "1rem",
                color: "inherit",
                cursor: "pointer",
                transition: "border-color 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease"
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = GREEN;
                e.currentTarget.style.boxShadow = "0 0 30px rgba(104, 255, 0, 0.15)";
                e.currentTarget.style.transform = "translateY(-2px)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = "#2b2b2b";
                e.currentTarget.style.boxShadow = "none";
                e.currentTarget.style.transform = "none";
              }}
            >
              <img
                src={p.image}
                alt={p.imageAlt}
                width={p.imageWidth}
                height={p.imageHeight}
                style={{ display: "block", width: "100%", height: "auto", borderRadius: 12 }}
              />
              <span style={{ display: "block", color: GREEN, letterSpacing: "0.2em", textTransform: "uppercase", fontSize: "0.75rem", marginTop: "1rem" }}>
                {p.url ? "Free synth" : /synth/i.test(p.subCategory || "") ? "Free synth plugin" : "Free plugin"}
              </span>
              <span style={{ display: "block", color: "#fff", fontSize: "1.4rem", fontWeight: 700, marginTop: "0.15rem" }}>{p.name}</span>
              <span style={{ display: "block", color: "#d4d4d4", lineHeight: 1.6, marginTop: "0.35rem" }}>{p.tagline}</span>
              <span style={{ display: "inline-block", color: GREEN, marginTop: "0.75rem", fontWeight: 600 }}>
                {p.url ? "Try it out ↓" : "Download ↓"}
              </span>
            </button>
          </Col>
        ))}
      </Row>

      {PLUGINS.map((p, i) => (
        <PluginSection
          key={p.id}
          plugin={p}
          isMac={isMac}
          signedUp={signedUp}
          onSignedUp={() => setSignedUp(true)}
          divider={i > 0}
        />
      ))}

      <Row style={{ margin: "1%", marginBottom: "6%" }}>
        <Col xs={12} lg={{ span: 8, offset: 2 }}>
          <p style={{ color: "#777", fontSize: "0.75rem", textAlign: "center", marginTop: "2rem" }}>
            Ohmwood, Enigma Texture Console, Enigma Vocal Sauce, and Stemcell are independent plugins by Enigma Labs. They are not affiliated with, endorsed by, or
            connected to Hologram Electronics, Universal Audio, Waves, or Pulse Techniques. Chroma Console, 1176, LA-2A, CLA-2A, and Pultec are
            trademarks of their respective owners and are mentioned only to describe the style of sound.
          </p>
        </Col>
      </Row>
      {/* Back to the Producer Tools hub (/tools), bottom left. */}
      <div style={{ margin: "0 1% 3rem", textAlign: "left" }}>
        <Link to="/tools" style={{ color: "#68FF00", fontWeight: 600 }}>
          &larr; More Tools
        </Link>
      </div>
    </Container>
  );
};

// ── One plugin's section ─────────────────────────────────────────────────

function PluginSection({
  plugin,
  isMac,
  signedUp,
  onSignedUp,
  divider
}: {
  plugin: Plugin;
  isMac: boolean;
  signedUp: boolean;
  onSignedUp: () => void;
  divider: boolean;
}) {
  const [showHowTo, setShowHowTo] = useState(false);
  const howToId = `${plugin.id}-how-to`;

  const steps = plugin.howTo
    ? [...plugin.howTo.map((s) => ({ title: s.title, body: <>{s.body}</> })), { title: "Shape your sound", body: <>{plugin.finalStep}</> }]
    : [
    {
      title: `Download ${plugin.name}`,
      body: (
        <>
          Sign up and <code style={codeStyle}>{plugin.fileName}</code> downloads automatically.
        </>
      )
    },
    {
      title: "Install the Flow Effect plugin",
      body: (
        <>
          {plugin.name} runs inside Google Flow Music's <FlowLink isMac={isMac} strong>Flow Effect</FlowLink> plugin —{" "}
          <FlowLink isMac={isMac}>install Flow Effect</FlowLink> first if you don't have it yet.
          <span style={{ display: "block", color: "#888", fontSize: "0.85rem", marginTop: "0.35rem" }}>
            {isMac
              ? "That link downloads the Mac installer (FlowMusic-0.6.4-mac.dmg) — open it and follow the installer."
              : "Note: Google Flow Music plugins currently work on macOS only."}
          </span>
        </>
      )
    },
    {
      title: "Drag the file into Flow Effect",
      body: (
        <>
          Open Flow Effect, then drag <code style={codeStyle}>{plugin.fileName}</code> from your downloads folder into the Flow Effect plugin
          window. {plugin.name} loads right in.
        </>
      )
    },
    { title: "Shape your sound", body: <>{plugin.finalStep}</> }
  ];

  const howToButton = (
    <button
      type="button"
      onClick={() => setShowHowTo((v) => !v)}
      aria-expanded={showHowTo}
      aria-controls={howToId}
      style={{
        marginTop: "1.25rem",
        background: "transparent",
        color: GREEN,
        border: `1px solid ${GREEN}`,
        borderRadius: "2rem",
        padding: "0.55rem 1.4rem",
        fontWeight: 600,
        cursor: "pointer"
      }}
    >
      {showHowTo ? "Hide how to use it ▴" : "How to use it ▾"}
    </button>
  );

  return (
    <section id={plugin.id} style={{ scrollMarginTop: 90, paddingTop: "3rem" }}>
      {divider ? <hr style={{ borderColor: "#2b2b2b", margin: "0 1% 3rem" }} /> : null}
      <Row style={{ margin: "1%", alignItems: "center" }}>
        <Col xs={12} md={6} style={{ marginBottom: "2rem" }}>
          <p style={{ color: GREEN, letterSpacing: "0.2em", textTransform: "uppercase", fontSize: "0.8rem", marginBottom: "0.25rem" }}>
            {plugin.label || "Free plugin · Flow Effect"}
          </p>
          <h2 className="subsection-title" style={{ color: GREEN, marginTop: 0 }}>{plugin.name}</h2>
          <p style={{ color: "#d4d4d4", lineHeight: 1.7, maxWidth: 520 }}>{plugin.description}</p>
          {plugin.buy ? (
            <a
              href={plugin.buy.url}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "inline-block",
                margin: "0 0 1.25rem",
                background: "#fff",
                color: "#000",
                borderRadius: "2rem",
                padding: "0.6rem 1.4rem",
                fontWeight: 700,
                textDecoration: "none"
              }}
            >
              {plugin.buy.label}
            </a>
          ) : null}
          <img
            src={plugin.image}
            alt={plugin.imageAlt}
            width={plugin.imageWidth}
            height={plugin.imageHeight}
            loading="lazy"
            style={{
              display: "block",
              width: "100%",
              maxWidth: 380,
              height: "auto",
              borderRadius: 12,
              border: "1px solid #2b2b2b",
              margin: "0.25rem 0 1.25rem"
            }}
          />
          <ul style={{ listStyle: "none", padding: 0, margin: 0, maxWidth: 520 }}>
            {plugin.modules.map((m) => (
              <li key={m.name} style={{ display: "flex", gap: "0.75rem", padding: "0.45rem 0", borderBottom: "1px solid #222", color: "#d4d4d4" }}>
                <strong style={{ color: "#fff", minWidth: 130 }}>{m.name}</strong>
                <span>{m.detail}</span>
              </li>
            ))}
          </ul>
          {plugin.signalFlow ? (
            <p style={{ color: "#888", fontSize: "0.85rem", marginTop: "0.75rem", marginBottom: 0 }}>
              Signal flow: <span style={{ color: "#d4d4d4" }}>{plugin.signalFlow}</span>
            </p>
          ) : null}
          {/* Desktop: under the plugin details. Phones: under the form (below). */}
          <div className="howto-toggle howto-toggle--desktop">{howToButton}</div>
        </Col>

        <Col xs={12} md={6} style={{ display: "flex", justifyContent: "center" }}>
          <DownloadCard plugin={plugin} signedUp={signedUp} onSignedUp={onSignedUp} />
        </Col>
        <Col xs={12} className="howto-toggle howto-toggle--mobile">
          {howToButton}
        </Col>
      </Row>

      {showHowTo ? (
        <Row style={{ margin: "1%", marginTop: "1rem" }}>
          <Col xs={12} lg={{ span: 10, offset: 1 }}>
            <div
              id={howToId}
              style={{
                position: "relative",
                background: "#111",
                border: "1px solid #2b2b2b",
                borderRadius: 18,
                padding: "2rem 1.75rem 0.75rem"
              }}
            >
              <button
                type="button"
                onClick={() => setShowHowTo(false)}
                aria-label={`Close how to use ${plugin.name}`}
                style={{
                  position: "absolute",
                  top: 12,
                  right: 14,
                  width: 34,
                  height: 34,
                  minWidth: 34,
                  padding: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "50%",
                  border: "1px solid #444",
                  background: "transparent",
                  color: "#fff",
                  fontSize: "1.25rem",
                  lineHeight: 1,
                  cursor: "pointer"
                }}
              >
                ×
              </button>
              <h3 style={{ color: GREEN, fontSize: "1.4rem", marginBottom: "1.25rem", paddingRight: "2.5rem" }}>
                How to use {plugin.name}
              </h3>
              <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
                {steps.map((step, i) => (
                  <li key={step.title} style={{ display: "flex", gap: "1rem", alignItems: "flex-start", marginBottom: "1.5rem" }}>
                    <span style={stepNumber}>{i + 1}</span>
                    <div>
                      <h4 style={{ color: "#fff", fontSize: "1.1rem", marginBottom: "0.25rem" }}>{step.title}</h4>
                      <p style={{ color: "#d4d4d4", lineHeight: 1.7, margin: 0 }}>{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </Col>
        </Row>
      ) : null}
    </section>
  );
}

// ── Signup / download box ────────────────────────────────────────────────

function DownloadCard({ plugin, signedUp, onSignedUp }: { plugin: Plugin; signedUp: boolean; onSignedUp: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [socialUrl, setSocialUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [alert, setAlert] = useState("");
  // Honeypot + timing trap, same as every other signup form on the site.
  const [honeypot, setHoneypot] = useState("");
  const [formLoadedAt] = useState(() => Date.now());

  async function handleSubmit() {
    if (!email.trim()) {
      setAlert("Please enter your email address.");
      return;
    }
    setSubmitting(true);
    setAlert("");
    try {
      await axios.post(
        `${API_BASE_URL}/newsletter/subscribe`,
        // Plugin downloaders are always signed up for Plugins & Templates;
        // "interest" records which plugin's form they used.
        {
          email: email.trim(),
          name,
          phone: phone.trim(),
          socialUrl: socialUrl.trim(),
          pluginsTemplates: true,
          interest: plugin.id,
          formSource: "plugin",
          website: honeypot,
          formLoadedAt
        },
        { headers: { "Content-Type": "application/json" } }
      );
      trackFormSubmit("plugin");
      try {
        localStorage.setItem(SIGNED_UP_KEY, "1");
      } catch {
        /* private mode — they can still use the button */
      }
      onSignedUp();
      // Web apps redirect; if that's blocked, the "You're in" card links to it.
      if (plugin.url) window.location.assign(plugin.url);
      else startDownload(plugin);
    } catch (error) {
      console.error("Plugin signup failed", error);
      setAlert("Something went wrong — please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ ...cardStyle, maxWidth: 460, textAlign: "center" }}>
      {signedUp ? (
        <>
          <h3 style={{ color: GREEN, marginBottom: "0.5rem" }}>You're in!</h3>
          {plugin.url ? (
            <>
              <p style={{ color: "#d4d4d4", marginBottom: 0 }}>
                {pluginShortName(plugin)} runs in your browser — if it didn't open automatically, use the button below.
              </p>
              <a href={plugin.url} target="_blank" rel="noopener noreferrer" style={buttonStyle}>
                Open {pluginShortName(plugin)}
              </a>
              <p style={{ color: "#888", fontSize: "0.8rem", marginTop: "1rem", marginBottom: 0 }}>
                {plugin.url.replace(/^https?:\/\//, "")}
              </p>
            </>
          ) : (
            <>
              <p style={{ color: "#d4d4d4", marginBottom: 0 }}>
                If your download didn't start automatically, use the button below.
              </p>
              <a href={downloadFor(plugin).href} download={downloadFor(plugin).name} style={buttonStyle}>
                Download {pluginShortName(plugin)}
              </a>
              <p style={{ color: "#888", fontSize: "0.8rem", marginTop: "1rem", marginBottom: 0 }}>
                {plugin.howTo ? 'Open "How to use it" for the install steps.' : 'Open "How to use it" to load it into Flow Effect.'}
              </p>
            </>
          )}
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <h3 style={{ color: GREEN, marginBottom: "0.25rem" }}>{plugin.url ? "Play it for free" : "Download it for free"}</h3>
          <p style={{ color: "#aaa", fontSize: "0.9rem", marginBottom: "1.25rem" }}>
            {plugin.url
              ? `Join the newsletter and ${pluginShortName(plugin)} opens right away.`
              : "Join the newsletter and the download starts right away."}
          </p>
          {/* Honeypot — hidden from real users, tempting for bots that auto-fill every field */}
          <input
            type="text"
            name="website"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            style={{ position: "absolute", left: "-9999px", width: "1px", height: "1px", opacity: 0 }}
          />
          <input type="text" name="name" placeholder="Your name" style={inputStyle} value={name} onChange={(e) => setName(e.target.value)} />
          <input
            type="email"
            name="email"
            placeholder="your@email.com"
            required
            style={inputStyle}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            type="tel"
            name="phone"
            placeholder="Phone number (optional)"
            style={inputStyle}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          <input
            type="text"
            name="social-url"
            placeholder="Instagram handle (optional)"
            style={inputStyle}
            value={socialUrl}
            onChange={(e) => setSocialUrl(e.target.value)}
          />
          <button type="submit" style={{ ...buttonStyle, opacity: submitting ? 0.6 : 1 }} disabled={submitting}>
            {submitting ? "Signing you up..." : plugin.url ? `Sign up & open ${pluginShortName(plugin)}` : "Sign up & download"}
          </button>
          {alert ? (
            <Alert style={{ marginTop: "1.25rem", backgroundColor: "#2a0000", borderColor: "#ff4d4d", color: "#ff9d9d" }}>{alert}</Alert>
          ) : null}
          <p style={{ color: "#777", fontSize: "0.75rem", marginTop: "1rem", marginBottom: 0 }}>No spam, unsubscribe anytime.</p>
        </form>
      )}
    </div>
  );
}

// Mac: downloads the Flow Music installer directly. Anything else: opens
// Google's Flow plugin help page in a new tab.
function FlowLink({ isMac, strong, children }: { isMac: boolean; strong?: boolean; children: React.ReactNode }) {
  const style = { color: GREEN, fontWeight: strong ? 700 : undefined, textDecoration: "underline" };
  return isMac ? (
    <a href={FLOW_MAC_DMG} download style={style}>
      {children}
    </a>
  ) : (
    <a href={FLOW_HELP_URL} target="_blank" rel="noopener noreferrer" style={style}>
      {children}
    </a>
  );
}

export default Plugins;
