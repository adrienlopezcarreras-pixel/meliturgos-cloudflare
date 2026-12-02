// Shared theme generator for VIA ONE and MEL Web. No runtime network or credentials.
function createThemeCss(tokens) {
  const keys={background:"bg",surface:"paper",text:"ink",muted:"muted",border:"line",accent:"accent",accentSurface:"tint",onAccent:"on-accent",success:"success",warning:"warning",danger:"danger"};
  const colors=theme=>Object.entries(keys).map(([k,v])=>{const c=tokens.colors[theme][k];if(!/^#[0-9a-f]{6}$/i.test(c))throw new Error("INVALID_COLOR");return `--${v}:${c}`}).join(";");
  const {typography:t,radius:r,interaction:i}=tokens;
  const px=n=>{if(!Number.isFinite(n)||n<0)throw new Error("INVALID_SIZE");return n+"px"};
  if(t.family!=="system-ui, -apple-system, Segoe UI, sans-serif"||t.lineHeight!==1.5)throw new Error("INVALID_TYPOGRAPHY");
  return `:root{color-scheme:light;${colors("light")};--shadow:0 6px 24px #17233c08;--font-family:${t.family};--font-body:${px(t.body)};--font-small:${px(t.small)};--line-height:${t.lineHeight};--radius-control:${px(r.control)};--radius-card:${px(r.card)};--radius-panel:${px(r.panel)};--target:${px(i.minTarget)};--focus-width:${px(i.focusWidth)};--focus-offset:${px(i.focusOffset)};font:var(--font-body)/var(--line-height) var(--font-family)}html[data-theme=dark]{color-scheme:dark;${colors("dark")};--shadow:none}@media(prefers-color-scheme:dark){html:not([data-theme]){color-scheme:dark;${colors("dark")};--shadow:none}}`;
}
export { createThemeCss };
