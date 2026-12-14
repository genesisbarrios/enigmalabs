import "./index.css";
import Home from "./Home";
import About from "./About";
import Tech from "./Tech";
import Music from "./Music";
import Visuals from "./Visuals";
import Blog from "./Blog";
import BlogEntry from './BlogEntry';
import Navigation from './Navigation';
import PrivacyPolicy from './PrivacyPolicy';
import TermsOfService from './TermsOfService';
import Onboarding from './Onboarding';
import OnboardingLanding from './OnboardingLanding';
import OnboardingAgreement from './OnboardingAgreement';
import OnboardingEditLookup from './OnboardingEditLookup';
import Payment from './Payment';
import Admin from './Admin';
import LeadScraper from './LeadScraper';
import Wallpapers from './wallpapers';
import FreeMockup from './FreeMockup';
import FreeAudit from './FreeAudit';
import Newsletter from './Newsletter';
import TextOptIn from './TextOptIn';
import SmsInbox from './SmsInbox';
import Plugins from './Plugins';
import Templates from './Templates';
import ProducerTools from './ProducerTools';
import { ServiceAreasIndex, ServiceAreaPage } from './ServiceArea';
import {Navigate, Route, Routes, useLocation} from 'react-router-dom';
import { useEffect } from 'react';
import { installClickTracking, trackPageView } from './analytics';
import {BrowserRouter as Router} from 'react-router-dom';
// Meta Pixel PageView on every route change (single-page app, so the
// browser never does a full page load between pages). The pixel loads on
// the first public page and never on /admin.
const PageViewTracker = () => {
  const location = useLocation();
  useEffect(() => {
    installClickTracking();
  }, []);
  useEffect(() => {
    trackPageView(location.pathname);
  }, [location.pathname]);
  // Anchor links like /web#pricing: the page renders after the browser's own
  // hash jump, so retry until the target exists (images can shift it too).
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    // No anchor: start the new page at the top, not at the old scroll position.
    if (!id) {
      window.scrollTo(0, 0);
      return;
    }
    // Wait for the target, jump to it, then correct once after images settle.
    let tries = 0;
    let settle;
    const timer = setInterval(() => {
      const el = document.getElementById(id);
      if (el) {
        clearInterval(timer);
        el.scrollIntoView();
        settle = setTimeout(() => el.scrollIntoView({ behavior: "smooth" }), 800);
      } else if (++tries >= 20) clearInterval(timer);
    }, 100);
    return () => {
      clearInterval(timer);
      clearTimeout(settle);
    };
  }, [location.pathname, location.hash]);
  return null;
};

const App = () => {

  return (
    <div style={{width:"100%"}}>
    <Navigation/>
    <PageViewTracker/>
      <Routes basename="/index.html">
        
        <Route exact path="/Blog" element={<Blog/>}/>
        <Route
          path="/Blog/:Title"
          element={<BlogEntry />}
        />

         <Route path="/" element={<Home/>}/>
         <Route path="/About" element={<About/>}/>
         <Route path="/web" element={<Tech/>}/>
         <Route path="/Tech" element={<Navigate to={{ pathname: "/web", hash: window.location.hash }} replace/>}/>
         <Route path="/web-design" element={<ServiceAreasIndex/>}/>
         <Route path="/web-design/:city" element={<ServiceAreaPage/>}/>
         <Route path="/Music" element={<Music/>}/>
         <Route path="/Visuals" element={<Visuals/>}/>
         <Route path="/Wallpapers" element={<Wallpapers/>}/>
         <Route path="/plugins" element={<Plugins/>}/>
         <Route path="/templates" element={<Templates/>}/>
         <Route path="/tools" element={<ProducerTools/>}/>
         <Route path="/mockup" element={<FreeMockup/>}/>
         <Route path="/audit" element={<FreeAudit/>}/>
         <Route path="/newsletter" element={<Newsletter/>}/>
         <Route path="/text" element={<TextOptIn/>}/>
         <Route path="/onboard" element={<OnboardingLanding/>}/>
         <Route path="/onboard/agreement" element={<OnboardingAgreement/>}/>
         <Route path="/onboard/form" element={<Onboarding/>}/>
         <Route path="/onboard/edit" element={<OnboardingEditLookup/>}/>
         <Route path="/payment" element={<Payment/>}/>
         <Route path="/admin" element={<Admin/>}/>
         <Route path="/admin/leads" element={<LeadScraper/>}/>
         <Route path="/admin/messages" element={<SmsInbox/>}/>
         <Route path="/PrivacyPolicy" element={<PrivacyPolicy/>}/>
         <Route path="/TermsOfService" element={<TermsOfService/>}/>

      </Routes>
      </div>
  );
  
};

export default App;

const HomeComponent = () => {
  return (
   <Home/>
  );
}

const BlogComponent = () => {
  return (
      <Blog/>
  );
}

const BlogEntryComponent = () => {
  return (
      <BlogEntry/>
  );
}




