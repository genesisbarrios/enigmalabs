import { useEffect, useState, useLayoutEffect } from "react";
import { Row, Col, Container, Button, Alert } from "react-bootstrap";
import axios from 'axios';
import "./about.css";
//import image1 from "./image1.png";

const API_BASE_URL = `${process.env.REACT_APP_API_BASE_URL || ''}/api`;

const About = () => {
  useEffect(() => {
    document.title = "Enigma Labs | About";
    document.querySelector('meta[name="description"]')?.setAttribute(
      "content",
      "Learn about Enigma Labs — a Miami-based creative studio serving all of South Florida with web development, marketing, content creation, photography, videography, music production and audio engineering."
    );
  }, []);

  const rowStyle = {
    margin: '5%'
  };

  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [socialUrl, setSocialUrl] = useState("");
  const [contactMessage, setContactMessage] = useState("");
  const [beats, setBeats] = useState(false);
  const [visuals, setVisuals] = useState(false);
  const [web, setWeb] = useState(false);
  const [ads, setAds] = useState(false);
  const [message, setMessage] = useState("");
  const [alert, setAlert] = useState("");
  // Honeypot — real users never see or fill this; bots that auto-fill every
  // input on the page do. Combined with formLoadedAt (a timing trap: humans
  // take at least a few seconds to fill the form) on the backend.
  const [honeypot, setHoneypot] = useState("");
  const [formLoadedAt] = useState(() => Date.now());

  const newsletterCardStyle = {
    backgroundColor: "#111",
    border: "1px solid #68FF00",
    borderRadius: "20px",
    boxShadow: "0 0 30px rgba(104, 255, 0, 0.15)",
    padding: "2.75rem 2rem"
  };

  const newsletterInputStyle = {
    display: "block",
    width: "100%",
    padding: "0.85rem 1.15rem",
    borderRadius: "2rem",
    border: "1px solid #333",
    backgroundColor: "#1a1a1a",
    color: "#fff",
    fontSize: "1rem",
    outline: "none"
  };

  const newsletterButtonStyle = {
    marginTop: "1.75rem",
    padding: "0.85rem 2.75rem",
    backgroundColor: "#68FF00",
    color: "#000",
    border: "none",
    borderRadius: "2rem",
    fontWeight: 700,
    textTransform: "uppercase" as const,
    letterSpacing: "0.05em",
    fontSize: "1rem",
    cursor: "pointer"
  };

  const newsletterChipStyle = (active: boolean) => ({
    display: "inline-block",
    padding: "0.55rem 1.1rem",
    margin: "0.3rem",
    borderRadius: "2rem",
    border: "1px solid #68FF00",
    backgroundColor: active ? "#68FF00" : "transparent",
    color: active ? "#000" : "#68FF00",
    fontWeight: 600,
    fontSize: "0.85rem",
    cursor: "pointer",
    userSelect: "none" as const,
    transition: "all 0.15s ease"
  });

  const interestOptions: { key: string; label: string; active: boolean; toggle: () => void }[] = [
    { key: "web", label: "Web Development", active: web, toggle: () => setWeb(!web) },
    { key: "visuals", label: "Branding", active: visuals, toggle: () => setVisuals(!visuals) },
    { key: "ads", label: "Ads", active: ads, toggle: () => setAds(!ads) },
    { key: "beats", label: "Music", active: beats, toggle: () => setBeats(!beats) },
  ];

  async function handleSubmit() {
    if (!email) {
      setAlert('Please set an e-mail address~');
      return;
    }

    // Picking any interest is what opts them into the newsletter — no
    // separate opt-in checkbox.
    const wantsNewsletter = beats || visuals || web || ads;

    const dataToSend = {
      email,
      name,
      phone,
      socialUrl,
      message: contactMessage,
      beats,
      visuals,
      web,
      ads,
      website: honeypot,
      formLoadedAt
    };

    const headers = { 'Content-Type': 'application/json' };

    // Sent separately so a hiccup in one doesn't block the other — the admin
    // notification email is the point of this form. The newsletter signup
    // only fires if the user picked at least one interest.
    const requests = [axios.post(`${API_BASE_URL}/contact/submit`, dataToSend, { headers })];
    if (wantsNewsletter) {
      requests.push(axios.post(`${API_BASE_URL}/newsletter/subscribe`, dataToSend, { headers }));
    }
    const results = await Promise.allSettled(requests);

    if (results.every((result) => result.status === 'rejected')) {
      console.error('Contact form submission failed', results.map((result) => result.status === 'rejected' && result.reason));
      setAlert("There was an error.");
      setMessage('');
      return;
    }

    setMessage(
      wantsNewsletter
        ? "Thanks! Your message has been sent and you're on our newsletter list."
        : "Thanks! Your message has been sent."
    );
    setAlert('');
  }

      return (
        <Container className="aboutContainer about-page">
          
          <Row style={rowStyle}>
            <Col sm={2}></Col>
            <Col sm={8}>
              <h1 className="centerText aboutTitle">About</h1>
            </Col>
            <Col sm={2}></Col>
          </Row>
          <Row style={rowStyle}>
            <Col sm={12}>
              <h5>Based out of Miami, FL, Enigma Labs is your all in one digital growth agency. We help businesses generate more customers through high-converting websites, branding, marketing & ads. We build modern, custom websites that fit the needs of our clients, also providing Audio Visual Services.</h5>
              <h5>With over half a decade of experience in Software Development and over a decade of experience in Music Production, Video Production, Marketing & Audio Engineering, we are equipped with the tools needed for any project. The full stop shop to push your business to the next level.</h5>
              <h5>Our services include Web Design and Development, Photography, Videography, Graphic Design, Content Creation, Social Media Management & Ads, Music Production & Audio Engineering.</h5>
              <h5 style={{marginTop: "5%"}}>Why should you hire a Digital Growth Agency?</h5>
              <ul>
                <li>Prioritize your needs</li>
                <li>Save money on licensing software</li>
                <li>Save time and have your projects completed by experts</li>
              </ul>

              <hr style={{backgroundColor:"white", marginTop: "3%"}}/>
              <h2>Team</h2>
              <h5>CEO, Gen Barrios</h5>
              <p> Software Engineer, Music Producer & Audio Engineer, Content Creator </p>
              {/* Phone and email share one line, phone first. */}
              <div style={{ display: "flex", gap: "1.25rem", flexWrap: "wrap" }}>
                <a  className="socialLinks" href="tel:+17542279713" style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z" />
                  </svg>
                  (754) 227-9713
                </a>
                <a  className="socialLinks" href="mailto:info@enigma-labs.com" style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 4.24-8 5-8-5V6l8 5 8-5v2.24z" />
                  </svg>
                  info@enigma-labs.com
                </a>
              </div>
              <div className="socialIcons">
                <a className="socialIcon" href="https://linkedin.com/in/genesis-barrios" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn" title="LinkedIn">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" /></svg>
                </a>
                <a className="socialIcon" href="https://github.com/genesisbarrios" target="_blank" rel="noopener noreferrer" aria-label="GitHub" title="GitHub">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" /></svg>
                </a>
                <a className="socialIcon" href="https://instagram.com/gen.wav" target="_blank" rel="noopener noreferrer" aria-label="Instagram" title="Instagram">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077" /></svg>
                </a>
                <a className="socialIcon" href="https://www.facebook.com/profile.php?id=61593167905182" target="_blank" rel="noopener noreferrer" aria-label="Enigma Labs on Facebook" title="Enigma Labs on Facebook">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z" /></svg>
                </a>
              </div>
              <a className="socialLinks" href="https://genesisbarrios.xyz" target="_blank" rel="noopener noreferrer" style={{ display: "inline-block", marginTop: "0.75rem" }}>Programming Portfolio</a>

            </Col>
          </Row>

          <Row style={{ ...rowStyle, marginTop: "6%", marginBottom: "6%" }}>
            <Col xs={12} className="mt-4 mt-md-0 d-flex justify-content-center justify-content-md-start align-items-center">
              <div className="contact-card" style={newsletterCardStyle}>
                <form style={{ textAlign: "center", width: "100%" }}>
                  <h3 style={{ color: "#68FF00", marginBottom: "1.5rem" }}>Contact Us</h3>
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
                  ></input>
                  <Row className="g-3 mb-3">
                    <Col xs={12} md={6}>
                      <input
                        type="text"
                        name="name"
                        placeholder="Your name"
                        style={newsletterInputStyle}
                        onChange={(e) => {
                          setName(e.target.value);
                        }}
                      ></input>
                    </Col>
                    <Col xs={12} md={6}>
                      <input
                        type="email"
                        name="e-mail"
                        placeholder="your@email.com"
                        style={newsletterInputStyle}
                        onChange={(e) => {
                          setEmail(e.target.value);
                        }}
                      ></input>
                    </Col>
                  </Row>
                  <Row className="g-3 mb-3">
                    <Col xs={12} md={6}>
                      <input
                        type="tel"
                        name="phone"
                        placeholder="Phone number"
                        style={newsletterInputStyle}
                        onChange={(e) => {
                          setPhone(e.target.value);
                        }}
                      ></input>
                    </Col>
                    <Col xs={12} md={6}>
                      <input
                        type="text"
                        name="social-url"
                        placeholder="Instagram handle (optional)"
                        style={newsletterInputStyle}
                        onChange={(e) => {
                          setSocialUrl(e.target.value);
                        }}
                      ></input>
                    </Col>
                  </Row>
                  <Row className="g-3 mb-3">
                    <Col xs={12}>
                      <textarea
                        name="message"
                        placeholder="Tell us about your project (optional)"
                        rows={4}
                        style={{ ...newsletterInputStyle, resize: "vertical" as const }}
                        onChange={(e) => {
                          setContactMessage(e.target.value);
                        }}
                      ></textarea>
                    </Col>
                  </Row>
                  <label style={{ display: "block", color: "#d4d4d4", marginBottom: "0.5rem" }}>
                    Interested in our newsletter? Select what applies:
                  </label>
                  <div style={{ textAlign: "center" }}>
                    {interestOptions.map((option) => (
                      <span
                        key={option.key}
                        role="checkbox"
                        aria-checked={option.active}
                        tabIndex={0}
                        style={newsletterChipStyle(option.active)}
                        onClick={option.toggle}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            option.toggle();
                          }
                        }}
                      >
                        {option.label}
                      </span>
                    ))}
                  </div>
                  <button
                    onClick={(e) => {
                      e.preventDefault();
                      handleSubmit();
                    }}
                    style={newsletterButtonStyle}
                    type="submit"
                  >
                    Submit
                  </button>
                  {message && <Alert style={{ marginTop: "1.5rem", backgroundColor: "#111", borderColor: "#68FF00", color: "#68FF00" }}>{message.toString()}</Alert>}
                  {alert && <Alert style={{ marginTop: "1.5rem", backgroundColor: "#2a0000", borderColor: "#ff4d4d", color: "#ff9d9d" }}>{alert.toString()}</Alert>}
                </form>
              </div>
            </Col>
          </Row>
        </Container>

      );
  
};



export default About;
//<img src={image1} style={{width: '100%', height: '80%'}}/>