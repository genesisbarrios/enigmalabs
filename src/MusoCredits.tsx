import { createElement, useEffect } from "react";

// gen.wav's verified credits on Muso.AI.
const MUSO_PROFILE_ID = "fb018981-8ec2-4e04-baf0-76e50250d9a4";
const MUSO_PROFILE_URL = `https://muso.ai/profile/${MUSO_PROFILE_ID}/credits`;
const MUSO_EMBED_SCRIPT = "https://platform.muso.ai/embed/v1.js";

// Publishable key (mpk_…) from platform.muso.ai → Keys → Publishable, with
// enigma-labs.com registered as an allowed domain. It's read-only and meant to
// be public, so it's fine in the browser bundle. Without it, the section shows
// just the link to the Muso profile.
const MUSO_KEY = process.env.REACT_APP_MUSO_KEY || "";

const MusoCredits = () => {
  useEffect(() => {
    if (!MUSO_KEY || document.querySelector(`script[src="${MUSO_EMBED_SCRIPT}"]`)) return;
    const script = document.createElement("script");
    script.src = MUSO_EMBED_SCRIPT;
    script.async = true;
    document.body.appendChild(script);
  }, []);

  return (
    <div
      style={{
        backgroundColor: "#111",
        border: "1px solid #68FF00",
        borderRadius: "20px",
        boxShadow: "0 0 20px rgba(104, 255, 0, 0.12)",
        padding: "1.5rem",
        textAlign: "center"
      }}
    >
      {MUSO_KEY && (
        // Custom element defined by Muso's embed script (renders in its own Shadow DOM).
        createElement("muso-profile-card", {
          profile: MUSO_PROFILE_ID,
          token: MUSO_KEY,
          style: { display: "block", maxWidth: 560, margin: "0 auto 1.25rem" }
        })
      )}
      <p style={{ color: "#d4d4d4", marginBottom: "1rem" }}>
        Verified production, engineering, mixing and songwriting credits.
      </p>
      <a
        href={MUSO_PROFILE_URL}
        target="_blank"
        rel="noopener noreferrer"
        style={{
          display: "inline-block",
          padding: "0.75rem 2rem",
          backgroundColor: "#68FF00",
          color: "#000",
          borderRadius: "2rem",
          fontWeight: 700,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
          textDecoration: "none"
        }}
      >
        View all credits on Muso.AI →
      </a>
    </div>
  );
};

export default MusoCredits;
