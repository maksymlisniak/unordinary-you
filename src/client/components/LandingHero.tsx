/** Top of the landing page: what the site makes and a way into each studio. Holds the page's `h1`. */
export function LandingHero() {
  return <div className="landing-hero">
    <div className="landing-hero-copy">
      <h1 className="landing-title">Your ideas and photos, illustrated<span>.</span></h1>
      <p className="landing-intro">Write a few lines and get a finished comic, children’s book or short film. Or turn a photo of yourself into a portrait.</p>
      <div className="landing-actions">
        <a className="studio-primary" href="#story">Create a story</a>
        <a className="landing-secondary" href="#portrait">Create a portrait</a>
      </div>
    </div>
    <img className="landing-hero-art" src="/images/landing/story-wave-v1.webp" width="1200" height="836" alt="" fetchPriority="high" />
  </div>;
}
